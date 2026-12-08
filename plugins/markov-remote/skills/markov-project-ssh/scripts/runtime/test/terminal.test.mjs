import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const host = "test-host";
let dir, panel, origin;
let panelErrors = "";

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "markov-terminal-"));
  const fakeSsh = path.join(dir, "ssh");
  await fs.writeFile(fakeSsh, '#!/bin/sh\n' +
    'for arg do last=$arg; done\n' +
    'if [ "$1" = -G ]; then\n' +
    '    printf "hostname test.example\\nuser shell-user\\nport 2222\\n"\n' +
    '    exit\n' +
    'fi\n' +
    'if [ "$last" = key-config-host ]; then\n' +
    '    printf "SSH_OPTION %s\\n" "$@"\n' +
    '    exec /bin/sh -i\n' +
    'fi\n' +
    'if [ "$last" = test-host ]; then\n' +
    '    export PS1="test-shell> "\n' +
    '    exec /bin/sh -i\n' +
    'fi\n' +
    'exec /bin/sh -c "$last"\n', { mode: 0o700 });

  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  origin = "http://127.0.0.1:" + port;
  panel = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: {
      ...process.env,
      PATH: dir + path.delimiter + process.env.PATH,
      MARKOV_SSH_DATA: path.join(dir, "audit"),
      MARKOV_SSH_PORT: String(port),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  panel.stderr.setEncoding("utf8").on("data", (data) => { panelErrors += data; });

  for (let attempt = 0; attempt < 100; attempt++) {
    if (panel.exitCode !== null) break;
    try {
      if ((await fetch(origin + "/api/hosts")).ok) {
        const add = await fetch(origin + "/api/hosts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "add", host }),
        });
        assert.equal(add.status, 200);
        return;
      }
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

function connect(target = host, requestOrigin = origin) {
  const url = origin.replace("http:", "ws:") + "/terminal/socket?host=" + target;
  return new WebSocket(url, { origin: requestOrigin, handshakeTimeout: 2000 });
}

async function until(condition, description) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail(description);
}

test("terminal sends separate inputs to one PTY and exits with the shell", async (t) => {
  const page = await fetch(origin + "/terminal?host=" + host);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /\/panel\.mjs/);

  const socket = connect();
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => {
    if (binary) screen += data.toString();
  });
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "initial shell prompt was not displayed");

  const input = (data) => socket.send(Buffer.from(data));
  input("export MARKOV_TEST_VALUE=kept; cd /tmp\r");
  input('printf "\\nvalue=%s dir=%s\\n" "$MARKOV_TEST_VALUE" "$PWD"\r');
  await until(() => /value=kept dir=\/(?:private\/)?tmp\r?\n/.test(screen), "shell state was lost");

  socket.send(JSON.stringify({ type: "resize", cols: 103, rows: 37 }));
  input("stty size\r");
  await until(() => /\r?\n37 103\r?\n/.test(screen), "terminal size was not propagated");

  input('printf "\\nwaiting\\n"; sleep 30\r');
  await until(() => /\r?\nwaiting\r?\n/.test(screen), "foreground command did not start");
  input("\x03");
  input('printf "\\ninterrupted\\n"\r');
  await until(() => /\r?\ninterrupted\r?\n/.test(screen), "Ctrl+C did not interrupt the command");

  const close = once(socket, "close");
  input("exit\r");
  const [code] = await close;
  assert.equal(code, 1000);
});

test("terminal handshake rejects other origins and hosts outside the catalog", async () => {
  for (const [target, requestOrigin, expected] of [
    [host, "https://example.invalid", 403],
    ["other-host", origin, 404],
  ]) {
    const socket = connect(target, requestOrigin);
    await assert.rejects(once(socket, "open"), new RegExp(" " + expected + "$"));
  }
});

