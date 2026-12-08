$runtime = Join-Path $PSScriptRoot 'runtime'
if ($args.Count -eq 1 -and $args[0] -eq 'setup') {
    & npm.cmd ci --prefix $runtime --no-fund --no-audit
} else {
    & node (Join-Path $runtime 'manage.mjs') @args
}
exit $LASTEXITCODE
