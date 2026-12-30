import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

let dir, remoteHome, fakeKeychainDir, panel, origin;
let panelErrors = "";

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "markov-bootstrap-"));
  remoteHome = path.join(dir, "remote-home");
  fakeKeychainDir = path.join(dir, "fake-keychain");
  await fs.mkdir(remoteHome, { recursive: true, mode: 0o700 });
  await fs.mkdir(fakeKeychainDir, { recursive: true, mode: 0o700 });

  const fakeKeychain = path.join(dir, "fake-keychain-helper");
  await fs.writeFile(
    fakeKeychain,
    `#!/bin/sh
set -eu
STORE=${JSON.stringify(fakeKeychainDir)}
if [ "$#" -eq 1 ]; then
  case "$1" in
    *[Pp]assword:*) ;;
    *) exit 2 ;;
  esac
  acct="\${MARKOV_SSH_KEYCHAIN_ACCOUNT:-}"
  [ -n "$acct" ] || exit 2
  file="$STORE/$(printf '%s' "$acct" | tr '/:@' '___')"
  [ -f "$file" ] || exit 3
  cat "$file"
  printf '\\n'
  exit 0
fi
cmd="$1"
acct="$2"
file="$STORE/$(printf '%s' "$acct" | tr '/:@' '___')"
if [ "$cmd" = "store" ]; then
  cat > "$file"
  exit 0
fi
if [ "$cmd" = "exists" ]; then
  [ -f "$file" ] && exit 0 || exit 3
fi
exit 2
`,
    { mode: 0o700 },
  );

  const fakeSsh = path.join(dir, "ssh");
  await fs.writeFile(
    fakeSsh,
    `#!/bin/sh
set -eu
REMOTE_HOME=${JSON.stringify(remoteHome)}
if [ "\${1:-}" = "-G" ]; then
  user="localuser"
  port="22"
  prev=""
  for arg in "$@"; do
    case "$prev" in
      -l) user="$arg" ;;
      -p) port="$arg" ;;
      -o)
        case "$arg" in
          User=*) user="\${arg#User=}" ;;
          Port=*) port="\${arg#Port=}" ;;
        esac
        ;;
    esac
    prev="$arg"
  done
  printf "hostname 192.0.2.10\\nuser %s\\nport %s\\n" "$user" "$port"
  exit 0
fi

proxy_route=""
auth_mode="default"
identity=""
prev=""
host=""
cmd=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then
    case "$arg" in
      ProxyCommand=*) proxy_route="$arg" ;;
      PreferredAuthentications=password*) auth_mode="password" ;;
      PreferredAuthentications=publickey*) auth_mode="publickey" ;;
    esac
    prev=""
    continue
  fi
  if [ "$prev" = "-i" ]; then
    identity="$arg"
    prev=""
    continue
  fi
  case "$arg" in
    -o|-i|-p|-l) prev="$arg" ;;
    -*) ;;
    *)
      if [ -z "$host" ]; then
        host="$arg"
      else
        cmd="$arg"
      fi
      ;;
  esac
done

if [ "$host" = "proxy-bootstrap" ]; then
  printf "%s %s\\n" "$auth_mode" "$proxy_route" >> "$REMOTE_HOME/route-test"
fi

if [ "$auth_mode" = "password" ]; then
  if [ -z "\${SSH_ASKPASS:-}" ]; then
    echo "Permission denied (no askpass)" >&2
    exit 255
  fi
  got=$("$SSH_ASKPASS" "root@\${host}'s password: ")
  if [ "$got" != "correct-secret-123" ]; then
    echo "Permission denied, please try again." >&2
    exit 255
  fi
  HOME="$REMOTE_HOME" /bin/sh -c "$cmd"
  exit $?
fi

if [ "$auth_mode" = "publickey" ]; then
  if [ "$host" = "pubkey-disabled-host" ]; then
    echo "Permission denied (publickey)." >&2
    exit 255
  fi
  if [ -z "$identity" ] || [ ! -f "\${identity}.pub" ]; then
    echo "Permission denied (missing key)." >&2
    exit 255
  fi
  pub=$(cat "\${identity}.pub")
  if [ ! -f "$REMOTE_HOME/.ssh/authorized_keys" ] || ! grep -qxF -- "$pub" "$REMOTE_HOME/.ssh/authorized_keys"; then
    echo "Permission denied (publickey)." >&2
    exit 255
  fi
  HOME="$REMOTE_HOME" /bin/sh -c "$cmd"
  exit $?
fi

HOME="$REMOTE_HOME" /bin/sh -c "$cmd"
`,
    { mode: 0o700 },
  );

  await fs.writeFile(path.join(dir,"scp"), "#!/bin/sh\nexit 0\n", {mode:0o700});
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  origin = "http://127.0.0.1:" + port;

  panel = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server.mjs", import.meta.url))],
    {
      env: {
        ...process.env,
        PATH: dir + path.delimiter + process.env.PATH,
        MARKOV_SSH_DATA: path.join(dir, "audit"),
        MARKOV_SSH_PORT: String(port),
        MARKOV_SSH_KEYCHAIN_HELPER: fakeKeychain,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  panel.stderr.setEncoding("utf8").on("data", (chunk) => {
    panelErrors += chunk;
  });

  for (let i = 0; i < 100; i++) {
    if (panel.exitCode !== null) break;
    try {
      if ((await fetch(origin + "/api/hosts")).ok) return;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    await delay(30);
  }
  assert.fail("Panel did not start: " + panelErrors);
});

after(async () => {
  if (panel && panel.exitCode === null && panel.signalCode === null) {
    const exit = once(panel, "exit");
    panel.kill();
    await exit;
  }
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

async function post(route, body) {
  const res = await fetch(origin + "/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function get(route) {
  const res = await fetch(origin + "/api/" + route);
  return { status: res.status, data: await res.json() };
}

async function waitForOp(id) {
  for (let i = 0; i < 150; i++) {
    const { data } = await get("ops/" + id);
    if (!["queued", "running", "cancelling"].includes(data.op.status)) {
      return data;
    }
    await delay(20);
  }
  assert.fail("Operation did not finish: " + id);
}

async function findSecretInTree(rootDir, needle) {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const found = await findSecretInTree(full, needle);
      if (found) return found;
    } else if (entry.isFile()) {
      const content = await fs.readFile(full);
      if (content.includes(Buffer.from(needle, "utf8"))) return full;
    }
  }
  return null;
}

test("first-time password bootstrap generates keypair, installs authorized_keys, switches to publickey, and leaves no password behind", async () => {
  const host = "192.0.2.10";
  assert.equal((await post("hosts", { action: "add", host })).status, 200);

  const bad = await post("bootstrap-key", {
    host,
    username: "root",
    port: "2222",
    password: "wrong-password",
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data, /首次密码登录写入公钥失败/);

  const ok = await post("bootstrap-key", {
    host,
    username: "root",
    port: "2222",
    password: "correct-secret-123",
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.bootstrapped, true);
  assert.equal(ok.data.authMode, "publickey");
  assert.equal(ok.data.generated, true);
  assert.equal(ok.data.port, "2222");

  const keyStat = await fs.stat(ok.data.identityFile);
  assert.equal(keyStat.mode & 0o777, 0o600);
  const pubKey = (await fs.readFile(ok.data.identityFile + ".pub", "utf8")).trim();
  const authKeys = (
    await fs.readFile(path.join(remoteHome, ".ssh", "authorized_keys"), "utf8")
  ).trim();
  assert.equal(authKeys, pubKey);

  // Re-running bootstrap is idempotent and does not duplicate authorized_keys lines.
  const again = await post("bootstrap-key", {
    host,
    username: "root",
    port: "2222",
    password: "correct-secret-123",
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.generated, false);
  const lines = (
    await fs.readFile(path.join(remoteHome, ".ssh", "authorized_keys"), "utf8")
  )
    .trim()
    .split(/\r?\n/);
  assert.equal(lines.length, 1);

  const target = (await get("target?host=" + encodeURIComponent(host))).data;
  assert.equal(target.authMode, "publickey");
  assert.deepEqual(target.keyConfig, {
    username: "root",
    port: "2222",
    identityFile: ok.data.identityFile,
  });
  assert.match(target.command, /PreferredAuthentications=publickey/);
  assert.match(target.command, /Port=2222/);

  const pwHosts = (await get("password-hosts")).data;
  assert.ok(!pwHosts.some((row) => row.host === host));

  // Subsequent command execution works via public key without any password.
  const submitted = await post("ops", {
    host,
    kind: "exec",
    cmd: "printf pubkey-works",
  });
  assert.equal(submitted.status, 201);
  const done = await waitForOp(submitted.data.id);
  assert.equal(done.op.status, "success");
  assert.equal(Buffer.from(done.output, "base64").toString("utf8"), "pubkey-works");

  // One-time password must not be persisted anywhere in audit data or fake keychain.
  assert.equal(await findSecretInTree(path.join(dir, "audit"), "correct-secret-123"), null);
  assert.equal(await findSecretInTree(fakeKeychainDir, "correct-secret-123"), null);
});

test("bootstrap refuses to switch auth mode when remote rejects publickey verification", async () => {
  const host = "pubkey-disabled-host";
  assert.equal((await post("hosts", { action: "add", host })).status, 200);
  const res = await post("bootstrap-key", {
    host,
    username: "root",
    password: "correct-secret-123",
  });
  assert.equal(res.status, 400);
  assert.match(res.data, /公钥免密验证失败/);
  const target = (await get("target?host=" + encodeURIComponent(host))).data;
  assert.equal(target.keyConfig.identityFile, "");
});

test("new host can use direct password login and later upgrade to publickey", async () => {
  const host = "new-password-host";
  assert.equal((await post("hosts", { action: "add", host })).status, 200);

  const login = await post("login", {
    host,
    username: "root",
    port: "2202",
    password: "correct-secret-123",
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.ready, true);
  assert.equal(login.data.authMode, "password");
  assert.equal(login.data.port, "2202");

  const pwTarget = (await get("target?host=" + encodeURIComponent(host))).data;
  assert.equal(pwTarget.authMode, "password");
  assert.equal(pwTarget.port, "2202");
  assert.match(pwTarget.command, /-p 2202/);

  // Executing a command via password login succeeds using the fake keychain helper.
  const pwOp = await post("ops", {
    host,
    kind: "exec",
    cmd: "printf password-works",
  });
  assert.equal(pwOp.status, 201);
  const pwDone = await waitForOp(pwOp.data.id);
  assert.equal(pwDone.op.status, "success");
  assert.equal(Buffer.from(pwDone.output, "base64").toString("utf8"), "password-works");

  // Upgrading that same host via bootstrap-key removes it from password_hosts.
  const upgraded = await post("bootstrap-key", {
    host,
    username: "root",
    port: "2202",
    password: "correct-secret-123",
  });
  assert.equal(upgraded.status, 200);
  assert.equal(upgraded.data.authMode, "publickey");
  const db = new DatabaseSync(path.join(dir, "audit", "audit.sqlite"));
  try {
    assert.equal(
      db.prepare("SELECT 1 FROM password_hosts WHERE host=?").get(host),
      undefined,
    );
  } finally {
    db.close();
  }
});

test("manage CLI supports host bootstrap-key with password read from stdin", async () => {
  const url = new URL(origin);
  const cliHost = "cli-bootstrap-host";
  const output = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../manage.mjs", import.meta.url)),
        "host",
        "bootstrap-key",
        cliHost,
        "--user",
        "root",
        "--port",
        "2222",
      ],
      {
        env: { ...process.env, MARKOV_SSH_PORT: url.port },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(stderr || stdout)),
    );
    child.stdin.end("correct-secret-123\n");
  });

  const parsed = JSON.parse(output);
  assert.equal(parsed.bootstrapped, true);
  assert.equal(parsed.host, cliHost);
  assert.equal(parsed.authMode, "publickey");

  const page = await (await fetch(origin + "/")).text();
  assert.match(page, /首次密码自动配公钥（推荐）/);
});

test("bootstrap, verification, execution and both SCP directions share a proxy without storing its password", async () => {
  const host = "proxy-bootstrap";
  await post("hosts", { action:"add", host });
  const password = "proxy-test-fixture-only";
  const proxy = await post("routes", { action:"save", name:"Office", type:"https",
    address:"proxy.invalid", port:8080, username:"demo", password });
  assert.equal(proxy.status,200);
  assert.equal((await post("routes", { action:"set", host, route:proxy.data.id })).status,200);
  const result = await post("bootstrap-key", { host, username:"root", password:"correct-secret-123" });
  assert.equal(result.status,200,JSON.stringify(result.data));
  const calls = (await fs.readFile(path.join(remoteHome,"route-test"),"utf8")).trim().split("\n");
  assert.equal(calls.length,2);
  assert.match(calls[0],/^password ProxyCommand=.+proxy-bridge\.mjs/);
  const option = calls[0].slice("password ".length);
  assert.equal(calls[1],"publickey " + option);
  const target = await get("target?host=" + host);
  assert.equal(target.data.route.label,"Office");
  assert.ok(target.data.command.includes(option));
  assert.ok(!JSON.stringify([target,proxy]).includes(password));
  for (const kind of ["exec","upload","download"]) {
    const op = await post("ops", {host,kind,cmd:"printf ok",remote:"/tmp/mock",local:kind==="upload" ? "sample" : ""});
    assert.equal(op.status,201);
    await waitForOp(op.data.id);
    const manifest = JSON.parse(await fs.readFile(path.join(dir,"audit","runs",op.data.id,"manifest.json")));
    assert.ok(manifest.args.includes(option));
  }
  assert.equal(await findSecretInTree(path.join(dir,"audit"),password),null);
});