test("single commands still use the operation API and produce audit entries", async () => {
  const submit = await fetch(origin + "/api/ops", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host, kind: "exec", cmd: "printf single-operation" }),
  });
  assert.equal(submit.status, 201);
  const { id } = await submit.json();
  let last;
  for (let attempt = 0; attempt < 250; attempt++) {
    const response = await fetch(origin + "/api/ops/" + id);
    const result = await response.json();
    last = result.op.status + " " + Buffer.from(result.output, "base64").toString();
    if (["unknown", "failed", "cancelled"].includes(result.op.status)) {
      assert.fail(result.op.status + ": " + Buffer.from(result.output, "base64").toString());
    }
    if (result.op.status === "success") {
      assert.equal(Buffer.from(result.output, "base64").toString(), "single-operation");
      assert.deepEqual(result.events.map(({ message }) => message), [
        "submitted", "running", "success",
      ]);
      return;
    }
    await delay(20);
  }
  assert.fail("single command did not finish successfully: " + last + "\n" + panelErrors);
});

test("configured targets expose copyable zsh login commands without credentials", async () => {
  const passwordHost = "password-host";
  const db = new DatabaseSync(path.join(dir, "audit", "audit.sqlite"));
  try {
    db.prepare("INSERT INTO password_hosts (host, username) VALUES (?, ?)").run(passwordHost, "root");
  } finally {
    db.close();
  }
  const getTarget = async (target) => {
    const response = await fetch(origin + "/api/target?host=" + target);
    assert.equal(response.status, 200);
    return response.json();
  };

  assert.equal((await getTarget(host)).command, "ssh test-host");
  const target = await getTarget(passwordHost);
  assert.equal(target.user, "root");
  assert.equal(target.command,
    "ssh -p 2222 -o PreferredAuthentications=password -o PubkeyAuthentication=no -l root password-host");
  for (const url of ["/", "/terminal?host=" + host]) {
    const page = await fetch(origin + url);
    assert.match(await page.text(), /本机 SSH 登录命令/);
  }
});

test("editable public-key settings drive the displayed command and persistent SSH session", async (t) => {
  const keyHost = "key-config-host";
  const identityFile = path.join(dir, "key with spaces");
  await fs.writeFile(identityFile, "fixture", { mode: 0o600 });
  const post = (route, body) => fetch(origin + "/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const add = await post("hosts", { action: "add", host: keyHost });
  assert.equal(add.status, 200);
  const config = { host: keyHost, username: "operator", port: "2200", identityFile };
  assert.equal((await post("key-config", { ...config, port: "70000" })).status, 400);
  assert.equal((await post("key-config", config)).status, 200);

  const readTarget = async () => {
    const response = await fetch(origin + "/api/target?host=" + keyHost);
    assert.equal(response.status, 200);
    return response.json();
  };
  const target = await readTarget();
  assert.deepEqual(target.keyConfig, { username: "operator", port: "2200", identityFile });
  assert.equal(target.command,
    "ssh -o PreferredAuthentications=publickey -o User=operator -o Port=2200 -o IdentitiesOnly=yes -i '" + identityFile + "' key-config-host");

  const socket = connect(keyHost);
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => screen.includes("SSH_OPTION key-config-host"), "SSH launch arguments were not visible");
  for (const value of ["User=operator", "Port=2200", "IdentitiesOnly=yes", "-i", identityFile]) {
    assert.ok(screen.includes("SSH_OPTION " + value + "\r\n"), value);
  }
  const ending = once(socket, "close");
  socket.send(Buffer.from("exit\r"));
  await ending;

  assert.equal((await post("key-config", { host: keyHost, username: "", port: "", identityFile: "" })).status, 200);
  assert.equal((await readTarget()).command, "ssh key-config-host");
  const page = await fetch(origin + "/");
  const html = await page.text();
  assert.match(html, /持久化终端/);
  assert.match(html, /公钥登录配置/);
});

