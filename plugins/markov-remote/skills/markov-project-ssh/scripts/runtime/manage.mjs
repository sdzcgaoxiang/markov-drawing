import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const base = "http://127.0.0.1:" + (process.env.MARKOV_SSH_PORT || 47832);
const [verb = "open", ...args] = process.argv.slice(2);
async function api(route, body) {
  const r = await fetch(
    base + "/api/" + route,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, actor: "agent" }),
        }
      : {},
  );
  const value = await r.json();
  if (!r.ok) throw Error(value);
  return value;
}
async function ensure() {
  try {
    await api("ops");
    return;
  } catch (e) {
    if (e.cause?.code !== "ECONNREFUSED") throw e;
  }
  const data =
    process.env.MARKOV_SSH_DATA ||
    path.join(os.homedir(), ".markov-project-ssh");
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const fd = fs.openSync(data + "/service.log", "a");
  const proc = spawn(
    process.execPath,
    [fileURLToPath(new URL("server.mjs", import.meta.url))],
    { stdio: ["ignore", fd, fd], detached: true, windowsHide: true },
  );
  proc.unref();
  fs.closeSync(fd);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      await api("ops");
      return;
    } catch {}
  }
  throw Error("管理台启动失败，查看 " + data + "/service.log");
}
function parseFlags(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (["--user", "-u"].includes(flag) && argv[i + 1] !== undefined) {
      options.username = argv[++i];
    } else if (["--port", "-p"].includes(flag) && argv[i + 1] !== undefined) {
      options.port = argv[++i];
    } else if (["--identity", "-i"].includes(flag) && argv[i + 1] !== undefined) {
      options.identityFile = argv[++i];
    } else {
      throw Error("未知参数: " + flag);
    }
  }
  return options;
}

async function readPasswordFromStdin() {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
    if (!text) throw Error("请通过标准输入提供 SSH 密码");
    return text;
  }
  process.stderr.write("SSH 密码: ");
  return new Promise((resolve, reject) => {
    let value = "";
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    function cleanup() {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
    }
    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          reject(Error("已取消输入密码"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          if (!value) reject(Error("密码不能为空"));
          else resolve(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    }
    stdin.on("data", onData);
  });
}

async function hostCommand([action, targetHost, ...rest]) {
  if (action === "list") return api("hosts");
  if (action === "add" && targetHost) {
    return api("hosts", { action: "add", host: targetHost });
  }
  if (action === "target" && targetHost) {
    return api("target?host=" + encodeURIComponent(targetHost));
  }
  if (action === "key-config" && targetHost) {
    const { username = "", port = "", identityFile = "" } = parseFlags(rest);
    await api("hosts", { action: "add", host: targetHost });
    return api("key-config", { host: targetHost, username, port, identityFile });
  }
  if (action === "bootstrap-key" && targetHost) {
    const { username = "", port = "", identityFile = "" } = parseFlags(rest);
    if (!username) throw Error("请通过 --user 指定 SSH 用户名");
    const password = await readPasswordFromStdin();
    await api("hosts", { action: "add", host: targetHost });
    return api("bootstrap-key", {
      host: targetHost,
      username,
      port,
      password,
      identityFile,
    });
  }
  if (action === "login" && targetHost) {
    const { username = "", port = "" } = parseFlags(rest);
    if (!username) throw Error("请通过 --user 指定 SSH 用户名");
    const password = await readPasswordFromStdin();
    await api("hosts", { action: "add", host: targetHost });
    return api("login", { host: targetHost, username, port, password });
  }
  throw Error(
    "用法: host list | add HOST | target HOST | bootstrap-key HOST --user USER [--port PORT] [--identity FILE] | key-config HOST [--user USER] [--port PORT] [--identity FILE] | login HOST --user USER [--port PORT]",
  );
}

async function terminal([action, first, second]) {
  if (action === "status") return api("terminal");
  if (action === "mode" && first) return api("terminal/mode", { mode: first });
  if (action === "connect" && first) return api("terminal/connect", { host: first });
  if (action === "read" && first) {
    const { output } = await api("terminal/output?session=" + encodeURIComponent(first));
    process.stdout.write(Buffer.from(output, "base64"));
    return;
  }
  if (["send", "exec"].includes(action) && first && second !== undefined) {
    return api("terminal/" + action, { session: first, line: second });
  }
  if (["interrupt", "disconnect"].includes(action) && first) {
    return api("terminal/" + action, { session: first });
  }
  throw Error('用法: terminal status | mode single/persistent | connect HOST | read ID | exec ID "COMMAND" | send ID "INPUT" | interrupt ID | disconnect ID');
}

async function run() {
  await ensure();
  if (verb === "open") {
    const windows = process.platform === "win32";
    const opener = windows ? "rundll32.exe" : "/usr/bin/open";
    spawn(opener, windows ? ["url.dll,FileProtocolHandler", base] : [base], { stdio: "ignore", windowsHide: true }).unref();
    return;
  }
  if (verb === "start") {
    console.log(base);
    return;
  }
  if (verb === "host") return hostCommand(args);
  if (verb === "terminal") return terminal(args);
  if (verb === "list") return api("ops");
  if (verb === "cancel") return api("ops/" + args[0] + "/cancel", {});
  if (verb === "show") {
    let offset = 0;
    for (;;) {
      const d = await api("ops/" + args[0] + "?offset=" + offset);
      process.stdout.write(Buffer.from(d.output, "base64"));
      offset = d.next;
      if (!d.more) {
        console.error(JSON.stringify({ op: d.op, events: d.events }));
        return;
      }
    }
  }
  const [host, a, b] = args;
  if (
    !["exec", "upload", "download"].includes(verb) ||
    !a ||
    (verb === "upload" && !b)
  )
    throw Error(
      '用法: open | start | host ACTION | list | show ID | cancel ID | terminal ACTION | exec HOST "COMMAND" | upload HOST LOCAL REMOTE | download HOST REMOTE',
    );
  return api("ops", {
    host,
    kind: verb,
    cmd: verb === "exec" ? a : "",
    remote: verb === "upload" ? b : verb === "download" ? a : "",
    local: verb === "upload" ? path.resolve(a) : "",
    task: process.env.MARKOV_SSH_TASK || "",
    review: process.env.MARKOV_SSH_REVIEW === "1",
  });
}
try {
  const value = await run();
  if (value !== undefined) console.log(JSON.stringify(value, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
