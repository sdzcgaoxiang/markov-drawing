const terminalTheme = {
  background: "#0a0e17", foreground: "#d7deef",
  cursor: "#f0f7f4", cursorAccent: "#0a0e17", selectionBackground: "#35456d",
  black: "#203431", red: "#f07178", green: "#58d9b0", yellow: "#eacb79",
  blue: "#82aaff", magenta: "#c792ea", cyan: "#80d4e3", white: "#d7deef",
  brightBlack: "#7b928d", brightRed: "#ff9298", brightGreen: "#a4e5b2",
  brightYellow: "#ffe0a3", brightBlue: "#aac5ff", brightMagenta: "#e0b7f8",
  brightCyan: "#97c9ff", brightWhite: "#f0f7f4",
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
    fontSize: window.innerWidth < 650 ? 12 : 14, lineHeight: 1.25,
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
  const control = panel.querySelector("#terminalControl");
  const hint = panel.querySelector("#controlHint");
  const encoder = new TextEncoder();
  bindTerminalResize(screen, panel.querySelector("#terminalResizeHandle"));
  let session, socket, display, writable = false, pending = false, exit;

  function updateControls() {
    const connected = socket?.readyState === WebSocket.OPEN;
    const live = session?.status === "connected" && !exit;
    const busy = session?.controlled && !writable;
    control.hidden = !live;
    control.disabled = !connected || pending || busy;
    const action = writable ? "归还控制权" : busy ? "其他页面控制中" : "接管输入";
    if (control.textContent !== action) control.textContent = action;
    status.classList.toggle("writing", writable);
    const message = exit || (!live ? "正在断开" : !connected ? "正在接入" : writable ? "可输入" : "只读旁观");
    if (status.textContent !== message) status.textContent = message;
    hint.textContent = !live ? "转录保留在操作时间线" : writable
      ? (session.actor === "agent" ? "Agent 无法写入，已启动的命令仍会运行" : "你正在控制这个独立终端")
      : busy ? "其他页面正在输入" : "接管后可输入，切换会话时自动释放";
    if (display) {
      const options = display.term.options;
      if (options.disableStdin !== (!writable || !live)) options.disableStdin = !writable || !live;
      if (options.cursorBlink !== writable) options.cursorBlink = writable;
    }
  }
  function send(data) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(data);
  }
  function sendSize() {
    if (!writable || !display) return;
    send(JSON.stringify({ type: "resize", cols: display.term.cols, rows: display.term.rows }));
  }
  function requestControl() {
    pending = true;
    send(JSON.stringify({ type: writable ? "release" : "claim" }));
    updateControls();
  }
  control.onclick = () => {
    if (!writable && session?.actor === "agent" &&
        !confirm("接管后，Agent 将暂停输入，直到你归还控制权。确认接管？")) return;
    requestControl();
  };

  function detach() {
    socket?.close();
    socket = undefined;
    display?.writer.dispose();
    display?.dispose();
    display = undefined;
    session = undefined;
    writable = pending = false;
    exit = "";
  }

  function show(next, takeControl = false) {
    if (!next) {
      if (session) detach();
      return;
    }
    if (session?.id === next.id && (exit || socket.readyState !== WebSocket.CLOSED)) {
      session = next;
      updateControls();
      return;
    }
    detach();
    session = next;
    // A fresh display also discards queued xterm writes from the previous PTY.
    display = openDisplay(screen);
    const { term } = display;
    const writer = display.writer = createWriter(term);
    const url = new URL("/terminal/socket", location.href);
    url.protocol = "ws:";
    url.searchParams.set("session", session.id);
    url.searchParams.set("sources", "1");
    url.searchParams.set("purposes", "1");
    const client = new WebSocket(url);
    client.binaryType = "arraybuffer";
    socket = client;
    updateControls();
    term.onData(data => {
      if (client === socket && writable) send(encoder.encode(data));
    });
    term.onBinary(data => {
      if (client === socket && writable) send(Uint8Array.from(data, c => c.charCodeAt(0)));
    });
    term.onResize(sendSize);
    client.addEventListener("open", () => {
      if (client !== socket) return;
      updateControls();
      if (takeControl && session.status === "connected") requestControl();
    });
    client.addEventListener("message", ({ data }) => {
      if (client !== socket) return;
      if (data instanceof ArrayBuffer) {
        writer.write(new Uint8Array(data));
        return;
      }
      const message = JSON.parse(data);
      if (message.type === "purpose" || message.type === "input")
        writer.write({...message, purpose:document.getElementById("showPurposes").checked ? message.purpose : ""});
      if (message.type === "notice") document.querySelector("#termFiles [data-status]").textContent = message.message;
      if (message.type === "control") {
        pending = false;
        writable = message.writable;
        updateControls();
        if (writable) {
          sendSize();
          term.focus();
        }
      } else if (message.type === "exit") {
        writable = false;
        exit = message.auditFailed ? "审计写入失败 · 会话已结束" : "已结束 · 退出码 " + message.code;
        updateControls();
      }
    });
    client.addEventListener("close", () => {
      if (client !== socket) return;
      pending = writable = false;
      updateControls();
      if (!exit) status.textContent = "连接中断，正在重连";
    });
  }
  window.addEventListener("pagehide", detach);
  return { show, cd(id, path) {
    if (session?.id !== id || !writable || socket?.readyState !== WebSocket.OPEN)
      throw Error("请先接管当前终端输入");
    send(JSON.stringify({type:"cd", path}));
  } };
}