test("Agent and page share one terminal across mode switches", async (t) => {
  const url = new URL(origin);
  const agent = (action, ...args) => new Promise((resolve, reject) => {
    const cli = spawn(process.execPath,
      [fileURLToPath(new URL("../manage.mjs", import.meta.url)), "terminal", action, ...args],
      { env: { ...process.env, MARKOV_SSH_PORT: url.port }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let error = "";
    cli.stdout.setEncoding("utf8").on("data", (data) => { output += data; });
    cli.stderr.setEncoding("utf8").on("data", (data) => { error += data; });
    cli.on("error", reject);
    cli.on("close", (code) => code === 0 ? resolve(output) : reject(new Error(error)));
  });
  const api = async (route) => (await fetch(origin + "/api/" + route)).json();
  const initial = await fetch(origin + "/api/terminal");
  assert.equal(initial.status, 200);
  const connected = JSON.parse(await agent("connect", host));
  assert.equal(connected.mode, "persistent");
  const id = connected.session.id;
  assert.equal((await api("terminal")).session.id, id);

  const attach = () => new WebSocket(origin.replace("http:", "ws:") +
    "/terminal/socket?session=" + id, { origin });
  let socket = attach();
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  t.after(() => socket.terminate());
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "shared shell prompt is missing");
  const conflict = await fetch(origin + "/api/terminal/connect", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host: "key-config-host" }),
  });
  assert.equal(conflict.status, 409);

  socket.send(Buffer.from("export MARKOV_SHARED=visible\r"));
  await agent("send", id, 'printf "\\nagent:%s\\n" "$MARKOV_SHARED"');
  await until(() => /\r?\nagent:visible\r?\n/.test(screen), "Agent output did not reach the webpage");
  assert.match(await agent("read", id), /\r?\nagent:visible\r?\n/);

  const closed = once(socket, "close");
  socket.close();
  await closed;
  await agent("mode", "single");
  assert.equal((await api("terminal")).mode, "single");
  assert.equal((await api("terminal")).session.id, id);
  await agent("mode", "persistent");
  socket = attach();
  screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => /\r?\nagent:visible\r?\n/.test(screen), "reattaching lost prior output");
  await agent("send", id, 'printf "\\nagain:%s\\n" "$MARKOV_SHARED"');
  await until(() => /\r?\nagain:visible\r?\n/.test(screen), "the shell did not persist across views");
  const ending = once(socket, "close");
  await agent("send", id, "exit");
  await ending;
  const final = await agent("status");
  assert.ok(final.includes(id));

  const page = await fetch(origin + "/");
  const html = await page.text();
  assert.match(html, /持久化终端/);
  assert.match(html, /单次执行命令/);
  assert.match(html, /编辑配置/);
  assert.doesNotMatch(html, /target="_blank"/);
});

test("persistent terminal history remains auditable after disconnect", async (t) => {
  const post = (route, body) => fetch(origin + "/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const opened = await post("terminal/connect", { host, actor: "agent" });
  assert.equal(opened.status, 200);
  const { session: { id } } = await opened.json();
  const audit = async () => {
    const response = await fetch(origin + "/api/ops/" + id);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await audit()).op.kind, "terminal");

  const socket = new WebSocket(origin.replace("http:", "ws:") +
    "/terminal/socket?session=" + id, { origin });
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "terminal prompt missing");
  const command = 'printf "\\nAUDITED-AGENT\\n"';
  assert.equal((await post("terminal/exec", { session: id, line: command, actor: "agent" })).status, 200);
  await until(() => /\r?\nAUDITED-AGENT\r?\n/.test(screen), "audited command did not run");
  socket.send(Buffer.from('stty -echo; printf "\\nINPUT-READY\\n"; read reply; stty echo; printf "\\nUSER-OUTPUT\\n"\r'));
  await until(() => /\r?\nINPUT-READY\r?\n/.test(screen), "non-echoing prompt was not ready");
  socket.send(Buffer.from("test-non-echoed-input\r"));
  await until(() => /\r?\nUSER-OUTPUT\r?\n/.test(screen), "browser input did not reach the PTY");

  const ending = once(socket, "close");
  assert.equal((await post("terminal/exec", { session: id, line: "exit", actor: "agent" })).status, 200);
  await ending;
  const history = await audit();
  assert.equal(history.op.status, "success");
  assert.equal(history.op.code, 0);
  assert.ok(history.events.some((row) => row.actor === "agent" && row.message === "提交命令 " + command));
  const transcript = Buffer.from(history.output, "base64").toString();
  assert.match(transcript, /\r?\nAUDITED-AGENT\r?\n/);
  assert.match(transcript, /\r?\nUSER-OUTPUT\r?\n/);
  assert.doesNotMatch(transcript, /test-non-echoed-input/);
  assert.doesNotMatch(JSON.stringify(history.events), /test-non-echoed-input/);
  const download = await fetch(origin + "/api/ops/" + id + "/transcript");
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition"), /^attachment;/);
  assert.equal(await download.text(), transcript);
  const html = await (await fetch(origin + "/")).text();
  assert.match(html, /id="auditDownload" hidden>下载完整转录/);
  const file = await fs.stat(path.join(dir, "audit", "runs", id, "output.log"));
  assert.equal(file.mode & 0o777, 0o600);

  const manifest = JSON.parse(await fs.readFile(path.join(dir, "audit", "runs", id, "manifest.json"), "utf8"));
  assert.equal(manifest.program, "ssh");
  assert.ok(manifest.args.includes("-tt"));
});

