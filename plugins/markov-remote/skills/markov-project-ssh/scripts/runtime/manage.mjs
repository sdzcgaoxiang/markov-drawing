import os from "node:os";
import { remotePath, inProgress, summary } from "./operation.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expandHome } from "./download.mjs";
import { fileURLToPath } from "node:url";
const port = process.env.MARKOV_SSH_PORT ?? "47832";
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
  console.error("MARKOV_SSH_PORT 必须是 1 到 65535 的端口号");
  process.exit(1);
}
const base = "http://127.0.0.1:" + port;
// Manual CLI invocations can opt in explicitly without changing other agents' environments.
const actor = process.argv[2] === "--human" ? "human" : "agent";
const [verb = "open", ...args] = process.argv.slice(actor === "human" ? 3 : 2);

const thread = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID || "";
const alias = process.env.MARKOV_SSH_AGENT?.trim() || "";
// Keep the raw conversation identifier out of the panel and audit logs.
const owner = thread || alias
  ? createHash("sha256").update(JSON.stringify([thread, alias])).digest("hex").slice(0, 32)
  : "";
const task = process.env.MARKOV_SSH_TASK?.trim() || "";
const purpose = process.env.MARKOV_SSH_PURPOSE?.trim() || "";
const scope = "owner=" + encodeURIComponent(owner);
async function api(route, body, signal) {
  const r = await fetch(
    base + "/api/" + route,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, actor, owner, manual: actor === "human" }),
        }
      : { signal },
  );
  const value = await r.json();
  if (!r.ok) throw Error(value);
  return value;
}
async function ensure() {
  try {
    await api("terminal");
    return;
  } catch (e) {
    if (e.cause?.code !== "ECONNREFUSED") throw e;
  }
  const data =
    process.env.MARKOV_SSH_DATA ||
    path.join(os.homedir(), ".markov-project-ssh");
  fs.mkdirSync(data, { recursive: true, mode:0o700 });
  const fd = fs.openSync(data + "/service.log", "a");
  const proc = spawn(
    process.execPath,
    [fileURLToPath(new URL("server.mjs", import.meta.url))],
    { stdio: ["ignore", fd, fd], detached: true, windowsHide:true },
  );
  proc.unref();
  fs.closeSync(fd);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      await api("terminal");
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
  if (action === "remove" || action === "delete") {
    if (!targetHost || rest.length) throw Error("用法: host " + action + " HOST");
    return api("hosts", { action: "remove", host: targetHost });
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
    "用法: host list | add HOST | remove HOST | delete HOST | target HOST | bootstrap-key HOST --user USER [--port PORT] [--identity FILE] | key-config HOST [--user USER] [--port PORT] [--identity FILE] | login HOST --user USER [--port PORT]",
  );
}

// A command receipt describes its target only. The browser still receives the
// full state, and "status --all" retains the previous inventory for maintenance.
function target(s) {
  const { id, host, status, mine, controlled, route, routeId, nickname, shared, cwd, ready, prompt } = s;
  return { id, host, task: s.myTask ?? s.task, nickname, status, mine, controlled, route, routeId, shared, cwd, ready, prompt };
}
function receipt(action, state) {
  if (process.env.MARKOV_SSH_VERBOSE === "1" || !state?.session) return state;
  const session = target(state.session);
  const result = { session, mode: state.mode };
  if (action === "exec" || action === "send") {
    result.submitted = true;
    const step = state.session.steps?.[0];
    if (action === "exec" && step?.kind === "exec" && step.purpose) result.purpose = step.purpose;
    result.next = "manage terminal read " + session.id;
  }
  if (action === "report") result.report = state.session.steps?.[0]?.status;
  return result;
}

