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
    'for arg do prev=$last; last=$arg; done\n' +
    'if [ "$1" = -G ]; then\n' +
    '    printf "hostname test.example\\nuser shell-user\\nport 2222\\n"\n' +
    '    exit\n' +
    'fi\n' +
    'case "$last" in "sh -c "*) if [ "$prev" = tree-host ]; then export SHELL=/bin/zsh ZDOTDIR="$MARKOV_SSH_DATA"; exec /bin/sh -c "$last"; fi; last=$prev;; esac\n' +
    'if [ "$last" = key-config-host ]; then\n' +
    '    printf "SSH_OPTION %s\\n" "$@"\n' +
    '    exec /bin/sh -i\n' +
    'fi\n' +
    'if [ "$last" = test-host ]; then\n' +
    '    export PS1="test-shell> "\n' +
    '    exec /bin/sh -i\n' +
    'fi\n' +
    'exec /bin/sh -c "$last"\n', { mode: 0o700 });

  await fs.writeFile(path.join(dir, "scp"), `#!/bin/sh
for arg do prev=$last; last=$arg; done
case "$prev" in
  *:/missing) printf 'scp: /missing: No such file or directory\\n' >&2; exit 1 ;;
  *:/no-output) exit 0 ;;
  *:/denied) printf 'scp: Permission denied\\n' >&2; exit 1 ;;
  *:/empty) : > "$last" ;;
  *:/mnt/*) printf '%s' "$prev" > "$last" ;;
  *) test "$last" = "test-host:/mnt/upload.txt" ;;
esac
`, { mode: 0o700 });

  // Simulate an existing installation's audit schema.
  await fs.mkdir(path.join(dir, "audit"));
  const legacy = new DatabaseSync(path.join(dir, "audit", "audit.sqlite"));
  legacy.exec("CREATE TABLE events(id INTEGER PRIMARY KEY,op TEXT,time INTEGER,actor TEXT,message TEXT);" +
    "CREATE TABLE ops(id TEXT PRIMARY KEY,host TEXT,actor TEXT,kind TEXT,cmd TEXT,local TEXT,remote TEXT,task TEXT,status TEXT,start INTEGER,end INTEGER,code INTEGER);" +
    "INSERT INTO ops(id,host,cmd,status) VALUES('abcd','test-host','old command','success')");
  legacy.close();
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
    assert.match(await page.text(), /本机登录命令/);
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

function runCli(args, review = false) {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const cli = spawn(process.execPath,
      [fileURLToPath(new URL("../manage.mjs", import.meta.url)), ...args],
      { env: { ...process.env, CODEX_THREAD_ID:"fixture", MARKOV_SSH_PORT: url.port, MARKOV_SSH_REVIEW: review ? "1" : "0" }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let error = "";
    cli.stdout.setEncoding("utf8").on("data", (data) => { output += data; });
    cli.stderr.setEncoding("utf8").on("data", (data) => { error += data; });
    cli.on("error", reject);
    cli.on("close", code => resolve({ code, output, error }));
  });
}

async function manage(...args) {
  const { code, output, error } = await runCli(args, true);
  if (code) throw Error(error);
  return output;
}

test("purpose is optional, validated, and supported for commands and both transfers", async () => {
  const previous = (await (await fetch(origin + "/api/ops")).json()).find(op => op.id === "abcd");
  assert.equal(previous.purpose, "");
  for (const purpose of [34, "中\n断", "\x1b[2J", "a".repeat(241)]) {
    const res = await fetch(origin + "/api/ops", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host, cmd: "true", purpose }),
    });
    assert.equal(res.status, 400);
  }
  await assert.rejects(manage("exec", host, "true", "--purpose"), /--purpose/);
  for (const args of [["exec", host, "printf ok"], ["upload", host, "file", "/tmp/file"], ["download", host, "/tmp/file"]]) {
    const op = JSON.parse(await manage(...args, "--purpose", "  验证操作目的  "));
    assert.equal(op.purpose, "验证操作目的");
    const details = await (await fetch(origin + "/api/ops/" + op.id)).json();
    assert.equal(details.events[0].purpose, op.purpose);
  }
});

