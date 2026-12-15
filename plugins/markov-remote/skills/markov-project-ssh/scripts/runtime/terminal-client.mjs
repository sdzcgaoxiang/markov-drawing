const terminalTheme = {
  background: "#101a29", foreground: "#dbe6f3",
  cursor: "#f0f7f4", cursorAccent: "#101a29", selectionBackground: "#335375",
  black: "#203431", red: "#f07178", green: "#8bd49c", yellow: "#eacb79",
  blue: "#82aaff", magenta: "#c792ea", cyan: "#80d4e3", white: "#d2dedb",
  brightBlack: "#7b928d", brightRed: "#ff9298", brightGreen: "#a4e5b2",
  brightYellow: "#ffe0a3", brightBlue: "#aac5ff", brightMagenta: "#e0b7f8",
  brightCyan: "#a7edf5", brightWhite: "#f0f7f4",
};

const shellPrompt = /^(?:\[[\w.-]+@[\w.-]+[^\]\r\n]*\]\s*[#$%]|[\w.-]+@[\w.-]+[^#$%\r\n]*[#$%]|[#$%])(?:[ \t]+|$)/;

function colorSpans(line, columns, promptLength) {
  const spans = [];
  let textIndex = 0;
  for (let x = 0; x < columns; x++) {
    const cell = line.getCell(x);
    if (!cell?.getWidth()) continue;
    const color = textIndex < promptLength ? terminalTheme.green : terminalTheme.brightCyan;
    const width = cell.getWidth();
    const text = cell.getChars();
    textIndex += text.length || 1;
    if (!text || !cell.isFgDefault()) continue;
    const previous = spans.at(-1);
    if (previous?.foregroundColor === color && previous.x + previous.width === x) {
      previous.width += width;
    } else {
      spans.push({ x, width, foregroundColor: color });
    }
  }
  return spans;
}

export function colorShellLines(term) {
  const decorations = new Map();
  function paint() {
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return;
    const first = buffer.viewportY;
    const last = Math.min(first + term.rows, buffer.length);
    let start = first;
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
    for (const [row, entry] of decorations) {
      if (entry.marker.isDisposed || entry.marker.line !== row || row < first || row >= last) {
        decorations.delete(row);
        entry.marker.dispose();
      }
    }
    let command = false;
    for (let row = start; row < last; row++) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const prompt = line.isWrapped ? "" : line.translateToString().match(shellPrompt)?.[0] || "";
      if (!line.isWrapped) command = Boolean(prompt);
      if (row < first) continue;
      const spans = command ? colorSpans(line, Math.min(term.cols, line.length), prompt.length) : [];
      const signature = JSON.stringify(spans);
      const previous = decorations.get(row);
      if (previous?.signature === signature) continue;
      previous?.marker.dispose();
      decorations.delete(row);
      if (!spans.length) continue;
      const marker = term.registerMarker(row - buffer.baseY - buffer.cursorY);
      if (!marker) continue;
      for (const span of spans) term.registerDecoration({ marker, ...span });
      decorations.set(row, { marker, signature });
    }
  }
  term.onWriteParsed(paint);
  term.onScroll(paint);
  term.onResize(paint);
}