async function terminal([action, first, second, name, ...extra]) {
  if (action === "status") {
    if ((first !== undefined && first !== "--all") || second !== undefined) throw Error("用法: terminal status [--all]");
    const state = await api("terminal?" + scope);
    if (first === "--all" || process.env.MARKOV_SSH_VERBOSE === "1") return state;
    if (!Array.isArray(state.sessions)) throw Error("旧版管理台不支持按身份筛选，使用 terminal status --all 查看");

    const sessions = state.sessions.filter(s => s.mine && s.status !== "ended").map(target);
    return { session: sessions.length === 1 ? sessions[0] : null, sessions,
      ...(!owner && {hint:"未设置 Agent 身份，查看所有会话用 terminal status --all"}) };
  }
  if (action === "mode" && first) return api("terminal/mode", { mode: first });
  if (action === "connect" && first) {
    const flags = [second, name, ...extra].filter(v => v !== undefined).flatMap(v =>
      v.startsWith("--purpose=") ? ["--purpose", v.slice(10)] : [v]);
    const opts = {};
    while (flags.length) {
      const [key, value] = flags.splice(0, 2);
      if (!["--shared","--route","--task","--purpose"].includes(key) || !value?.trim() || opts[key])
        throw Error("用法: terminal connect HOST [--shared NAME] [--route ID] [--task NAME]");
      opts[key] = value.trim();
    }
    if (opts["--route"]) await api("routes");
    const state = await api("terminal?" + scope);
    if (!Array.isArray(state.sessions)) throw Error("管理台仍为单会话旧版，请检查现有操作并重启管理台");
    return api("terminal/connect", { host: first, alias, shared: opts["--shared"], route: opts["--route"],
      purpose: opts["--purpose"] || purpose, task: opts["--task"] || task });
  }
  if (action === "read" && first) {
    const { output } = await api("terminal/output?session=" + encodeURIComponent(first) + "&" + scope);
    process.stdout.write(Buffer.from(output, "base64"));
    return;
  }
  if (["send", "exec"].includes(action) && first && second !== undefined) {
    if (name?.startsWith("--purpose=")) { extra.unshift(name.slice(10)); name = "--purpose"; }
    if (extra.length > 1 || (name !== undefined && (action !== "exec" || name !== "--purpose" || !extra[0]?.trim())))
      throw Error('用法: terminal exec ID "COMMAND" [--purpose "本步目的"]');
    return api("terminal/" + action, { session: first, line: second, task,
      purpose: action === "exec" ? extra[0] || purpose : "" });
  }
  if (action === "report" && first && second && name && !extra.length) {
    return api("terminal/report", { session: first, status: second, note: name, task });
  }
  if (["interrupt", "disconnect"].includes(action) && first) {
    return api("terminal/" + action, { session: first });
  }
  throw Error('用法: terminal status [--all] | mode single/persistent | connect HOST [--shared NAME] | read ID | exec ID "COMMAND" | send ID "INPUT" | report ID running|waiting|blocked|done "NOTE" | interrupt ID | disconnect ID');
}

function operationOptions(rest, download = false) {
  let target;
  let purpose = process.env.MARKOV_SSH_PURPOSE || "", wait = false, timeout = 300;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (download && ["--dir", "--output"].includes(arg)) {
      const value = expandHome(rest[++i] || "");
      if (target || !value.trim() || value.startsWith("--"))
        throw Error("用法: download HOST REMOTE [--dir DIRECTORY | --output FILE]");
      if (arg === "--output" && (/[\\/]$/.test(value) || [".",".."].includes(path.basename(value)) ||
          fs.statSync(value, {throwIfNoEntry:false})?.isDirectory()))
        throw Error("--output 需要指定文件名，保存到目录请用 --dir");
      target = arg === "--dir" ? {directory:path.resolve(value)}
        : {directory:path.resolve(path.dirname(value)), name:path.basename(value)};
    } else if (arg === "--wait") wait = true;
    else if (arg === "--timeout") {
      timeout = Number(rest[++i]);
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 86400)
        throw Error("--timeout 需要 1 到 86400 之间的秒数");
      wait = true;
    } else if (arg === "--purpose" && rest[i + 1] !== undefined && !rest[i + 1].startsWith("--")) {
      purpose = rest[++i];
    } else if (arg.startsWith("--purpose=")) purpose = arg.slice(10);
    else throw Error('可用选项为 --wait、--timeout 秒数、--purpose "操作目的"');
  }
  return { purpose, wait, timeout, target };
}

function report(op, detail = {}, { waiting = false, timedOut = false, stream = false } = {}) {
  let message = detail.summary || summary(op);
  const result = { ...op };
  if (timedOut) {
    message = "等待超时，操作尚未确认完成，未取消远端任务";
    result.timedOut = true;
    process.exitCode = 124;
  } else if (op.status === "success" && op.kind === "download") {
    const file = detail.downloadPath;
    result.downloadPath = file || null;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw Error("not a regular file");
      result.downloadBytes = stat.size;
      message += " · 本地文件 " + file + "（" + stat.size + " 字节）";
    } catch {
      result.downloadBytes = null;
      message = "下载记录为成功，但当前无法核验本地文件 " + (file || "");
      process.exitCode = 1;
    }
  } else if (op.status === "pending") {
    if (waiting) process.exitCode = 3;
  } else if (!inProgress(op) && op.status !== "success") {
    process.exitCode = op.status === "unknown" ? 2 : 1;
  }
  const next = op.kind === "terminal" && inProgress(op)
    ? " · 读取会话请用 manage terminal read " + op.id
    : inProgress(op) || op.status === "pending"
      ? " · 继续跟踪请用 manage wait " + op.id
      : " · 操作 " + op.id;
  if (stream) console.error(JSON.stringify({ op, events: detail.events, downloadPath: detail.downloadPath }));
  else console.log(JSON.stringify({ ...result, summary: message }, null, 2));
  console.error(message + next);
}