test("Agent and page share one terminal across mode switches", async (t) => {
  const agent = (...args) => manage("terminal", ...args);
  const api = async (route) => (await fetch(origin + "/api/" + route)).json();
  const initial = await fetch(origin + "/api/terminal");
  assert.equal(initial.status, 200);
  const connected = JSON.parse(await agent("connect", host, "--purpose", "查看项目目录"));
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
  const notes = [];
  const annotated = new WebSocket(origin.replace("http:", "ws:") +
    "/terminal/socket?session=" + id + "&purposes=1", { origin });
  t.after(() => annotated.terminate());
  annotated.on("message", (data, binary) => {
    if (!binary) notes.push(JSON.parse(data).purpose);
  });
  await until(() => notes.length, "missing connection purpose on replay");
  await agent("connect", host, "--purpose=继续检查");
  const purpose = "列出当前目录，定位源码 $(echo hidden)";
  await agent("exec", id, "printf hello", "--purpose", purpose);
  await until(() => notes.length === 3, "missing realtime purpose");
  assert.deepEqual(notes, ["查看项目目录", "继续检查", purpose]);
  assert.ok(!(await agent("read", id)).includes("定位源码"));
  assert.ok(!screen.includes("定位源码"));
  const match = (await api("ops?search=" + encodeURIComponent("定位源码"))).find(row => row.id === id);
  assert.equal(match.matching_purpose, purpose);
  assert.equal(match.matching_command, "printf hello");
  const commandMatch = (await api("ops?search=hello&actor=agent")).find(row => row.id === id);
  assert.equal(commandMatch.matching_purpose, purpose);
  const detail = await api("ops/" + id);
  const note = detail.events.find(row => row.purpose === purpose);
  assert.equal(note.message, "提交命令 printf hello");
  assert.ok(note.output_offset > 0);
  const other = await fetch(origin + "/api/terminal/connect", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host: "key-config-host" }),
  });
  assert.equal(other.status, 200);
  const peer = (await other.json()).session;
  assert.notEqual(peer.id, id);
  await fetch(origin + "/api/terminal/disconnect", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({session:peer.id}),
  });
  await control(socket, true);
  socket.send(Buffer.from("export MARKOV_SHARED=visible\r"));
  await control(socket, false);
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
  const final = await agent("status", "--all");
  assert.ok(final.includes(id));

  const page = await fetch(origin + "/");
  const html = await page.text();
  assert.match(html, /持久化终端/);
  assert.match(html, /单次命令/);
  assert.match(html, /主机设置/);
  assert.doesNotMatch(html, /target="_blank"/);
});

test("source badges replay by input offset without recording individual browser keys", async t => {
  const agent = (...args) => manage("terminal", ...args);
  const {session: {id}} = JSON.parse(await agent("connect", host));
  const connectView = () => {
    const notes = [];
    let output = "";
    const ws = new WebSocket(origin.replace("http:", "ws:") +
      "/terminal/socket?session=" + id + "&sources=1", {origin});
    ws.on("message", (data, binary) => {
      if (binary) output += data.toString();
      else if (JSON.parse(data).type === "input") notes.push(JSON.parse(data));
    });
    t.after(() => ws.terminate());
    return {ws, notes, read:() => output};
  };
  const view = connectView();
  await until(() => view.read().includes("test-shell> "), "missing initial prompt");
  await agent("exec", id, "echo AGENT-A", "--purpose", "说明只在选择显示时发送");
  await until(() => view.read().includes("AGENT-A"), "missing agent output");
  await control(view.ws, true);
  for (const key of "echo HUMAN-B\r") view.ws.send(Buffer.from(key));
  await until(() => view.read().includes("HUMAN-B"), "missing human output");
  const api = async route => (await fetch(origin + "/api/" + route)).json();
  const humanList = await api("ops?actor=human");
  assert.equal(humanList.find(op => op.id === id).matching_actor, "human");
  await control(view.ws, false);
  await agent("exec", id, "echo AGENT-C");
  await manage("--human", "terminal", "exec", id, "echo HUMAN-D");
  await until(() => view.read().includes("HUMAN-D"), "manual CLI did not write");
  assert.deepEqual(view.notes.map(note => note.actor), ["agent", "human", "agent", "human"]);
  assert.ok(view.notes.every(note => !note.purpose));
  const events = (await api("ops/" + id)).events.filter(event => event.is_input);
  assert.deepEqual(events.map(event => event.actor), view.notes.map(note => note.actor));
  assert.ok(events.every((e, i) => i === 0 || e.output_offset > events[i-1].output_offset));
  assert.equal(events[1].message, "网页终端输入");
  assert.doesNotMatch(JSON.stringify(events), /HUMAN-B/);
  const replay = connectView();
  await until(() => replay.read().includes("HUMAN-D"), "missing replay");
  assert.deepEqual(replay.notes, view.notes);
  assert.doesNotMatch(await agent("read", id), /网页终端输入|用户|说明只在/);
  const closed = once(view.ws, "close");
  await agent("exec", id, "exit");
  await closed;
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
  await control(socket, true);
  socket.send(Buffer.from('stty -echo; printf "\\nINPUT-READY\\n"; read reply; stty echo; printf "\\nUSER-OUTPUT\\n"\r'));
  await until(() => /\r?\nINPUT-READY\r?\n/.test(screen), "non-echoing prompt was not ready");
  socket.send(Buffer.from("test-non-echoed-input\r"));
  await until(() => /\r?\nUSER-OUTPUT\r?\n/.test(screen), "browser input did not reach the PTY");

  await control(socket, false);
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
  const connected = await fetchApi("terminal/connect", { host, actor: "agent" });
  assert.equal(connected.status, 200);
  const { session: { id } } = await connected.json();
  const socket = new WebSocket(origin.replace("http:", "ws:") +
    "/terminal/socket?session=" + id, { origin });
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "terminal prompt missing");

  await control(socket, true);
  socket.send(Buffer.from('printf "\\nWEB-RISK\\n"\r'));
  await until(() => /\r?\nWEB-RISK\r?\n/.test(screen), "web command did not reach the terminal");
  await control(socket, false);
  assert.equal((await fetchApi("terminal/exec", {
    session: id, actor: "agent", line: 'printf "\\nAGENT-RISK\\n"',
  })).status, 200);
  await until(() => /\r?\nAGENT-RISK\r?\n/.test(screen), "agent command did not reach the terminal");
  const hits = await risks(id);
  assert.deepEqual(hits.map(({ actor }) => actor), ["human", "agent"]);
  assert.match(hits[0].message, /WEB-RISK/);
  assert.match(hits[1].message, /AGENT-RISK/);
  const ending = once(socket, "close");
  await control(socket, true);
  socket.send(Buffer.from("exit\r"));
  await ending;

  const html = await (await fetch(origin + "/")).text();
  assert.match(html, /id="riskAuditEnabled"/);
  assert.match(html, /id="riskAuditRules"/);
  assert.match(html, /id="riskOnly"/);
});

