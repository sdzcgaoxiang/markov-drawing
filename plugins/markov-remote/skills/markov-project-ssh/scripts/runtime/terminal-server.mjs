import { agentLabel, preview, reports } from "./agent-activity.mjs";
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

  ["/workspace.css", ["workspace.css", "text/css; charset=utf-8"]],
  ["/agent-activity.mjs", ["agent-activity.mjs", "text/javascript; charset=utf-8"]],
  ["/agent-panel.mjs", ["agent-panel.mjs", "text/javascript; charset=utf-8"]],
  ["/route-panel.mjs", ["route-panel.mjs", "text/javascript; charset=utf-8"]],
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

  const sessions = new Map();
  let manualNumber = 0;

  function step(entry, member, detail) {
    const item = { ...detail, agent: member.name, task: member.task, time: Date.now() };
    if (detail.kind === "exec") member.command = detail.command;
    if (detail.kind === "task") delete member.command;
    if (detail.kind === "report" && member.command) item.previousCommand = member.command;
    member.last = item;
    entry.steps.unshift(item);
    entry.steps.length = Math.min(12, entry.steps.length);
    revision++;
  }

  function updateTask(entry, member, value) {
    if (value !== undefined && (typeof value !== "string" || value.length > 160 || /[\x00-\x1f\x7f]/.test(value)))
      throw new TerminalRequestError(400, "任务名称限 160 字符，不能换行");
    const task = preview(value);
    if (!task || member.task === task) return;
    const title = [...new Set([entry.label, task, entry.nickname].filter(Boolean))].join(" / ");
    audit.task(entry.id, title, member.name + " · 任务更新为 " + task);
    member.task = entry.task = task;
    step(entry, member, { kind:"task", purpose:"已更新任务" });
  }

  function describe(entry, owner) {
    const { id, host, status, exitCode, actor, label, task, shared, started, lastActivity } = entry;
    return { id, host, status, exitCode, actor, label, task, shared, started, lastActivity,
      ...(actor === "agent" && (owner === undefined || entry.members.has(owner)) ? {
        agents: Array.from(entry.members.values()), steps: entry.steps,
      } : {}),
      cwd: entry.cwd, prompt: entry.prompt, ready: entry.atPrompt,
      route: entry.route.label, routeId: entry.route.id,
      nickname: entry.nickname, controlled: !!entry.controller, viewers: entry.clients.size,
      myTask: owner ? entry.members.get(owner)?.task : undefined,
      mine: (!!owner || entry.reuse) && entry.members.has(owner) };
  }

  function state(focus, owner) {
    const list = Array.from(sessions.values(), entry => describe(entry, owner)).reverse();
    const candidates = owner === undefined ? list : list.filter(s => s.mine);
    const session = focus ? describe(focus, owner)
      : candidates.find(s => s.status !== "ended") || candidates[0] || null;
    return { epoch, revision, mode, session, sessions: list, agentTasks: true };
  }

  function setMode(next, entry, owner) {
    if (mode !== next) {
      mode = next;
      revision++;
    }
    return state(entry, owner);
  }

  function connect(host, actor = "human", { owner = "", alias = "", shared = "", task = "", purpose = "", route: selection, reuse = false } = {}) {
    if (!isHostAllowed(host)) throw new TerminalRequestError(404, "请选择已添加的服务器");
    if (![owner, alias, shared, task].every(value =>
      typeof value === "string" && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value)))
      throw new TerminalRequestError(400, "会话标识或任务名称无效");
    if (actor === "human") { if (!reuse) owner = ""; shared = ""; }
    if (shared && !owner) throw new TerminalRequestError(400, "共享会话需要设置 MARKOV_SSH_AGENT");
    task = preview(task);
    const name = actor === "human" ? "人工终端 " + (++manualNumber)
      : agentLabel(alias, owner || randomUUID());
    const { opts, env, route } = sshConnection(host, selection);
    if (owner || reuse) {
      for (const existing of sessions.values()) {
        if (existing.actor !== actor || (!owner && !existing.reuse)) continue;
        if (existing.route.key !== route.key || existing.host !== host || existing.status === "ended" || existing.shared !== shared) continue;
        if (!shared && !existing.members.has(owner)) continue;
        if (existing.status === "closing") throw new TerminalRequestError(409, "会话正在断开，请稍后重试");
        audit.event(existing.id, actor, name + " 接入持久化终端", purpose, purpose ? existing.bytes : null);
        if (purpose) announce(existing, purpose);
        const member = existing.members.get(owner) || { name, task: "" };
        updateTask(existing, member, task);
        existing.members.set(owner, member);
        revision++;
        return existing;
      }
    }
    const label = shared ? "共享 · " + shared : name;
    const id = randomUUID();
    const args = [...opts, "-tt", host];
    if (process.env.MARKOV_SSH_PLAIN_TERMINAL !== "1") args.push(sessionCommand(id));
    audit.start(id, host, actor, args, [label, task].filter(Boolean).join(" / "), actor === "agent" ? name : "", purpose);
    let terminal;
    try {
      if (shared) audit.event(id, actor, name + " 创建共享终端" + (task ? " · " + task : ""));
      if (route.id !== "system") audit.event(id, "system", "连接策略 " + route.label);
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
      id, host, terminal, actor, label, shared, task, route, reuse, nickname: "", started: Date.now(), lastActivity: Date.now(),
      steps: [], members: new Map([[owner, {name, task}]]), controller: null, clients: new Set(), status: "connected",
      connection:{opts, env}, bytes:0, cwd:null, prompt:0, atPrompt:false, commandStart:null,
      exitCode: null, buffer: Buffer.alloc(0), auditFailed: false,
      echo: createEchoedCommandAudit((actor, command) => audit.risk(id, actor, command)),
    };
    sessions.set(id, entry);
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
      if (entry.commandStart === null) return "";
      const elapsed = Math.max(0, ms - entry.commandStart);
      entry.commandStart = null;
      if (completing) run.elapsed = Math.round(elapsed);
      return "\r\n[耗时 " + (elapsed / 1000).toFixed(2) + " 秒]" + (code === undefined ? "" : " · 退出码 " + code) + "\r\n";
    }, (ms, offset) => {
      entry.commandStart = ms;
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
      entry.lastActivity = Date.now();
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
      if (entry.commandStart !== null) {
        const seconds = ((performance.now() - entry.receivedStart) / 1000).toFixed(2);
        publish(Buffer.from("\r\n[会话结束 · 已观测 " + seconds + " 秒]\r\n"));
      }
      let outcome = "success";
      if (entry.auditFailed || signal || exitCode === 255) outcome = "unknown";
      if (exitCode !== 0 && outcome === "success") outcome = "failed";
      if (!entry.auditFailed && entry.status === "closing") outcome = "cancelled";
      if (entry.run?.status === "running") entry.run.status = "unknown";
      entry.status = "ended";
      entry.controller = null;
      entry.exitCode = exitCode;
      entry.signal = signal;
      try {
        audit.finish(id, outcome, exitCode);
      } catch {
        entry.auditFailed = true;
        console.error("持久化终端结束状态未能写入审计 " + id);
      }
      revision++;
      // PTY replays are bounded. Complete transcripts stay in the audit store.
      const ended = Array.from(sessions.values()).filter(item => item.status === "ended");
      while (ended.length > 12) sessions.delete(ended.shift().id);
      for (const ws of entry.clients) finishSocket(ws, entry);
    });
    return entry;
  }

  function current(id) {
    const entry = sessions.get(id);
    if (!entry) throw new TerminalRequestError(404, "找不到这个 SSH 会话");
    return entry;
  }

  function checkAgent(entry, owner = "", writing = true) {
    if (entry.actor !== "agent" || !entry.members.has(owner))
      throw new TerminalRequestError(403, "这是其他会话，请使用自己 connect 返回的编号");
    if (writing && entry.controller)
      throw new TerminalRequestError(409, "此终端由人工接管，请等待归还后再操作");
  }

  function setControl(entry, ws, acquire) {
    const change = acquire ? !entry.controller : entry.controller === ws;
    if (change) {
      try {
        audit.event(entry.id, "human", acquire ? "接管终端输入" : "释放终端输入");
      } catch {
        failAudit(entry);
        return;
      }
      entry.controller = acquire ? ws : null;
      revision++;
    }
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "control", writable: entry.controller === ws }));
    }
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

  function write(entry, data, actor, message, { command, echo = false, purpose = "" } = {}) {
    const { id } = entry;
    if (entry.status !== "connected") throw new TerminalRequestError(409, "SSH 会话已结束或正在断开");
    let risky = false;
    try {
      entry.atPrompt = false;
      if (message) audit.event(id, actor, message, purpose, entry.bytes, true);
      if (command) risky = !!audit.risk(id, actor, command);
    } catch {
      failAudit(entry);
      throw new TerminalRequestError(500, "持久化终端审计写入失败，会话已停止");
    }
    if (message) announce(entry, purpose, actor);
    if (entry.run?.status === "running") entry.run.interfered = true;
    if (echo) entry.echo.expect(actor);
    entry.lastActivity = Date.now();
    entry.terminal.write(data);
    return risky;
  }

  function browserInput(entry, data) {
    if (!data.length) return;
    // One marker per input, even when the browser sends one frame per key.
    // Neither the bytes nor a reconstruction of the typed line goes into this event.
    const enter = data.includes(13) || data.includes(10);
    write(entry, data, "human", entry.typing ? null : "网页终端输入", { echo: enter });
    entry.typing = !(enter || data.includes(3) || data.includes(4));
  }

  function disconnect(id, actor, owner) {
    const entry = current(id);
    if (actor === "agent") checkAgent(entry, owner);
    if (entry.status !== "connected") return state(entry, owner);
    try {
      audit.event(id, actor, "cancel requested");
      audit.cancelling(id);
    } catch {
      failAudit(entry);
      return state(entry, owner);
    }
    entry.status = "closing";
    revision++;
    entry.terminal.kill();
    return state(entry, owner);
  }

  server.on("upgrade", (req, socket, head) => {
    if (req.headers.host !== expectedHost || req.headers.origin !== origin) {
      rejectUpgrade(socket, 403);
      return;
    }
    let entry, created, options;
    try {
      const url = new URL(req.url, origin);
      if (url.pathname !== "/terminal/socket") {
        rejectUpgrade(socket, 404);
        return;
      }
      options = url.searchParams;
      const id = options.get("session");
      // Keep the previous local WebSocket address usable for existing clients.
      entry = id ? current(id) : connect(url.searchParams.get("host"));
      created = !id;
      if (created) setMode("persistent");
    } catch (error) {
      rejectUpgrade(socket, error.status || 400);
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      subscribe(ws, entry, setControl, options, audit, browserInput);
      if (created) setControl(entry, ws, true);
    });
  });

  return {
    disconnect,
    hasHost: host => [...sessions.values()].some(s => s.host === host && s.status !== "ended"),
    route(method, url, body) {
      const pathname = url.pathname;
      if (method === "GET" && pathname === "/api/terminal")
        return state(null, url.searchParams.get("owner") ?? undefined);
      if (method === "GET" && pathname === "/api/terminal/run") {
        const entry = current(url.searchParams.get("session"));
        if (entry.actor === "agent") checkAgent(entry, url.searchParams.get("owner") || "", false);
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
        if (entry.actor === "agent") checkAgent(entry, url.searchParams.get("owner") || "", false);
        else if (!entry.members.has(url.searchParams.get("owner") || "")) throw new TerminalRequestError(403, "会话身份不符");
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
          if (actor === "agent") checkAgent(entry, body.owner);
          else if (entry.actor === "agent" || entry.controller)
            throw new TerminalRequestError(409, "请在接管输入后通过终端切换目录");
          const cmd = "cd -- " + shellQuote(path);
          write(entry, cmd + "\r", actor, "提交命令 " + cmd, {command:cmd});
          return state(entry, body.owner);
        }
        const automatic = body.kind === "list" && body.automatic === true;
        audit.event(entry.id, automatic ? "system" : actor,
          (automatic ? "自动刷新目录 " : body.kind === "preview" ? "预览文件 " : "浏览目录 ") + path);
        return readFiles(entry.host, entry.connection, body.kind, path);
      }
      if (pathname === "/api/terminal/connect") {
        return setMode("persistent", connect(body.host, actor, body), body.owner);
      }
      if (pathname === "/api/terminal/rename") {
        if (actor !== "human") throw new TerminalRequestError(403, "请在网页中修改会话名称");
        const entry = current(body.session);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name || name.length > 48 || /[\x00-\x1f\x7f]/.test(name))
          throw new TerminalRequestError(400, "请输入 1 至 48 个字符的会话名称");
        const task = [...new Set([entry.label, entry.task, name].filter(Boolean))].join(" / ");
        audit.rename(entry.id, name, task);
        entry.nickname = name;
        revision++;
        return state(entry);
      }
      if (pathname === "/api/terminal/mode") {
        if (body.mode !== "single" && body.mode !== "persistent") {
          throw new TerminalRequestError(400, "未知的终端模式");
        }
        return setMode(body.mode, null, body.owner);
      }
      if (pathname === "/api/terminal/report") {
        if (actor !== "agent") throw new TerminalRequestError(403, "仅限 Agent 报告任务状态");
        const entry = current(body.session);
        checkAgent(entry, body.owner, false);
        if (entry.status !== "connected") throw new TerminalRequestError(409, "会话已结束或正在断开");
        if (typeof body.status !== "string" || !Object.hasOwn(reports, body.status) || typeof body.note !== "string" ||
            !body.note.trim() || body.note.length > 240 || /[\x00-\x1f\x7f]/.test(body.note))
          throw new TerminalRequestError(400, "请指定 running、waiting、blocked 或 done，并附上 240 字以内的说明");
        const member = entry.members.get(body.owner || "");
        updateTask(entry, member, body.task);
        const purpose = preview(body.note);
        audit.event(entry.id, actor, member.name + " · " + reports[body.status] + " · " + purpose);
        step(entry, member, { kind:"report", status:body.status, purpose });
        return state(entry, body.owner);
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
        if (actor === "agent" || (body.manual && entry.actor === "agent")) checkAgent(entry, body.owner);
        else if (entry.actor === "agent" || entry.controller) throw new TerminalRequestError(403, "请通过网页接管终端");
        const member = entry.members.get(body.owner || "") || entry.members.get("");
        if (body.purpose !== undefined && (typeof body.purpose !== "string" ||
            body.purpose.length > 240 || /[\x00-\x1f\x7f]/.test(body.purpose)))
          throw new TerminalRequestError(400, "本步目的限 240 字符，不能换行");
        if (!member) throw new TerminalRequestError(403, "会话身份不符");
        updateTask(entry, member, body.task);
        const prefix = entry.shared ? member.name + " · " : "";
        const message = prefix + (command ? "提交命令 " + body.line : "向持久化终端输入");
        const purpose = command ? preview(body.purpose) : "发送交互输入";
        if (command && purpose) audit.event(entry.id, actor, member.name + " · 本步目的 " + purpose);
        const risky = write(entry, body.line + "\r", actor, message,
          command ? { command: body.line, purpose } : { echo: true });
        if (actor === "agent") step(entry, member, command
          ? { kind:"exec", purpose, command:preview(body.line), risky }
          : { kind:"send", purpose });
        if (run) {
          setMode("persistent");
          entry.run = { id: randomUUID(), status: "running" };
          return { id: entry.run.id };
        }
        return state(entry, body.owner);
      }
      if (pathname === "/api/terminal/interrupt") {
        const entry = current(body.session);
        if (actor !== "agent") throw new TerminalRequestError(403, "请通过网页接管终端");
        checkAgent(entry, body.owner);
        const member = entry.members.get(body.owner || "");
        write(entry, "\x03", actor, member.name + " · 请求中断终端前台命令");
        step(entry, member, {kind:"interrupt", purpose:"请求中断前台命令"});
        return state(entry, body.owner);
      }
      if (pathname === "/api/terminal/disconnect") {
        return disconnect(body.session, actor, body.owner);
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

function subscribe(ws, entry, setControl, options, audit, browserInput) {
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
  ws.once("close", () => {
    entry.clients.delete(ws);
    if (entry.controller === ws && entry.status === "connected") setControl(entry, ws, false);
  });
  ws.on("message", (data, binary) => {
    if (entry.status !== "connected") return;
    try {
      if (binary) {
        if (entry.controller !== ws) return;
        return browserInput(entry, data);
      }
      const message = JSON.parse(data.toString());
      if (message?.type === "claim" || message?.type === "release") {
        setControl(entry, ws, message.type === "claim");
        return;
      }
      if (entry.controller !== ws) return;
      if (message?.type === "cd") {
        if (!entry.atPrompt || typeof message.path !== "string" || !message.path.startsWith("/") ||
            /[\x00-\x1f\x7f-\x9f]/.test(message.path)) {
          ws.send(JSON.stringify({type:"notice", message:"请等待空闲提示符并检查目录路径"}));
          return;
        }
        return browserInput(entry, Buffer.from("cd -- " + shellQuote(message.path) + "\r"));
      }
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