async function follow(id, { wait, timeout, stream }) {
  if (!/^[\da-f-]+$/i.test(id || "")) throw Error("请提供有效操作编号");
  const deadline = performance.now() + timeout * 1000;
  const signal = wait ? AbortSignal.timeout(timeout * 1000) : undefined;
  let offset = 0, last;
  for (;;) {
    let detail;
    try {
      detail = await api("ops/" + id + "?offset=" + offset + (stream ? "" : "&result=1"), undefined, signal);
    } catch (error) {
      if (signal?.aborted) {
        if (last) return report(last.op, last, { waiting: true, timedOut: true, stream });
        process.exitCode = 124;
        console.error("等待超时，操作结果待核实 · 继续跟踪请用 manage wait " + id);
        return;
      }
      throw Error("无法确认操作 " + id + " 的结果，请用 manage show " + id + " 核实。 " + error.message);
    }
    if (stream && detail.output) process.stdout.write(Buffer.from(detail.output, "base64"));
    offset = detail.next;
    const running = inProgress(detail.op);
    const remaining = deadline - performance.now();
    const timedOut = wait && running && remaining <= 0;
    if (!timedOut && detail.more && stream) continue;
    if (!timedOut && wait && running) {
      last = detail;
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 300)));
      continue;
    }
    return report(detail.op, detail, { waiting: wait, timedOut, stream });
  }
}

// A single agent invocation still uses the same PTY, cwd and environment as the panel.
async function runPersistent([host, line, ...rest]) {
  const { purpose, timeout } = operationOptions(rest);
  if (!host || !line?.trim() || /[\x00-\x1f\x7f-\x9f]/.test(line))
    throw Error('用法: run HOST "单行命令" [--purpose "目的"] [--timeout 秒数]');
  if (process.env.MARKOV_SSH_REVIEW === "1")
    throw Error("已开启审批，未发送命令。请使用 manage exec HOST COMMAND --wait 提交审批。");

  const state = await api("terminal?" + scope);
  if (!Array.isArray(state.sessions)) throw Error("请先升级管理台并重启，未发送命令");
  const own = state.sessions.filter(s => s.mine && s.actor === actor && !s.shared && s.status !== "ended");
  if (own.length && own.every(s => s.host !== host))
    throw Error("当前身份已连接其他主机，未发送命令。请先用 terminal connect 指定目标主机");
  const {session: initial} = await api("terminal/connect", {host, alias, task, reuse:true});
  const id = initial.id;
  let session = initial;
  const deadline = performance.now() + timeout * 1000;
  const readyDeadline = Math.min(deadline, performance.now() + 12000);
  if (session.ready === undefined) throw Error("服务版本不支持 run，未发送命令。请使用 terminal exec 和 terminal read。");
  while (!session.ready && !session.prompt && performance.now() < readyDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    session = (await api("terminal?" + scope)).sessions.find(s => s.id === id);
    if (session?.id !== id || session.status !== "connected")
      throw Error("SSH 会话已变化或结束，未发送命令。请查看 manage show " + id);
  }
  if (performance.now() >= deadline) {
    process.exitCode = 124;
    console.error("等待空闲提示符超时，未发送命令。请用 manage terminal read " + id + " 检查会话");
    return;
  }
  if (!session.ready)
    throw Error("未检测到空闲提示符，未发送命令。请用 manage terminal read " + id + " 检查会话，勿自动改用单次执行。");

  console.error("持久化会话 " + id + " · " + host);
  const ticket = await api("terminal/run", { host, session: id, line, purpose });
  const route = "terminal/run?session=" + id + "&id=" + ticket.id + "&" + scope;
  for (;;) {
    let result;
    try {
      result = await api(route);
    } catch (error) {
      process.exitCode = 2;
      console.error(error.message + "。命令结果待核实，请用 manage show " + id + " 检查，勿重复提交");
      return;
    }
    if (result.status !== "running") {
      if (result.output) process.stdout.write(Buffer.from(result.output, "base64"));
      if (result.truncated) console.error("输出超出近期缓冲区，请用 manage show " + id + " 查看完整转录");
      if (result.code == null) {
        process.exitCode = 2;
        console.error("未取得可靠的命令退出码，请核对会话记录，勿重复提交");
      } else {
        process.exitCode = result.code === 0 ? 0 : 1;
        console.error("命令退出码 " + result.code + " · 耗时 " + result.elapsed + " ms");
      }
      return;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      process.exitCode = 124;
      console.error("等待超时，未中断命令。请用 manage terminal read " + id + " 核实，勿重复提交");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 150)));
  }
}