async function control(socket, acquire, expect = acquire) {
  let ack;
  const receive = (data, binary) => {
    if (!binary && JSON.parse(data).type === "control") ack = JSON.parse(data);
  };
  socket.on("message", receive);
  try {
    socket.send(JSON.stringify({ type: acquire ? "claim" : "release" }));
    await until(() => ack || socket.readyState === WebSocket.CLOSED, "control request timed out");
    assert.equal(ack?.writable, expect);
  } finally {
    socket.off("message", receive);
  }
}

test("remote file view follows shell cwd, previews quoted paths and records individual command times", {
  skip: process.platform !== "darwin" && "macOS zsh fixture",
}, async (t) => {
  const post = async (route, body) => {
    const res = await fetch(origin + "/api/" + route, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
    });
    const value = await res.json();
    assert.ok(res.ok, JSON.stringify(value));
    return value;
  };
  const folder = path.join(await fs.realpath(dir), "file tree ' demo");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "sample.txt"), "preview text");
  await post("hosts", {action:"add", host:"tree-host"});
  const state = await post("terminal/connect", {host:"tree-host"});
  const session = state.session.id;
  t.after(() => post("terminal/disconnect", {session}));
  const waitState = async predicate => {
    for (let i = 0; i < 100; i++) {
      const state = await (await fetch(origin + "/api/terminal")).json();
      if (predicate(state.session)) return;
      await delay(40);
    }
    assert.fail("waiting for shell prompt");
  };
  await waitState(s => s.cwd);
  await post("terminal/cd", {session, path:folder});
  await waitState(s => s.cwd === folder);
  await post("terminal/exec", {session, line:"sleep 0.2 && mkdir created"});
  await waitState(s => s.prompt >= 3);
  const list = await post("terminal/files", {session, kind:"list", path:folder, automatic:true});
  const history = await (await fetch(origin + "/api/ops/" + session)).json();
  assert.ok(history.events.some(row => row.actor === "system" && row.message.startsWith("自动刷新目录")));
  assert.ok(history.events.some(row => row.actor === "human" && row.is_input && row.message.startsWith("提交命令 cd")));
  assert.deepEqual(list.entries.map(e => e.name), ["created", "sample.txt"]);
  const file = await post("terminal/files", {session,kind:"preview",path:path.join(folder,"sample.txt")});
  assert.equal(file.text, "preview text");
  await post("terminal/exec", {session, line:"false"});
  await waitState(s => s.prompt >= 4);
  const log = await fs.readFile(path.join(dir,"audit","runs",session,"output.log"),"utf8");
  assert.match(log, /退出码 1/);
  assert.match(log, /\[开始 /);
  const elapsed = [...log.matchAll(/\[耗时 ([\d.]+) 秒\]/g)].map(m => Number(m[1]));
  assert.ok(elapsed.length >= 2 && elapsed.at(-2) >= 0.18, log);
});

