import fs from "node:fs";
import os from "node:os";
import { randomUUID } from "node:crypto";
import pty from "node-pty";
import WebSocket, { WebSocketServer } from "ws";
import { createEchoedCommandAudit } from "./risk-audit.mjs";

import { sessionCommand, shellOutput, shellQuote } from "./shell-session.mjs";
import { readFiles } from "./remote-files.mjs";

const assets = new Map([
  ["/terminal/file-tree.mjs", ["file-tree.mjs", "text/javascript; charset=utf-8"]],
  ["/panel.mjs", ["panel.mjs", "text/javascript; charset=utf-8"]],
  ["/terminal/login-command.mjs", ["login-command.mjs", "text/javascript; charset=utf-8"]],
  ["/terminal/client.mjs", ["terminal-client.mjs", "text/javascript; charset=utf-8"]],
  ["/terminal/xterm.js", ["node_modules/@xterm/xterm/lib/xterm.js", "text/javascript; charset=utf-8"]],
  ["/terminal/fit.js", ["node_modules/@xterm/addon-fit/lib/addon-fit.js", "text/javascript; charset=utf-8"]],
  ["/terminal/xterm.css", ["node_modules/@xterm/xterm/css/xterm.css", "text/css; charset=utf-8"]],
]);

export function serveTerminal(res, pathname) {
  const asset = assets.get(pathname);
  if (!asset) return false;
  const [file, mime] = asset;
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(fs.readFileSync(new URL(file, import.meta.url)));
  return true;
}