async function run() {
  if (verb === "--help" || verb === "help" || (verb === "terminal" && args[0] === "--help")) {
    console.log(`manage terminal connect HOST --task '任务名'
manage terminal exec ID '命令' --purpose '本步目的'
manage terminal read ID
manage terminal status [--all]
manage run HOST "命令" [--purpose "本步目的"]
manage download HOST REMOTE [--dir DIRECTORY | --output FILE] [--wait]

每个 Agent 沿用自己的 MARKOV_SSH_AGENT。ID 使用 connect 返回的 session.id。
exec 表示已提交，读取输出后再判断结果。status 默认只列本人活动终端，--all 查看所有会话。`);
    return;
  }
  await ensure();
  if (verb === "open") {
    if (process.platform === "win32") {
      spawn("rundll32.exe", ["url.dll,FileProtocolHandler", base], { stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("/usr/bin/open", [base], { stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [base], { stdio: "ignore" }).unref();
    }
    return;
  }
  if (verb === "start") {
    console.log(base);
    return;
  }
  if (verb === "run") return runPersistent(args);
  if (verb === "route") {
    const [action, host, route] = args;
    if (action === "list") return api("routes" + (host ? "?host=" + encodeURIComponent(host) : ""));
    if (action === "set" && host && route) return api("routes", { action, host, route });
    if (action === "default" && host) return api("routes", { action: "set", route: host });
    if (action === "test" && host) {
      const result = await api("routes", { action, host, route });
      if (!result.ok) process.exitCode = 1;
      return result;
    }
    throw Error("用法: route list [HOST] | set HOST ID | default ID | test HOST [ID]");
  }
  if (verb === "host") return hostCommand(args);
  if (verb === "terminal") {
    const result = await terminal(args);
    if (["status", "read", "mode"].includes(args[0])) return result;
    return receipt(args[0], result);
  }
  if (verb === "list") return api("ops");
  if (verb === "cancel") return api("ops/" + args[0] + "/cancel", {});
  if (verb === "show" || verb === "wait") {
    const options = args.slice(1);
    if (options.length && (options.length !== 2 || options[0] !== "--timeout" || verb !== "wait"))
      throw Error("用法: show ID | wait ID [--timeout 秒数]");
    return follow(args[0], { ...operationOptions(options), wait: verb === "wait", stream: true });
  }
  const [host, a, b] = args;
  if (
    !["exec", "upload", "download"].includes(verb) ||
    !a ||
    (verb === "upload" && !b)
  )
    throw Error(
      '用法: [--human] run HOST "COMMAND" [--purpose "目的"] | open | start | host ACTION | list | show ID | wait ID [--timeout 秒数] | cancel ID | terminal ACTION | exec HOST "COMMAND" | upload HOST LOCAL REMOTE | download HOST REMOTE [--dir DIRECTORY | --output FILE]（可追加 --purpose "目的" --wait --timeout 秒数）',
    );
  const options = operationOptions(args.slice(verb === "upload" ? 3 : 2), verb === "download");
  if (verb === "exec" && process.env.MARKOV_SSH_REVIEW !== "1") {
    console.error('本次为独立 Shell，不继承共享会话。后续常规命令请用 manage run HOST "命令"。');
  }
  const op = await api(options.target ? "downloads" : "ops", {
    ...options.target, alias,
    host,
    kind: verb,
    purpose: options.purpose,
    cmd: verb === "exec" ? a : "",
    remote: verb === "exec" ? "" : remotePath(verb === "upload" ? b : a),
    local: verb === "upload" ? path.resolve(a) : "",
    task: process.env.MARKOV_SSH_TASK || "",
    review: process.env.MARKOV_SSH_REVIEW === "1",
  });
  if (options.wait || (!inProgress(op) && op.status !== "pending")) {
    if (inProgress(op)) console.error("已提交，等待结果 · 操作 " + op.id);
    return follow(op.id, options);
  }
  report(op);
}
try {
  const value = await run();
  if (value !== undefined) console.log(JSON.stringify(value, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