test("reject rewritten remote paths before enqueuing through either CLI or API", async () => {
  const list = async () => (await fetch(origin + "/api/ops")).json();
  const before = await list();
  const bad = "C:/Program Files/Git/mnt/report.csv";
  await assert.rejects(manage("download", host, bad), /MSYS_NO_PATHCONV/);
  await assert.rejects(manage("upload", host, "./input", bad), /POSIX/);
  for (const remote of [bad, "/C:/tmp/file", "relative", "/mnt/../x", "\\\\server\\file", "/dir\nname"]) {
    const res = await fetch(origin + "/api/ops", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host, kind: "download", remote, review: true }),
    });
    assert.equal(res.status, 400, remote);
  }
  assert.equal((await list()).length, before.length);
});

test("wait verifies the downloaded file including empty files and prints its exact path", async () => {
  for (const remote of ["//mnt//./test 结果.csv", "/empty"]) {
    const { code, output, error } = await runCli(["download", host, remote, "--wait", "--purpose", "核对数据"]);
    assert.equal(code, 0, error);
    const op = JSON.parse(output);
    assert.equal(op.status, "success");
    assert.equal(op.remote, remote === "/empty" ? remote : "/mnt/test 结果.csv");
    assert.equal(op.downloadPath, path.join(dir, "audit", "runs", op.id, "download"));
    const data = await fs.readFile(op.downloadPath);
    assert.equal(data.toString(), remote === "/empty" ? "" : host + ":" + op.remote);
    assert.equal(op.downloadBytes, data.length);
    assert.ok(error.includes(op.downloadPath));
    const shown = await runCli(["show", op.id]);
    assert.ok(shown.error.trim().split("\n").at(-1).includes(op.downloadPath));
  }
  const upload = await runCli(["upload", host, "input", "/mnt//upload.txt", "--wait"]);
  assert.equal(upload.code, 0, upload.error);
  assert.equal(JSON.parse(upload.output).status, "success");
});

test("failed downloads stay failed in the last line, JSON and show exit code", async () => {
  for (const [remote, reason] of [["/missing", /找不到远端文件/], ["/denied", /访问被拒绝/], ["/no-output", /未生成本地下载文件/]]) {
    const result = await runCli(["download", host, remote, "--wait"]);
    const op = JSON.parse(result.output);
    assert.equal(result.code, 1);
    assert.equal(op.status, "failed");
    assert.match(op.summary, reason);
    const shown = await runCli(["show", op.id]);
    assert.equal(shown.code, 1);
    assert.match(shown.error.trim().split("\n").at(-1), reason);
    assert.match(shown.error, /下载失败/);
  }
});

