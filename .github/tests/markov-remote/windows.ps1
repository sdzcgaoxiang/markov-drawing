$ErrorActionPreference = 'Stop'
$env:Path = "$env:WINDIR\System32\OpenSSH;$env:Path"
$skill = Resolve-Path 'plugins/markov-remote/skills/markov-project-ssh'
$cli = Join-Path $skill 'scripts/manage.ps1'
$root = Join-Path $env:RUNNER_TEMP 'markov-windows-test'
$env:MARKOV_SSH_DATA = Join-Path $root 'audit'
New-Item $root -ItemType Directory | Out-Null

function Check($condition, $message) {
    if (!$condition) { throw $message }
}
function Manage {
    $result = & $cli @args
    Check ($LASTEXITCODE -eq 0) "manage $($args[0]) failed"
    $result
}
function Wait-For($probe, $label) {
    for ($i = 0; $i -lt 100; $i++) {
        if (& $probe) { return }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $label"
}

Manage setup
$portProbe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$portProbe.Start()
$env:MARKOV_SSH_PORT = [string]$portProbe.LocalEndpoint.Port
$portProbe.Stop()
$base = "http://127.0.0.1:$env:MARKOV_SSH_PORT"
function Post($route, $body) {
    Invoke-RestMethod "$base/api/$route" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json)
}
function Wait-Operation($op) {
    Wait-For { (Invoke-RestMethod "$base/api/ops/$($op.id)").op.status -notin @('queued','running') } 'operation'
    $result = Invoke-RestMethod "$base/api/ops/$($op.id)"
    $output = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($result.output))
    Check ($result.op.status -eq 'success') "$($op.kind) failed (code $($result.op.code)): $output"
    $output
}