test("high-risk rules are editable, optional and shared by both command modes", async (t) => {
  const fetchApi = (route, body) => fetch(origin + "/api/" + route, body ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  } : {});
  const get = async (route) => {
    const response = await fetchApi(route);
    assert.equal(response.status, 200);
    return response.json();
  };
  const save = async (settings) => {
    const response = await fetchApi("risk-audit", settings);
    assert.equal(response.status, 200);
    return response.json();
  };
  const settings = await get("risk-audit");
  assert.equal(settings.enabled, true);
  assert.ok(settings.rules.includes("del"));
  assert.ok(settings.rules.includes("rm"));
  t.after(() => save(settings));

  const queued = async (cmd) => {
    const response = await fetchApi("ops", { host, actor: "agent", cmd, review: true });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const risks = async (id) => (await get("ops/" + id)).events
    .filter((event) => event.message.startsWith("高危指令"));
  const removal = await queued("cd /tmp && sudo -u root /bin/rm -- fake-target");
  const windows = await queued("del sample-file");
  const quoted = await queued("printf '%s' 'rm fake-target; del fake-target'");
  assert.equal((await risks(removal)).length, 1);
  assert.equal((await risks(windows)).length, 1);
  assert.deepEqual(await risks(quoted), []);
  assert.equal((await get("ops")).find((row) => row.id === removal).high_risk, 1);

  await save({ enabled: false, rules: settings.rules });
  assert.deepEqual(await risks(await queued("rm disabled-example")), []);
  assert.equal((await risks(removal)).length, 1);

  await save({ enabled: true, rules: ["printf"] });
  assert.deepEqual(await risks(await queued("del no-longer-configured")), []);
  const connected = await fetchApi("terminal/connect", { host });
  assert.equal(connected.status, 200);
  const { session: { id } } = await connected.json();
  const socket = new WebSocket(origin.replace("http:", "ws:") +
    "/terminal/socket?session=" + id, { origin });
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "terminal prompt missing");

  socket.send(Buffer.from('printf "\\nWEB-RISK\\n"\r'));
  await until(() => /\r?\nWEB-RISK\r?\n/.test(screen), "web command did not reach the terminal");
  assert.equal((await fetchApi("terminal/exec", {
    session: id, actor: "agent", line: 'printf "\\nAGENT-RISK\\n"',
  })).status, 200);
  await until(() => /\r?\nAGENT-RISK\r?\n/.test(screen), "agent command did not reach the terminal");
  const hits = await risks(id);
  assert.deepEqual(hits.map(({ actor }) => actor), ["human", "agent"]);
  assert.match(hits[0].message, /WEB-RISK/);
  assert.match(hits[1].message, /AGENT-RISK/);
  const ending = once(socket, "close");
  socket.send(Buffer.from("exit\r"));
  await ending;

  const html = await (await fetch(origin + "/")).text();
  assert.match(html, /id="riskAuditEnabled"/);
  assert.match(html, /id="riskAuditRules"/);
  assert.match(html, /id="riskOnly"/);
});