test("submission, pending, timeout, unknown and confirmed completion are distinct", async () => {
  const submit = await runCli(["exec", host, "printf ready; sleep 0.1; printf done"]);
  assert.equal(submit.code, 0);
  assert.match(submit.error, /尚未完成/);
  const waited = await runCli(["wait", JSON.parse(submit.output).id]);
  assert.equal(waited.output, "readydone");
  assert.equal(waited.code, 0);
  const pending = await runCli(["exec", host, "true", "--wait"], true);
  assert.equal(pending.code, 3);
  assert.match(pending.error, /审批/);
  const failed = await runCli(["exec", host, "exit 7", "--wait"]);
  assert.equal(failed.code, 1);
  assert.match(failed.error, /退出码 7/);
  const unknown = await runCli(["exec", host, "exit 255", "--wait"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.error, /结果未知/);
  const timeout = await runCli(["exec", host, "sleep 2; printf finished", "--timeout", "1"]);
  assert.equal(timeout.code, 124);
  const resumed = await runCli(["wait", JSON.parse(timeout.output).id]);
  assert.equal(resumed.code, 0);
  assert.equal(resumed.output, "finished");
});

test("run reuses a single idle terminal and attributes only this command's output and status", {
  skip: process.platform !== "darwin" && "macOS zsh fixture",
}, async t => {
  const inspect = async () => (await (await fetch(origin + "/api/terminal")).json()).session;
  const post = (route, body) => fetch(origin + "/api/" + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  await post("hosts", {action:"add", host:"tree-host"});
  const cwd = await fs.realpath(dir);
  const run = (...args) => runCli(["run", "tree-host", ...args]);
  const reviewed = await runCli(["run", "tree-host", "true"], true);
  assert.match(reviewed.error, /审批/);
  const first = await run("cd '" + cwd + "' && export MARKOV_VALUE=kept && echo FIRST-ONLY");
  assert.equal(first.code, 0, first.error);
  assert.match(first.output, /FIRST-ONLY/);
  const session = (await inspect()).id;
  t.after(() => post("terminal/disconnect", {session}));
  const second = await run("printf '%s %s\\n' \"$MARKOV_VALUE\" \"$PWD\"", "--purpose", "确认共享环境");
  assert.equal(second.code, 0, second.error);
  assert.ok(second.output.includes("kept " + cwd), second.output);
  assert.doesNotMatch(second.output, /FIRST-ONLY|确认共享环境/);
  const failed = await run("false");
  assert.equal(failed.code, 1);
  assert.match(failed.error, /命令退出码 1/);
  const conflict = await runCli(["run", host, "true"]);
  assert.match(conflict.error, /其他主机/);
  assert.equal((await inspect()).id, session);
  const slow = await run("sleep 2", "--timeout", "1");
  assert.equal(slow.code, 124);
  assert.equal((await inspect()).ready, false);
  const blocked = await run("echo NEVER-SENT");
  assert.match(blocked.error, /未发送命令/);
  const audit = await (await fetch(origin + "/api/ops/" + session)).json();
  assert.ok(audit.events.some(e => e.purpose === "确认共享环境"));
  assert.doesNotMatch(JSON.stringify(audit.events), /NEVER-SENT/);
});

function cli(thread, agent = "", task = "", extraEnv = {}) {
  return (...args) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [fileURLToPath(new URL("../manage.mjs", import.meta.url)), ...args], {
      env: { ...process.env, MARKOV_SSH_PORT: new URL(origin).port, CODEX_THREAD_ID: thread,
        CODEX_SESSION_ID: "", MARKOV_SSH_AGENT: agent, MARKOV_SSH_TASK: task, MARKOV_SSH_VERBOSE: "", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", error = "";
    proc.stdout.on("data", data => out += data);
    proc.stderr.on("data", data => error += data);
    proc.on("error", reject);
    proc.on("close", code => code ? reject(new Error(error)) :
      resolve(args[1] === "read" || args.includes("--help") ? out : JSON.parse(out)));
  });
}

test("CLI respects the selected port and provides offline usage", async () => {
  for (const port of ["", "0", "65536", "47832/other"]) {
    await assert.rejects(cli("port", "", "", { MARKOV_SSH_PORT: port })("--help"), /MARKOV_SSH_PORT/);
  }
  const usage = await cli("help")("--help");
  assert.match(usage, /terminal connect[\s\S]*terminal exec[\s\S]*terminal read/);
  assert.match((await cli("")("terminal", "status")).hint, /--all/);
});

async function observe(t, id) {
  const socket = new WebSocket(origin.replace("http:", "ws:") + "/terminal/socket?session=" + id, { origin });
  t.after(() => socket.terminate());
  let screen = "";
  socket.on("message", (data, binary) => { if (binary) screen += data.toString(); });
  await once(socket, "open");
  await until(() => screen.includes("test-shell> "), "shell missing");
  return { socket, output: () => screen };
}

test("parallel CLI threads and subagents isolate PTYs, audit, cancellation and host selection", async (t) => {
  const a = cli("thread-A", "", "训练基线"), b = cli("thread-B");
  const connect = async (agent, name = host) => (await agent("terminal", "connect", name)).session;
  const [first, second] = await Promise.all([connect(a), connect(b)]);
  assert.notEqual(first.id, second.id);
  assert.equal((await connect(a)).id, first.id);
  const c = cli("thread-A", "review");
  const sub = await connect(c);
  assert.notEqual(sub.id, first.id);
  await a("host", "add", "key-config-host");
  const alt = await connect(a, "key-config-host");
  assert.notEqual(alt.id, first.id);
  const ambiguous = await a("terminal","status");
  assert.equal(ambiguous.session,null);
  assert.equal(ambiguous.sessions.length,2);
  const status = await b("terminal", "status");
  assert.equal(status.session.id, second.id);
  assert.deepEqual(status.sessions.filter(s => s.mine).map(s => s.id), [second.id]);
  assert.equal(status.sessions.length,1);
  assert.ok((await b("terminal","status","--all")).sessions.some(s => s.id === alt.id));
  const verbose = cli("thread-B", "", "", { MARKOV_SSH_VERBOSE: "1" });
  const legacy = await verbose("terminal", "connect", host);
  assert.equal(legacy.session.id, second.id);
  assert.ok(legacy.sessions.some(s => s.id === alt.id));
  const left = await observe(t, first.id), right = await observe(t, second.id);
  await a("terminal", "exec", first.id, "export SESSION_TEST=apple; echo A-ready");
  await b("terminal", "exec", second.id, 'echo B-${SESSION_TEST:-empty}');
  await until(() => /\nB-empty\r?\n/.test(right.output()), "B inherited A's state");
  assert.doesNotMatch(await a("terminal", "read", first.id), /B-empty/);
  assert.doesNotMatch(right.output(), /A-ready/);
  for (const args of [["terminal", "interrupt"], ["terminal", "disconnect"], ["cancel"], ["terminal","read"]])
    await assert.rejects(b(...args, first.id), /其他|归属/);
  await assert.rejects(b("terminal", "exec", first.id, "echo WRONG"), /其他|归属/);
  await a("terminal", "exec", first.id, 'echo still-$SESSION_TEST');
  await until(() => /\nstill-apple\r?\n/.test(left.output()), "A lost state");
  const audit = await (await fetch(origin + "/api/ops/" + first.id)).json();
  assert.match(audit.op.task, /训练基线/);
  assert.doesNotMatch(JSON.stringify(audit.events), /WRONG/);
  for (const [agent, s] of [[a, first], [b, second], [c, sub], [a, alt]])
    await agent("terminal", "disconnect", s.id);
});

test("a viewer cannot type or resize, only one tab can take over, close returns control", async (t) => {
  const agent = cli("watch-test");
  const { session: { id } } = await agent("terminal", "connect", host);
  const left = await observe(t, id), right = await observe(t, id);
  left.socket.send(Buffer.from("echo UNSAFE\r"));
  left.socket.send(JSON.stringify({ type: "resize", cols: 102, rows: 29 }));
  await agent("terminal", "exec", id, "stty size");
  await until(() => /\n\d+ \d+\r?\n/.test(left.output()), "size missing");
  assert.doesNotMatch(left.output(), /UNSAFE|29 102/);
  await control(left.socket, true);
  await control(right.socket, true, false);
  right.socket.send(Buffer.from("echo WRONG\r"));
  await assert.rejects(agent("terminal", "exec", id, "echo WRONG"), /接管/);
  await assert.rejects(agent("terminal", "interrupt", id), /接管/);
  await assert.rejects(agent("cancel", id), /接管/);
  left.socket.send(Buffer.from("echo HUMAN\r"));
  await until(() => /\nHUMAN\r?\n/.test(right.output()), "typing did not reach owner");
  assert.doesNotMatch(right.output(), /WRONG/);
  left.socket.close();
  await once(left.socket, "close");
  await agent("terminal", "exec", id, "echo BACK");
  await until(() => /\nBACK\r?\n/.test(right.output()), "control was not returned");
  await agent("terminal", "disconnect", id);
});

test("manual shells and anonymous clients start independently and sharing requires opt-in", async () => {
  const open = async () => (await (await fetch(origin + "/api/terminal/connect", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ host })
  })).json()).session.id;
  const x = await open(), y = await open();
  assert.notEqual(x, y);
  const a = cli("shared-a"), b = cli("shared-b"), anon = cli("");
  await assert.rejects(a("terminal", "interrupt", x), /其他|归属/);
  const fresh = async () => (await anon("terminal", "connect", host)).session.id;
  const one = await fresh(), two = await fresh();
  assert.notEqual(one, two);
  const share = async client => (await client("terminal", "connect", host, "--shared", "pair")).session;
  const shared = await share(a);
  await assert.rejects(b("terminal", "interrupt", shared.id), /其他|归属/);
  assert.equal((await share(b)).id, shared.id);
  await b("terminal", "exec", shared.id, "echo SHARED");
  assert.notEqual((await a("terminal", "connect", host)).session.id, shared.id);
  for (const id of [x, y, one, two, shared.id, (await a("terminal", "connect", host)).session.id])
    await fetch(origin + "/api/terminal/disconnect", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({session: id})
    });
});