export function attachTerminals(server, origin, isHostAllowed, sshConnection, audit) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
  });
  const expectedHost = new URL(origin).host;
  const epoch = randomUUID();
  let mode = "single";
  let revision = 0;
  let session = null;

  function state() {
    return {
      epoch, revision, mode,
      session: session && {
        id: session.id, host: session.host, status: session.status, exitCode: session.exitCode,
        cwd: session.cwd, prompt: session.prompt, ready: session.atPrompt,
      },
    };
  }

  function setMode(next) {
    if (mode !== next) {
      mode = next;
      revision++;
    }
    return state();
  }

  function connect(host, actor = "human", purpose = "") {
    if (!isHostAllowed(host)) throw new TerminalRequestError(404, "请选择已添加的服务器");
    if (session && session.status !== "ended") {
      if (session.host !== host || session.status === "closing") {
        throw new TerminalRequestError(409, "当前持久化终端连接着 " + session.host + "，请先断开");
      }
      audit.event(session.id, actor, "接入持久化终端", purpose, session.bytes);
      announce(session, purpose);
      return session;
    }
    const { opts, env } = sshConnection(host);
    const id = randomUUID();
    const args = [...opts, "-tt", host];
    if (process.env.MARKOV_SSH_PLAIN_TERMINAL !== "1") args.push(sessionCommand(id));
    audit.start(id, host, actor, args, purpose);
    let terminal;
    try {
      terminal = pty.spawn(process.platform === "win32" ? "ssh.exe" : "ssh", args, {
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: os.homedir(),
        env: { ...env, TERM: "xterm-256color" },
        encoding: null,
      });
    } catch (error) {
      audit.finish(id, "failed");
      throw error;
    }
    const entry = {
      id, host, terminal, connection: {opts, env}, clients: new Set(), status: "connected",
      exitCode: null, bytes: 0, buffer: Buffer.alloc(0), auditFailed: false, cwd: null, prompt: 0, atPrompt: false, started: null,
      echo: createEchoedCommandAudit((actor, command) => audit.risk(id, actor, command)),
    };
    session = entry;
    revision++;
    const parse = shellOutput(id, (ms, cwd, code, offset) => {
      entry.cwd = cwd.startsWith("/") ? cwd : null;
      entry.prompt++;
      entry.atPrompt = true;
      entry.typing = false;
      const run = entry.run;
      const completing = run?.status === "running";
      if (completing) {
        run.end = entry.bytes + offset;
        run.code = run.start == null || run.interfered ? null : code ?? null;
        run.status = run.code == null ? "unknown" : run.code === 0 ? "success" : "failed";
      }
      if (entry.started === null) return "";
      const elapsed = Math.max(0, ms - entry.started);
      entry.started = null;
      if (completing) run.elapsed = Math.round(elapsed);
      return "\r\n[耗时 " + (elapsed / 1000).toFixed(2) + " 秒]" + (code === undefined ? "" : " · 退出码 " + code) + "\r\n";
    }, (ms, offset) => {
      entry.started = ms;
      entry.receivedStart = performance.now();
      entry.atPrompt = false;
      const label = "[开始 " + new Date(ms).toLocaleString("zh-CN", {hour12:false}) + "]\r\n";
      if (entry.run?.status === "running") entry.run.start = entry.bytes + offset + Buffer.byteLength(label);
      return label;
    });
    function publish(data) {
      if (!data.length) return;
      if (entry.auditFailed) return;
      try {
        audit.append(id, data);
        entry.echo.observe(data);
      } catch {
        failAudit(entry);
        return;
      }
      entry.bytes += data.length;
      const buffer = Buffer.concat([entry.buffer, data]);
      entry.buffer = buffer.subarray(Math.max(0, buffer.length - 256 * 1024));
      for (const ws of entry.clients) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (ws.bufferedAmount > 1024 * 1024) ws.terminate();
        else ws.send(data, { binary: true });
      }
    }
    terminal.onData(chunk => publish(parse(Buffer.from(chunk))));
    terminal.onExit(({ exitCode, signal }) => {
      publish(parse(Buffer.alloc(0), true));
      if (entry.started !== null) {
        const seconds = ((performance.now() - entry.receivedStart) / 1000).toFixed(2);
        publish(Buffer.from("\r\n[会话结束 · 已观测 " + seconds + " 秒]\r\n"));
      }
      let outcome = "success";
      if (entry.auditFailed || signal || exitCode === 255) outcome = "unknown";
      if (exitCode !== 0 && outcome === "success") outcome = "failed";
      if (!entry.auditFailed && entry.status === "closing") outcome = "cancelled";
      if (entry.run?.status === "running") entry.run.status = "unknown";
      entry.status = "ended";
      entry.exitCode = exitCode;
      entry.signal = signal;
      try {
        audit.finish(id, outcome, exitCode);
      } catch {
        entry.auditFailed = true;
        console.error("持久化终端结束状态未能写入审计 " + id);
      }
      if (session === entry) revision++;
      for (const ws of entry.clients) finishSocket(ws, entry);
    });
    return entry;
  }

  function current(id) {
    if (!session || session.id !== id) throw new TerminalRequestError(404, "找不到这个 SSH 会话");
    return session;
  }

  function failAudit(entry) {
    entry.auditFailed = true;
    if (entry.status === "connected") {
      entry.status = "closing";
      revision++;
      entry.terminal.kill();
    }
    console.error("持久化终端审计写入失败 " + entry.id);
  }

  // Only opted-in views receive annotations. SSH stdin and the transcript stay byte-for-byte separate.
  function announce(entry, purpose, actor) {
    for (const ws of entry.clients) {
      if (ws.readyState === WebSocket.OPEN) sendNote(ws, purpose, actor);
    }
  }

  function write(id, data, actor, message, { command, echo = false, purpose = "" } = {}) {
    const entry = current(id);
    if (entry.status !== "connected") throw new TerminalRequestError(409, "SSH 会话已结束或正在断开");
    try {
      entry.atPrompt = false;
      if (message) audit.event(id, actor, message, purpose, entry.bytes, true);
      if (command) audit.risk(id, actor, command);
    } catch {
      failAudit(entry);
      throw new TerminalRequestError(500, "持久化终端审计写入失败，会话已停止");
    }
    if (message) announce(entry, purpose, actor);
    if (entry.run?.status === "running") entry.run.interfered = true;
    if (echo) entry.echo.expect(actor);
    entry.terminal.write(data);
  }

  function browserInput(entry, data) {
    if (!data.length) return;
    // One marker per input, even when the browser sends one frame per key.
    // Neither the bytes nor a reconstruction of the typed line goes into this event.
    const enter = data.includes(13) || data.includes(10);
    write(entry.id, data, "human", entry.typing ? null : "网页终端输入", { echo: enter });
    entry.typing = !(enter || data.includes(3) || data.includes(4));
  }

  function disconnect(id, actor) {
    const entry = current(id);
    if (entry.status !== "connected") return state();
    try {
      audit.event(id, actor, "cancel requested");
      audit.cancelling(id);
    } catch {
      failAudit(entry);
      return state();
    }
    entry.status = "closing";
    revision++;
    entry.terminal.kill();
    return state();
  }

  server.on("upgrade", (req, socket, head) => {
    if (req.headers.host !== expectedHost || req.headers.origin !== origin) {
      rejectUpgrade(socket, 403);
      return;
    }
    let entry, options;
    try {
      const url = new URL(req.url, origin);
      if (url.pathname !== "/terminal/socket") {
        rejectUpgrade(socket, 404);
        return;
      }
      options = url.searchParams;
      const id = url.searchParams.get("session");
      // Keep the previous local WebSocket address usable for existing clients.
      entry = id ? current(id) : connect(url.searchParams.get("host"));
      if (!id) setMode("persistent");
    } catch (error) {
      rejectUpgrade(socket, error.status || 400);
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => subscribe(ws, entry, options, audit, browserInput));
  });

  return {
    disconnect,
    route(method, url, body) {
      const pathname = url.pathname;
      if (method === "GET" && pathname === "/api/terminal") return state();
      if (method === "GET" && pathname === "/api/terminal/run") {
        const entry = current(url.searchParams.get("session"));
        const run = entry.run;
        if (!run || run.id !== url.searchParams.get("id")) {
          throw new TerminalRequestError(409, "此命令结果已被后续操作替换，请查看会话审计");
        }
        if (run.status === "running" || run.start == null || run.end == null) return { status: run.status };
        const base = entry.bytes - entry.buffer.length;
        const output = entry.buffer.subarray(Math.max(0, run.start - base), Math.max(0, run.end - base));
        return { status: run.status, code: run.code, elapsed: run.elapsed,
          output: output.toString("base64"), truncated: run.start < base };
      }
      if (method === "GET" && pathname === "/api/terminal/output") {
        const entry = current(url.searchParams.get("session"));
        return { output: entry.buffer.toString("base64") };
      }
      if (method !== "POST") return undefined;
      const actor = body?.actor === "agent" ? "agent" : "human";
      if (pathname === "/api/terminal/files" || pathname === "/api/terminal/cd") {
        const entry = current(body.session);
        if (entry.status !== "connected" || !entry.cwd) throw Error("终端目录尚未就绪");
        const path = body.path;
        if (typeof path !== "string" || !path.startsWith("/") || /[\0\r\n]/.test(path)) throw Error("无效路径");
        if (pathname.endsWith("/cd")) {
          if (/[\x00-\x1f\x7f-\x9f]/.test(path)) throw Error("此路径含有终端控制字符");
          if (!entry.atPrompt) throw Error("请等待空闲提示符，或先清除当前输入并按回车");
          const cmd = "cd -- " + shellQuote(path);
          write(entry.id, cmd + "\r", actor, "提交命令 " + cmd, {command:cmd});
          return state();
        }
        const automatic = body.kind === "list" && body.automatic === true;
        audit.event(entry.id, automatic ? "system" : actor,
          (automatic ? "自动刷新目录 " : body.kind === "preview" ? "预览文件 " : "浏览目录 ") + path);
        return readFiles(entry.host, entry.connection, body.kind, path);
      }
      if (pathname === "/api/terminal/connect") {
        connect(body.host, actor, body.purpose);
        return setMode("persistent");
      }
      if (pathname === "/api/terminal/mode") {
        if (body.mode !== "single" && body.mode !== "persistent") {
          throw new TerminalRequestError(400, "未知的终端模式");
        }
        return setMode(body.mode);
      }
      const run = pathname === "/api/terminal/run";
      if (run || pathname === "/api/terminal/send" || pathname === "/api/terminal/exec") {
        const command = pathname !== "/api/terminal/send";
        if (typeof body.line !== "string" || body.line.length > 65536 ||
            /[\x00\r\n]/.test(body.line) || (command && !body.line.trim())) {
          throw new TerminalRequestError(400, "请输入一行终端内容");
        }
        const entry = current(body.session);
        if (run) {
          if (body.host !== entry.host || !entry.atPrompt || entry.run?.status === "running")
            throw new TerminalRequestError(409, "会话已变化、正在执行或有未提交输入，未写入命令");
          if (/[\x00-\x1f\x7f-\x9f]/.test(body.line))
            throw new TerminalRequestError(400, "run 仅支持不含控制字符的单行命令");
        }
        const message = command ? "提交命令 " + body.line : "向持久化终端输入";
        write(body.session, body.line + "\r", actor, message,
          command ? { command: body.line, purpose: body.purpose } : { echo: true });
        if (run) {
          setMode("persistent");
          entry.run = { id: randomUUID(), status: "running" };
          return { id: entry.run.id };
        }
        return state();
      }
      if (pathname === "/api/terminal/interrupt") {
        write(body.session, "\x03", actor, "请求中断终端前台命令");
        return state();
      }
      if (pathname === "/api/terminal/disconnect") {
        return disconnect(body.session, actor);
      }
      return undefined;
    },
  };
}

class TerminalRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function rejectUpgrade(socket, status) {
  socket.end("HTTP/1.1 " + status + " Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}

function finishSocket(ws, entry) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "exit", code: entry.exitCode, signal: entry.signal,
    auditFailed: entry.auditFailed,
  }));
  ws.close(1000);
}

function sendNote(ws, purpose, actor) {
  if (ws.sources && actor) {
    ws.send(JSON.stringify({ type: "input", actor, purpose: ws.purposes ? purpose : "" }));
  } else if (ws.purposes && purpose) {
    ws.send(JSON.stringify({ type: "purpose", purpose }));
  }
}

function subscribe(ws, entry, options, audit, browserInput) {
  ws.on("error", () => ws.terminate());
  ws.purposes = options.get("purposes") === "1";
  ws.sources = options.get("sources") === "1";
  let cursor = 0;
  if (ws.purposes || ws.sources) {
    const start = entry.bytes - entry.buffer.length;
    for (const note of audit.annotations(entry.id, start)) {
      const end = note.output_offset - start;
      if (end > cursor) ws.send(entry.buffer.subarray(cursor, end), { binary: true });
      sendNote(ws, note.purpose, note.is_input ? note.actor : null);
      cursor = end;
    }
  }
  if (cursor < entry.buffer.length) ws.send(entry.buffer.subarray(cursor), { binary: true });
  if (entry.status === "ended") {
    finishSocket(ws, entry);
    return;
  }
  entry.clients.add(ws);
  ws.once("close", () => entry.clients.delete(ws));
  ws.on("message", (data, binary) => {
    if (entry.status !== "connected") return;
    try {
      if (binary) return browserInput(entry, data);
      const message = JSON.parse(data.toString());
      if (message?.type !== "resize" || !validSize(message.cols) || !validSize(message.rows)) {
        ws.close(1008);
        return;
      }
      entry.terminal.resize(message.cols, message.rows);
    } catch {
      ws.close(1008);
    }
  });
}

function validSize(value) {
  return Number.isInteger(value) && value >= 1 && value <= 1000;
}