$fixture = Start-Process python -ArgumentList @('.github/tests/markov-remote/loopback.py',$root) -PassThru -NoNewWindow
try {
    Wait-For { Test-Path "$root/fixture.json" } 'loopback SSH fixture'
    $port = (Get-Content "$root/fixture.json" | ConvertFrom-Json).port
    # The ephemeral runner's native OpenSSH client must trust only our fixture for this port.
    $sshDir = Join-Path $env:USERPROFILE '.ssh'
    New-Item $sshDir -ItemType Directory -Force | Out-Null
    Get-Content "$root/known_hosts" | Add-Content (Join-Path $sshDir 'known_hosts') -Encoding ascii
    $key = Join-Path $root 'client key'
    icacls $key /inheritance:r /grant:r "${env:USERNAME}:(R)" | Out-Null
    Check ($LASTEXITCODE -eq 0) 'Setting private key permissions failed'
    Manage start
    Check ((Invoke-WebRequest "$base/").StatusCode -eq 200) 'Panel failed'
    Check ((Invoke-WebRequest "$base/terminal/xterm.js").StatusCode -eq 200) 'Terminal assets failed'
    Post 'hosts' @{action='add';host='127.0.0.1'} | Out-Null
    Post 'key-config' @{host='127.0.0.1';username='fixture';port=[string]$port;identityFile=$key} | Out-Null
    $op = Manage exec 127.0.0.1 probe --purpose 'Verify command output' | ConvertFrom-Json
    Check ($op.purpose -eq 'Verify command output') 'Missing command purpose'
    Check ((Wait-Operation $op).Trim() -eq 'exec-ok') 'SSH exec output mismatch'

    $local = Join-Path $root 'upload source.txt'
    [IO.File]::WriteAllText($local,'transfer-ok')
    $upload = Manage upload 127.0.0.1 $local /uploaded.txt --purpose 'Check file upload' | ConvertFrom-Json
    Check ($upload.purpose -eq 'Check file upload') 'Missing upload purpose'
    Wait-Operation $upload | Out-Null
    $download = Manage download 127.0.0.1 /uploaded.txt --wait --purpose 'Check file download' | ConvertFrom-Json
    Check ($download.purpose -eq 'Check file download') 'Missing download purpose'
    Check ($download.status -eq 'success') 'Download not finished'
    Check ($download.downloadBytes -eq 11) 'Download size mismatch'
    Check ([IO.File]::ReadAllText($download.downloadPath) -eq 'transfer-ok') 'Download path mismatch'
    $detail = Invoke-RestMethod "$base/api/ops/$($download.id)"
    Check ([IO.File]::ReadAllText($detail.downloadPath) -eq 'transfer-ok') 'SFTP round trip mismatch'
    $out = Join-Path $root 'download folder'
    New-Item $out -ItemType Directory | Out-Null
    $custom = Manage download 127.0.0.1 /uploaded.txt --dir $out --wait | ConvertFrom-Json
    Check ($custom.downloadPath -eq (Join-Path $out 'uploaded.txt')) 'Custom directory ignored'
    $duplicate = Manage download 127.0.0.1 /uploaded.txt --output $custom.downloadPath --wait | ConvertFrom-Json
    Check ($duplicate.downloadPath -eq (Join-Path $out 'uploaded (1).txt')) 'Existing file not protected'
    Check ([IO.File]::ReadAllText($duplicate.downloadPath) -eq 'transfer-ok') 'Renamed download mismatch'

    $bash = Join-Path $env:ProgramFiles 'Git\bin\bash.exe'
    $gitDownload = & $bash -c 'sh plugins/markov-remote/skills/markov-project-ssh/scripts/manage download 127.0.0.1 /uploaded.txt --wait' | ConvertFrom-Json
    Check ($LASTEXITCODE -eq 0 -and $gitDownload.remote -eq '/uploaded.txt') 'Git Bash rewrote the remote path'
    Check ([IO.File]::ReadAllText($gitDownload.downloadPath) -eq 'transfer-ok') 'Git Bash download failed'
    $gitCustom = & $bash -c 'sh plugins/markov-remote/skills/markov-project-ssh/scripts/manage download 127.0.0.1 /uploaded.txt --wait --output "$(cygpath -u "$RUNNER_TEMP")/git result.txt"' | ConvertFrom-Json
    Check ($LASTEXITCODE -eq 0 -and $gitCustom.downloadPath -eq (Join-Path $env:RUNNER_TEMP 'git result.txt')) 'Git Bash destination conversion failed'
    $session = (Manage terminal connect 127.0.0.1 --purpose 'Start the test session' | ConvertFrom-Json).session.id
    function Transcript {
        $output = (Invoke-RestMethod "$base/api/terminal/output?session=$session").output
        [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($output))
    }
    Wait-For { (Transcript) -match 'session-ready' } 'ConPTY output'
    Manage terminal exec $session probe --purpose 'Check shared terminal' | Out-Null
    Wait-For { (Transcript) -match 'received:probe' } 'remote shell reply'
    $audit = Invoke-RestMethod "$base/api/ops/$session"
    Check ($audit.op.purpose -eq 'Start the test session') 'Missing connection purpose'
    Check ($audit.events.purpose -contains 'Check shared terminal') 'Missing terminal purpose'
    Check ((Transcript) -notmatch 'Check shared terminal') 'Purpose leaked into transcript'
    Manage terminal disconnect $session | Out-Null

    $helper = Join-Path $env:MARKOV_SSH_DATA 'bin/markov-ssh-credential.exe'
    $account = 'fixture-' + [guid]::NewGuid()
    $env:MARKOV_SSH_KEYCHAIN_ACCOUNT = $account
    $secret = [guid]::NewGuid().ToString()
    node -e 'const {spawnSync}=require("node:child_process");process.exit(spawnSync(process.argv[1],["store",process.argv[2]],{input:process.argv[3]}).status)' $helper $account $secret
    Check ($LASTEXITCODE -eq 0) 'DPAPI store failed'
    & $helper exists $account
    Check ($LASTEXITCODE -eq 0) 'DPAPI lookup failed'
    $readback = & $helper 'password:'
    Check ($readback -ceq $secret) 'DPAPI askpass round trip failed'

    $boot = Post 'bootstrap-key' @{host='127.0.0.1';username='fixture';port=[string]$port;password='bootstrap-pass-123'}
    Check ($boot.bootstrapped -eq $true -and $boot.authMode -eq 'publickey') 'Bootstrap key setup failed'
    Check (Test-Path $boot.identityFile) 'Generated private key missing'
    $bootOp = Manage exec 127.0.0.1 probe | ConvertFrom-Json
    Check ((Wait-Operation $bootOp).Trim() -eq 'exec-ok') 'Bootstrapped publickey exec failed'

    $pwLogin = Post 'login' @{host='127.0.0.1';username='fixture';port=[string]$port;password='bootstrap-pass-123'}
    Check ($pwLogin.ready -eq $true -and $pwLogin.authMode -eq 'password') 'New-host password login config failed'
    $pwOp = Manage exec 127.0.0.1 probe | ConvertFrom-Json
    Check ((Wait-Operation $pwOp).Trim() -eq 'exec-ok') 'Password-mode SSH exec failed'

    Write-Host 'Windows panel, SSH exec, SFTP round trip, ConPTY, DPAPI, bootstrap-key, and password-mode checks passed.'
} finally {
    Stop-Process -Id $fixture.Id -ErrorAction SilentlyContinue
    Get-NetTCPConnection -LocalPort $env:MARKOV_SSH_PORT -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue }
}