test("host remove only hides the named server and records each change once", async () => {
  const agent = cli("host-removal");
  const target = "ops@removal.example";
  const before = await agent("host", "list");
  const added = await agent("host", "add", target);
  await agent("host", "key-config", target, "--user", "operator", "--port", "2200");
  await assert.rejects(agent("host", "remove"), /用法/);
  await assert.rejects(agent("host", "remove", target, "extra"), /用法/);
  assert.deepEqual(await agent("host", "list"), added);
  assert.deepEqual(await agent("host", "remove", target), before);
  assert.deepEqual(await agent("host", "list"), before);
  assert.deepEqual(await agent("host", "delete", target), before);
  assert.deepEqual(await agent("host", "add", target), added);
  const restored = await agent("host", "target", target);
  assert.equal(restored.keyConfig.username, "operator");
  assert.equal(restored.keyConfig.port, "2200");
  const db = new DatabaseSync(path.join(dir, "audit", "audit.sqlite"), { readOnly: true });
  try {
    const changes = db.prepare("SELECT action FROM host_changes WHERE host=? ORDER BY rowid").all(target);
    assert.deepEqual(changes.map(row => row.action), ["add", "remove", "add"]);
  } finally {
    db.close();
  }
});

test("DELETE validates the host alias and returns the updated list", async () => {
  const agent = cli("host-api");
  const target = "user@api.example";
  const before = await agent("host", "list");
  const added = await agent("host", "add", target);
  const remove = alias => fetch(origin + "/api/hosts/" + encodeURIComponent(alias), { method: "DELETE" });
  assert.equal((await remove(target + "/other")).status, 400);
  assert.deepEqual(await agent("host", "list"), added);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await remove(target);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), before);
  }
  assert.deepEqual(await agent("host", "list"), before);
});

