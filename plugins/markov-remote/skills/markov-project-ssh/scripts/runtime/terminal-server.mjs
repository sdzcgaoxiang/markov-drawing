import fs from "node:fs";
import os from "node:os";
import { randomUUID } from "node:crypto";
import pty from "node-pty";
import WebSocket, { WebSocketServer } from "ws";
import { createEchoedCommandAudit } from "./risk-audit.mjs";

const assets = new Map([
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

  function connect(host, actor = "human") {
    if (!isHostAllowed(host)) throw new TerminalRequestError(404, "请选择已添加的服务器");
    if (session && session.status !== "ended") {
      if (session.host !== host || session.status === "closing") {
        throw new TerminalRequestError(409, "当前持久化终端连接着 " + session.host + "，请先断开");
      }
      audit.event(session.id, actor, "接入持久化终端");
      return session;
    }
    const { opts, env } = sshConnection(host);
    const id = randomUUID();
    const args = [...opts, "-tt", host];
    audit.start(id, host, actor, args);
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
      id, host, terminal, clients: new Set(), status: "connected",
      exitCode: null, buffer: Buffer.alloc(0), auditFailed: false,
      echo: createEchoedCommandAudit((actor, command) => audit.risk(id, actor, command)),
    };
    session = entry;
    revision++;
    terminal.onData((chunk) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (entry.auditFailed) return;
      try {
        audit.append(id, data);
        entry.echo.observe(data);
      } catch {
        failAudit(entry);
        return;
      }
      const buffer = Buffer.concat([entry.buffer, data]);
      entry.buffer = buffer.subarray(Math.max(0, buffer.length - 256 * 1024));
      for (const ws of entry.clients) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (ws.bufferedAmount > 1024 * 1024) ws.terminate();
        else ws.send(data, { binary: true });
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      let outcome = "success";
      if (entry.auditFailed || signal || exitCode === 255) outcome = "unknown";
      if (exitCode !== 0 && outcome === "success") outcome = "failed";
      if (!entry.auditFailed && entry.status === "closing") outcome = "cancelled";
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

  function write(id, data, actor, message, { command, echo = false } = {}) {
    const entry = current(id);
    if (entry.status !== "connected") throw new TerminalRequestError(409, "SSH 会话已结束或正在断开");
    try {
      audit.event(id, actor, message);
      if (command) audit.risk(id, actor, command);
    } catch {
      failAudit(entry);
      throw new TerminalRequestError(500, "持久化终端审计写入失败，会话已停止");
    }
    if (echo) entry.echo.expect(actor);
    entry.terminal.write(data);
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
    let entry;
    try {
      const url = new URL(req.url, origin);
      if (url.pathname !== "/terminal/socket") {
        rejectUpgrade(socket, 404);
        return;
      }
      const id = url.searchParams.get("session");
      // Keep the previous local WebSocket address usable for existing clients.
      entry = id ? current(id) : connect(url.searchParams.get("host"));
      if (!id) setMode("persistent");
    } catch (error) {
      rejectUpgrade(socket, error.status || 400);
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => subscribe(ws, entry));
  });

  return {
    disconnect,
    route(method, url, body) {
      const pathname = url.pathname;
      if (method === "GET" && pathname === "/api/terminal") return state();
      if (method === "GET" && pathname === "/api/terminal/output") {
        const entry = current(url.searchParams.get("session"));
        return { output: entry.buffer.toString("base64") };
      }
      if (method !== "POST") return undefined;
      const actor = body?.actor === "agent" ? "agent" : "human";
      if (pathname === "/api/terminal/connect") {
        connect(body.host, actor);
        return setMode("persistent");
      }
      if (pathname === "/api/terminal/mode") {
        if (body.mode !== "single" && body.mode !== "persistent") {
          throw new TerminalRequestError(400, "未知的终端模式");
        }
        return setMode(body.mode);
      }
      if (pathname === "/api/terminal/send" || pathname === "/api/terminal/exec") {
        const command = pathname === "/api/terminal/exec";
        if (typeof body.line !== "string" || body.line.length > 65536 ||
            /[\x00\r\n]/.test(body.line) || (command && !body.line.trim())) {
          throw new TerminalRequestError(400, "请输入一行终端内容");
        }
        const message = command ? "提交命令 " + body.line : "向持久化终端输入";
        write(body.session, body.line + "\r", actor, message,
          command ? { command: body.line } : { echo: true });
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

function subscribe(ws, entry) {
  ws.on("error", () => ws.terminate());
  if (entry.buffer.length) ws.send(entry.buffer, { binary: true });
  if (entry.status === "ended") {
    finishSocket(ws, entry);
    return;
  }
  entry.clients.add(ws);
  ws.once("close", () => entry.clients.delete(ws));
  ws.on("message", (data, binary) => {
    if (entry.status !== "connected") return;
    try {
      if (binary) {
        if (data.includes(13) || data.includes(10)) entry.echo.expect("human");
        entry.terminal.write(data);
        return;
      }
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