function openDisplay(screen, cursorBlink = false) {
  const mount = document.createElement("div");
  mount.className = "terminal-mount";
  screen.replaceChildren(mount);
  const term = new globalThis.Terminal({
    cursorBlink,
    allowProposedApi: true,
    disableStdin: true,
    fontSize: 14,
    lineHeight: 1.25,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    theme: terminalTheme,
  });
  const fit = new globalThis.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(mount);
  colorShellLines(term);
  const resize = () => {
    if (mount.clientWidth && mount.clientHeight) fit.fit();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(mount);
  resize();
  return { term, resize, dispose() { observer.disconnect(); term.dispose(); } };
}

// Gutter decorations follow xterm scrollback and never enter the PTY or copied text.
function markInput(term, actor) {
  const marker = term.registerMarker(0);
  if (!marker) return;
  const decoration = term.registerDecoration({ marker });
  if (!decoration) { marker.dispose(); return; }
  decoration.onRender(node => {
    if (node.dataset.source === actor) return;
    node.classList.add("input-source");
    node.dataset.source = actor;
    node.textContent = actor === "agent" ? "Agent" : "用户";
  });
}

// Wait for xterm to parse the preceding bytes before reading its prompt.
// Hold subsequent bytes only during that flush, so the echo follows the note.
function createWriter(term) {
  let queue = null;
  let disposed = false;
  function write(data) {
    if (disposed) return;
    if (queue) return queue.push(data);
    if (data instanceof Uint8Array) return term.write(data);
    const { actor, purpose } = data;
    queue = [];
    term.write("", () => {
      if (disposed) return;
      const buffer = term.buffer.active;
      const resume = () => {
        if (disposed) return;
        if (actor && term.buffer.active.type === "normal") markInput(term, actor);
        const held = queue;
        queue = null;
        for (const item of held) write(item);
      };
      if (!purpose || buffer.type !== "normal") return resume();
      const line = buffer.getLine(buffer.baseY + buffer.cursorY);
      const before = line?.translateToString(false, 0, buffer.cursorX) || "";
      // Move a plain, idle prompt down with the command. Leave arbitrary output alone.
      const prompt = !line?.isWrapped && before && before.match(shellPrompt)?.[0] === before &&
        !line.translateToString(true, buffer.cursorX) && !/[\x00-\x1f\x7f-\x9f]/.test(before) ? before : "";
      const prefix = prompt ? "\r\x1b[K" : buffer.cursorX ? "\r\n" : "";
      term.write(prefix + "\x1b[1;38;2;94;224;195m◆ 目的 · " + purpose + "\x1b[0m\r\n" + prompt, resume);
    });
  }
  return { write, dispose() { disposed = true; queue = null; } };
}

export function createAuditTerminal(screen) {
  const { term, dispose } = openDisplay(screen);
  const writer = createWriter(term);
  let lastNote = 0;
  return {
    dispose() { writer.dispose(); dispose(); },
    write(bytes, offset, events, showPurposes) {
      let cursor = 0;
      for (const event of events) {
        const purpose = showPurposes ? event.purpose : "";
        if ((!purpose && !event.is_input) || event.id <= lastNote || event.output_offset == null) continue;
        const end = event.output_offset - offset;
        if (end < cursor || end > bytes.length) continue;
        if (end > cursor) writer.write(bytes.subarray(cursor, end));
        writer.write({ purpose, actor: event.is_input ? event.actor : null });
        cursor = end;
        lastNote = event.id;
      }
      if (cursor < bytes.length) writer.write(bytes.subarray(cursor));
    },
  };
}

export function bindTerminalResize(screen, handle, storage) {
  const storageKey = "markov-persistent-terminal-height";
  const minimum = 240;
  const maximum = 1800;
  const currentHeight = () => Math.round(screen.getBoundingClientRect().height);
  let drag;

  handle.setAttribute("aria-valuemin", String(minimum));
  handle.setAttribute("aria-valuemax", String(maximum));

  function setHeight(value, persist = false) {
    const height = Math.round(Math.min(maximum, Math.max(minimum, value)));
    screen.style.height = height + "px";
    handle.setAttribute("aria-valuenow", String(height));
    handle.setAttribute("aria-valuetext", height + " 像素");
    if (persist) {
      try {
        (storage ?? window.localStorage).setItem(storageKey, String(height));
      } catch {
        // The current page can still resize when browser storage is unavailable.
      }
    }
  }

  let saved;
  try {
    saved = Number((storage ?? window.localStorage).getItem(storageKey));
  } catch {
    saved = 0;
  }
  if (saved > 0 && Number.isFinite(saved)) setHeight(saved);
  else handle.setAttribute("aria-valuenow", String(currentHeight()));

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    drag = { pointer: event.pointerId, y: event.clientY, height: currentHeight() };
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId) return;
    setHeight(drag.height + event.clientY - drag.y);
  });
  const finish = (event) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    setHeight(currentHeight(), true);
  };
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
    handle.addEventListener(event, finish);
  }
  handle.addEventListener("keydown", (event) => {
    let height = currentHeight();
    if (event.key === "ArrowUp") height -= 32;
    else if (event.key === "ArrowDown") height += 32;
    else if (event.key === "Home") height = minimum;
    else if (event.key === "End") height = maximum;
    else return;
    event.preventDefault();
    setHeight(height, true);
  });
}

export function createTerminalView(panel) {
  const screen = panel.querySelector("#persistentScreen");
  const status = panel.querySelector("#terminalStatus");
  bindTerminalResize(screen, panel.querySelector("#terminalResizeHandle"));
  const { term, resize } = openDisplay(screen, true);
  const encoder = new TextEncoder();
  let sessionId = null;
  let socket;
  let receivedExit = false;

  function send(frame) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(frame);
  }
  function sendSize() {
    send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
  }
  term.onData((data) => send(encoder.encode(data)));
  term.onBinary((data) => send(Uint8Array.from(data, (char) => char.charCodeAt(0))));
  term.onResize(sendSize);

  let writer;
  let purposes;
  function show(session, showPurposes) {
    resize();
    if (!session) {
      if (sessionId) {
        socket?.close();
        socket = undefined;
        sessionId = null;
        receivedExit = false;
        writer?.dispose();
        term.reset();
      }
      term.options.disableStdin = true;
      status.textContent = "未连接";
      return;
    }
    if (purposes === showPurposes && session.id === sessionId &&
        (receivedExit || socket?.readyState !== WebSocket.CLOSED)) {
      return;
    }

    socket?.close();
    purposes = showPurposes;
    sessionId = session.id;
    receivedExit = false;
    writer?.dispose();
    term.reset();
    writer = createWriter(term);
    term.options.disableStdin = true;
    status.textContent = "正在接入 " + session.host;
    const url = new URL("/terminal/socket", location.href);
    url.protocol = "ws:";
    url.searchParams.set("session", session.id);
    url.searchParams.set("sources", "1");
    if (purposes) url.searchParams.set("purposes", "1");
    const client = new WebSocket(url);
    client.binaryType = "arraybuffer";
    socket = client;

    client.addEventListener("open", () => {
      if (client !== socket) return;
      status.textContent = session.host + " · SSH 会话";
      term.options.disableStdin = session.status !== "connected";
      resize();
      sendSize();
      if (!panel.hidden && session.status === "connected") term.focus();
    });
    client.addEventListener("message", ({ data }) => {
      if (client !== socket) return;
      if (data instanceof ArrayBuffer) {
        writer.write(new Uint8Array(data));
        return;
      }
      const message = JSON.parse(data);
      if (message.type === "purpose" || message.type === "input") writer.write(message);
      if (message.type === "exit") {
        status.textContent = message.auditFailed
          ? "会话审计写入失败 · SSH 已停止"
          : "SSH 会话已结束 · 退出码 " + message.code;
        receivedExit = true;
      }
    });
    client.addEventListener("close", () => {
      if (client !== socket) return;
      if (!receivedExit) status.textContent = "终端连接已断开";
      term.options.disableStdin = true;
    });
  }
  window.addEventListener("pagehide", () => socket?.close());
  return { show };
}