test("a human can name a session without changing its identity, host or audit origin", async () => {
  const a = cli("rename-thread", "", "初始任务");
  const { session } = await a("terminal", "connect", host);
  const post = (route, body) => fetch(origin + "/api/" + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    assert.equal((await post("hosts", { host, action: "remove" })).status, 409);
    assert.equal((await fetch(origin + "/api/hosts/" + host, { method: "DELETE" })).status, 409);
    await assert.rejects(a("host", "remove", host), /仍有持久化终端/);
    const rename = (name, actor = "human") => post("terminal/rename", { session: session.id, name, actor });
    assert.equal((await rename("   ")).status, 400);
    assert.equal((await rename("名称", "agent")).status, 403);
    const renamed = await rename("场景 3");
    assert.equal(renamed.status, 200);
    const { session: again } = await a("terminal", "connect", host);
    assert.equal(again.id, session.id);
    assert.equal(again.nickname, "场景 3");
    assert.equal(again.task, "初始任务");
    const record = await (await fetch(origin + "/api/ops/" + session.id)).json();
    assert.ok(record.events.some(e => e.actor === "human" && e.message.includes("场景 3")));
    assert.match(record.op.task, /场景 3/);
    assert.match(record.op.task, /初始任务/);
  } finally {
    await a("terminal", "disconnect", session.id);
  }
});

test("connection policy changes isolate shared and private terminals without terminating existing shells", async () => {
  const agent = cli("route-check");
  const sessions = new Set();
  async function open(...flags) {
    const {session} = await agent("terminal","connect",host,...flags);
    sessions.add(session.id);
    return session;
  }
  const saved = (await agent("route","list",host)).selected;
  try {
    const first = await open();
    const shared = await open("--shared","demo");
    await agent("route","set",host,"direct");
    const second = await open();
    assert.notEqual(first.id,second.id);
    assert.equal(second.routeId,"direct");
    assert.equal((await open()).id,second.id);
    assert.notEqual((await open("--shared","demo")).id,shared.id);
    assert.equal((await open("--route","system","--shared","demo")).id,shared.id);
    assert.equal((await open("--route","system")).id,first.id);
    const target = await agent("host","target",host);
    assert.match(target.command,/ProxyCommand=none/);
    assert.equal(target.route.id,"direct");
    await assert.rejects(agent("terminal","connect",host,"--route","bad-id"),/不存在/);
  } finally {
    await agent("route","set",host,saved);
    for (const id of sessions) await agent("terminal","disconnect",id);
  }
});

test("both removal APIs protect jump hosts, restored hosts keep their connection policy", async () => {
  const agent = cli("route-removal");
  const gateway = "gate.example";
  await agent("host","add",gateway);
  await agent("route","set",gateway,"direct");
  const change = body => fetch(origin + "/api/routes", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
  });
  const {id} = await (await change({action:"save",type:"jump",address:gateway,name:"Gate"})).json();
  assert.ok(id);
  await assert.rejects(agent("host","remove",gateway),/跳板机/);
  const response = await fetch(origin + "/api/hosts/" + gateway,{method:"DELETE"});
  assert.match(await response.json(),/跳板机/);
  assert.ok((await change({action:"delete",id})).ok);
  await agent("host","remove",gateway);
  await agent("host","add",gateway);
  assert.equal((await agent("route","list",gateway)).selected,"direct");
});

test("agent steps describe purpose, retain shared attribution, protect input and survive a task switch", async () => {
  const a = cli("steps-a","分析"), b = cli("steps-b","验证"), other = cli("steps-outsider");
  const {session} = await a("terminal","connect",host,"--shared","steps","--task","定位异常");
  const view = async () => (await a("terminal","status","--all")).sessions.find(s => s.id === session.id);
  const id = session.id;
  try {
    await b("terminal","connect",host,"--task","验证结果","--shared","steps");
    const submitted = await a("terminal","exec",id,"pwd","--purpose","定位工作目录");
    assert.equal(submitted.submitted,true);
    assert.equal(submitted.purpose,"定位工作目录");
    assert.equal(submitted.next,"manage terminal read " + id);
    assert.equal(submitted.sessions,undefined);
    assert.equal(submitted.session.task,"定位异常");
    const first = await view();
    assert.equal(first.steps[0].purpose,"定位工作目录");
    assert.equal(first.steps[0].task,"定位异常");
    assert.equal(first.steps[0].command,"pwd");
    assert.match(first.steps[0].agent,/分析/);
    assert.equal((await b("terminal","report",id,"blocked","依赖尚未就绪")).report,"blocked");
    const report = await view();
    assert.equal(report.agents.length,2);
    assert.equal(report.agents[0].last.command,"pwd");
    assert.equal(report.agents[1].last.status,"blocked");
    assert.equal(report.steps[0].task,"验证结果");
    assert.equal((await other("terminal","status")).sessions.length,0);
    assert.equal((await other("terminal","status","--all")).sessions.find(s=>s.id===id).steps,undefined);
    await assert.rejects(other("terminal","report",id,"done","wrong"),/其他/);
    await assert.rejects(a("terminal","report",id,"invalid","wrong"),/running/);
    await a("terminal","connect",host,"--shared","steps","--task","检查配置");
    const next = await view();
    assert.equal(next.id,id);
    assert.equal(next.agents[0].task,"检查配置");
    assert.equal(next.agents[1].task,"验证结果");
    await a("terminal","send",id,"echo NON_PREVIEW_INPUT");
    assert.doesNotMatch(JSON.stringify(await view()),/NON_PREVIEW_INPUT/);
    await b("terminal","exec",id,"echo --token TEST_PREVIEW_ONLY");
    assert.doesNotMatch(JSON.stringify(await view()),/TEST_PREVIEW_ONLY/);
    const events = (await (await fetch(origin + "/api/ops/" + id)).json()).events;
    for (const expected of ["定位工作目录","依赖尚未就绪","检查配置"])
      assert.ok(events.some(e => e.message.includes(expected)));
  } finally {
    await a("terminal","disconnect",id);
  }
});

test("one-shot commands keep the agent name and purpose without a raw Codex thread id", async () => {
  const op = await cli("private-thread-id","部署检查","核对部署路径")("exec",host,"pwd","--purpose","确认工作目录");
  assert.match(op.agentName,/部署检查/);
  assert.equal(op.purpose,"确认工作目录");
  assert.equal(op.task,"核对部署路径");
  assert.doesNotMatch(JSON.stringify(op), /private-thread-id/);
});

test("custom download paths compose with --wait, --purpose and automatic renaming", async () => {
  const saved = path.join(dir, "结果 1.csv");
  await fs.writeFile(saved, "original");
  for (const options of [["--dir",dir], ["--output",saved]]) {
    const result = await runCli(["download",host,"/mnt/结果 1.csv","--wait",...options,"--purpose","核对报告"]);
    assert.equal(result.code, 0, result.error);
    const op = JSON.parse(result.output);
    assert.equal(op.purpose, "核对报告");
    assert.equal(op.downloadPath, op.local);
    assert.notEqual(op.local, saved);
    assert.equal(op.downloadBytes, Buffer.byteLength(host+":/mnt/结果 1.csv"));
  }
  assert.equal(await fs.readFile(saved, "utf8"), "original");
});

test("manual CLI run preserves its own cwd and environment", {skip:process.platform !== "darwin"}, async t => {
  const first = await runCli(["--human", "run", "tree-host", "export REUSE_CLI=kept"]);
  assert.equal(first.code, 0, first.error);
  const id = first.error.match(/持久化会话 ([a-f0-9-]+)/)[1];
  t.after(() => runCli(["--human", "terminal", "disconnect", id]));
  const next = await runCli(["--human", "run", "tree-host", "echo $REUSE_CLI"]);
  assert.equal(next.code, 0, next.error);
  assert.match(next.output, /kept/);
});
