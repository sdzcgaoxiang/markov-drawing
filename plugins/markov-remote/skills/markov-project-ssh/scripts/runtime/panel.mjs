import { createFileTree } from "/terminal/file-tree.mjs";
import { loginCommandControl } from "/terminal/login-command.mjs";
import { createAuditTerminal, createTerminalView } from "/terminal/client.mjs";

const el = (id) => document.getElementById(id);
const showLoginCommand = loginCommandControl(el("sshLoginCommand"));
let sharedState, terminalView, auditTerminal, activeSession;
const updateFiles = createFileTree(el("termFiles"), api, path => {
  el("openTransfer").click();
  el("kind").value = "download";
  el("remote").value = path;
  el("downloadName").value = "";
  el("kind").onchange();
}, (id, path) => terminalView.cd(id, path));
el("showPurposes").checked = preference("show-purposes") !== "false";
el("showPurposes").onchange = () => savePreference("show-purposes", String(el("showPurposes").checked));
el("toggleFiles").onclick = () => {
  el("sessionMenu").open = false;
  const files = el("termFiles");
  files.hidden = !files.hidden;
  el("toggleFiles").setAttribute("aria-pressed", String(!files.hidden));
  updateFiles(files.hidden ? null : activeSession);
};
const query = new URL(location.href).searchParams;
let persistent = query.get("mode") !== "single";
const selectedByHost = new Map([[query.get("host"), query.get("session")]]);
const seen = new Map();
const liveSessions = () => (sharedState?.sessions || []).filter(s => s.status !== "ended");
let connecting = false;

function rememberView() {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries({
    host, mode: persistent ? "persistent" : "single", session: activeSession?.id,
  })) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== location.href) history.replaceState(null, "", url);
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function setText(element, value) {
  const text = String(value);
  if (element.textContent !== text) element.textContent = text;
}
function preference(key) {
  try { return localStorage.getItem("markov-" + key); } catch { return null; }
}
function savePreference(key, value) {
  try { localStorage.setItem("markov-" + key, value); } catch { /* Use in-memory state. */ }
}
function applyTheme(light) {
  document.documentElement.dataset.theme = light ? "light" : "dark";
  const button = el("themeToggle");
  button.title = light ? "切换深色主题" : "切换浅色主题";
  button.setAttribute("aria-label", button.title);
  button.replaceChildren(icon(light ? "moon" : "sun"), button.title);
}
applyTheme(preference("theme") === "light");
el("themeToggle").onclick = () => {
  applyTheme(document.documentElement.dataset.theme !== "light");
  savePreference("theme", document.documentElement.dataset.theme);
};

const compact = matchMedia("(max-width: 850px)");
function setNavigation(open) {
  el("sidebar").hidden = !open;
  el("navToggle").setAttribute("aria-expanded", String(open));
  el("navBackdrop").hidden = !(open && compact.matches);
  document.querySelector(".workspace").inert = open && compact.matches;
  if (!compact.matches) savePreference("sidebar", open ? "open" : "closed");
}
function syncNavigation() {
  setNavigation(!compact.matches && preference("sidebar") !== "closed");
}
syncNavigation();
compact.addEventListener("change", syncNavigation);
el("navToggle").onclick = () => {
  setNavigation(el("sidebar").hidden);
  if (compact.matches) el("closeNav").focus();
};
el("navBackdrop").onclick = el("closeNav").onclick = () => {
  setNavigation(false);
  el("navToggle").focus();
};
el("serviceAddress").textContent = location.host;
for (const close of document.querySelectorAll("[data-close]")) {
  close.onclick = () => close.closest("dialog").close();
}
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
}
document.addEventListener("click", event => {
  for (const menu of document.querySelectorAll(".host-menu[open]")) {
    if (!menu.contains(event.target) || event.target.closest("button:not(#sessionId)")) menu.open = false;
  }
});
el("openLogin").onclick = () => el("localLogin").showModal();
el("openRisk").onclick = () => el("riskAuditSettings").showModal();
el("openTransfer").onclick = () => {
  el("transferHost").textContent = host + " · " + el("target").textContent;
  el("transferError").textContent = "";
  const saved = preference("download-dir-" + host);
  el("downloadDirectory").value = saved || "~/Downloads";
  el("rememberDirectory").checked = saved !== "";
  el("downloadConflict").value = "rename";
  el("downloadName").value = "";
  el("kind").onchange();
  el("transferDialog").showModal();
};
el("emptyConnect").onclick = () => {
  if (host) el("terminalConnect").click();
  else { setNavigation(true); toggleHostForm(true); }
};

const hostName = h => names.get(h) || h;
// The CLI may use a full UUID as its alias. Retain it in the tooltip and audit.
const shortLabel = label => label.replace(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12} · /i, "Agent · ");
const sessionName = s => s.nickname || s.steps?.[0]?.task || (!s.shared || !s.steps?.length) && s.task || stepTitle(s.steps?.[0]) || shortLabel(s.label);
const sessionIcon = s => s.shared ? "group" : s.actor === "agent" ? "bot" : "terminal";
const sessionType = s => s.shared ? "共享" : s.actor === "agent" ? "Agent" : "人工";
const statusDot = s => s.status !== "connected" ? "ended" : s.controlled ? "busy" : "live";

function jumpTo(h, id) {
  if (compact.matches) setNavigation(false);
  if (id) {
    const session = liveSessions().find(s => s.id === id && s.host === h);
    if (!session) return fail(Error("会话已结束，请查看操作审计"));
    persistent = true;
    selectedByHost.set(h, id);
  }
  if (host === h) renderWorkspace();
  else selectHost(h).catch(fail);
}

// Preserve focus and scroll position while the live lists refresh.
function reconcile(container, records, key, paint) {
  const old = new Map(Array.from(container.children, child => [child.dataset[key], child]));
  let previous = null;
  for (const record of records) {
    const id = typeof record === "string" ? record : record.id;
    const button = old.get(id) || node("button");
    button.dataset[key] = id;
    old.delete(id);
    paint(button, record);
    const next = previous ? previous.nextElementSibling : container.firstElementChild;
    if (button !== next) container.insertBefore(button, next);
    previous = button;
  }
  for (const child of old.values()) child.remove();
}
function drawSidebar(live) {
  setText(el("hostCount"), hosts.length);
  const otherOnly = !compact.matches && persistent;
  const visible = otherOnly ? live.filter(s => s.host !== host) : live;
  setText(el("sideSessionsTitle"), otherOnly ? "其他主机会话" : "活动会话");
  setText(el("liveCount"), visible.length);
  setText(el("currentHost"), host ? hostName(host) : "工作台");
  el("noSessions").hidden = visible.length > 0;
  setText(el("noSessions"), otherOnly ? "其他主机暂无会话" : "暂无活动会话");
  reconcile(el("hosts"), hosts, "host", (button, h) => {
    if (!button.children.length) {
      button.className = "server";
      button.append(icon("server"), node("span"), node("small"));
      button.onclick = () => jumpTo(h);
    }
    const count = live.filter(s => s.host === h).length;
    button.setAttribute("aria-pressed", String(h === host));
    setText(button.children[1], hostName(h));
    setText(button.lastChild, count);
    button.lastChild.hidden = !count;
    button.title = h + " · " + count + " 个会话";
  });
  reconcile(el("activeSessions"), visible, "live", (button, s) => {
    if (!button.children.length) {
      const badge = node("span", null, "badge " + sessionIcon(s));
      badge.append(icon(sessionIcon(s)));
      const description = node("div");
      description.append(node("strong"), node("span",null,"side-action"), node("small"));
      button.append(badge, description, node("i"));
      button.onclick = () => jumpTo(s.host, s.id);
    }
    const description = button.children[1];
    button.setAttribute("aria-pressed", String(persistent && activeSession?.id === s.id));
    const step = s.steps?.[0];
    const detail = stepTitle(step) || step?.command;
    const state = workState(s, step);
    button.title = [s.host, sessionName(s), step?.agent || s.label, detail, step?.command, s.id].filter(Boolean).join("\n");
    setText(description.children[1], detail || "");
    description.children[1].hidden = !detail || detail === sessionName(s);
    button.dataset.state = state.tone;
    setText(description.firstChild, sessionName(s));
    setText(description.lastChild, [hostName(s.host),s.actor === "agent" && state.label].filter(Boolean).join(" · "));
    button.lastChild.className = "dot " + statusDot(s);
  });
}

let switchIndex = 0;
function highlightItem(index) {
  const buttons = el("switchList").querySelectorAll("button");
  if (!buttons.length) return;
  switchIndex = (index + buttons.length) % buttons.length;
  buttons.forEach((b, i) => b.setAttribute("aria-current", String(i === switchIndex)));
  buttons[switchIndex].scrollIntoView({block: "nearest"});
}
function filterSwitch() {
  const filter = el("switchSearch").value.trim().toLowerCase();
  const list = el("switchList");
  list.replaceChildren();
  function add(h, session) {
    const label = session ? sessionName(session) : hostName(h);
    const details = session ? [sessionType(session), hostName(h), "#" + session.id.slice(0, 8)].join(" · ") : h;
    const search = [label, details, h, session?.id, session?.shared, session?.task, session?.label, ...(session?.steps || []).flatMap(s => [s.agent,s.purpose,s.command])].join(" ");
    if (!search.toLowerCase().includes(filter)) return;
    const button = node("button");
    button.append(icon(session ? sessionIcon(session) : "server"), node("span", label), node("small", details));
    button.onclick = () => {
      el("switcher").close();
      jumpTo(h, session?.id);
    };
    list.append(button);
  }
  for (const s of liveSessions()) add(s.host, s);
  for (const h of hosts) add(h);
  if (!list.childElementCount) list.append(node("p", "没有找到匹配的服务器或会话", "muted"));
  highlightItem(0);
}
el("switchKey").textContent = /Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K";
el("openSwitch").onclick = () => {
  el("switchSearch").value = "";
  el("switcher").showModal();
  filterSwitch();
  el("switchSearch").focus();
};
el("switchSearch").oninput = filterSwitch;
el("switchSearch").onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    highlightItem(switchIndex + (event.key === "ArrowUp" ? -1 : 1));
  }
  if (event.key === "Enter") {
    event.preventDefault();
    el("switchList").querySelector('[aria-current="true"]')?.click();
  }
};

function drawSessions(sessions, switched) {
  reconcile(el("sessionTabs"), sessions, "session", (tab, s) => {
    const selected = s.id === activeSession?.id;
    if (!tab.children.length) {
      tab.className = "session-tab " + sessionIcon(s);
      tab.append(icon(sessionIcon(s)), node("span"), node("small"), node("i"));
      tab.onclick = () => { selectedByHost.set(s.host, s.id); renderWorkspace(); };
    }
    tab.setAttribute("aria-pressed", String(selected));
    const state = s.status === "ended" ? "已结束" : s.status === "closing" ? "正在断开"
      : s.controlled ? "人工控制" : "已连接";
    tab.title = [s.nickname, s.task, s.label, state, s.id].filter(Boolean).join(" · ");
    if (selected || !seen.has(s.id)) seen.set(s.id, s.lastActivity);
    const unread = s.lastActivity > seen.get(s.id);
    setText(tab.children[1], sessionName(s));
    const work = s.actor === "agent" && workState(s, s.steps?.[0]);
    const needsHelp = work && ["waiting","blocked"].includes(work.tone);
    tab.dataset.state = needsHelp ? work.tone : "";
    const tag = s.status !== "connected" ? state : needsHelp ? work.label : s.shared ? "共享" : "";
    setText(tab.children[2], tag);
    tab.children[2].hidden = !tag;
    tab.lastChild.className = "dot " + (unread ? "unread" : statusDot(s));
    tab.lastChild.title = unread ? "有新输出" : state;
  });
  if (switched) el("sessionTabs").querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest",inline:"nearest"});
}

function renderWorkspace(claimId) {
  if (!sharedState) return;
  const live = liveSessions();
  const currentId = selectedByHost.get(host);
  const sessions = sharedState.sessions.filter(s => s.host === host &&
    (s.status !== "ended" || s.id === currentId)).reverse();
  activeSession = sessions.find(s => s.id === currentId) || sessions.at(-1);
  if (activeSession) selectedByHost.set(host, activeSession.id);
  const switched = el("sessionId").dataset.id !== activeSession?.id;
  el("singlePanel").hidden = persistent;
  el("persistentPanel").hidden = !persistent;
  el("persistentMode").setAttribute("aria-pressed", String(persistent));
  el("singleMode").setAttribute("aria-pressed", String(!persistent));
  setText(el("sessionCount"), live.filter(s => s.host === host).length);
  drawSidebar(live);
  tasks?.render(activeSession, sharedState.sessions, rows);
  el("terminalConnect").disabled = !host || connecting;
  el("terminalConnect").hidden = persistent && !activeSession;
  el("singleMode").hidden = !persistent;
  el("emptyConnect").disabled = connecting;
  rememberView();
  updateFiles(persistent && !el("termFiles").hidden ? activeSession : null);
  if (!persistent) {
    terminalView?.show(null);
    return;
  }
  const s = activeSession;
  el("emptyState").hidden = !!s;
  el("liveSession").hidden = !s;
  drawSessions(sessions, switched);
  if (!s) {
    terminalView?.show(null);
    expand(false);
    setText(el("emptyTitle"), host ? "暂无活动终端" : "先添加一台服务器");
    setText(el("emptyHint"), host ? "连接后会打开独立终端。Agent 的会话也会在这里显示。" : "添加 SSH 别名或服务器地址，开始使用工作台。");
    setText(el("emptyConnect").lastChild, host ? "连接服务器" : "添加服务器");
    return;
  }
  el("terminalDisconnect").hidden = s.status !== "connected";
  if (switched) {
    el("sessionMenu").open = false;
    el("sessionId").dataset.id = s.id;
    el("sessionId").textContent = "#" + s.id.slice(0, 8);
  }
  el("sessionId").title = "复制会话编号 " + s.id;
  setText(el("sessionOwner"), shortLabel(s.label));
  el("sessionOwner").title = s.label;
  setText(el("sessionRoute"), s.route || "SSH 配置");
  el("sessionRoute").title = "此会话使用 " + s.route;
  const time = new Date(s.lastActivity).toLocaleTimeString("zh-CN", { hour12: false });
  setText(el("sessionActivity"), "最近活动 " + time + " · " + s.viewers + " 个页面");
  terminalView ??= createTerminalView(el("persistentPanel"));
  terminalView.show(s, s.id === claimId);
}

function applyTerminalState(next, claimId) {
  if (!Array.isArray(next.sessions)) throw Error("管理台仍为单会话旧版，请检查现有操作并重启服务");
  if (sharedState?.epoch === next.epoch && sharedState.revision > next.revision) return;
  sharedState = next;
  for (const id of seen.keys()) {
    if (!next.sessions.some(s => s.id === id)) seen.delete(id);
  }
  renderWorkspace(claimId);
}

function changeMode(value) {
  persistent = value;
  renderWorkspace();
  if (!persistent) el("cmd").focus();
}
async function selectHost(h) {
  if (h === host) return;
  el("error").textContent = "";
  await setHost(h);
}

el("persistentMode").onclick = () => changeMode(true);
el("singleMode").onclick = () => changeMode(false);
el("terminalConnect").onclick = () => connectTerminal();
async function connectTerminal(route) {
  if (!host || connecting) return;
  const target = host;
  connecting = el("terminalConnect").disabled = true;
  try {
    el("error").textContent = "";
    const next = await api("terminal/connect", { host: target, route });
    const id = next.session.id;
    selectedByHost.set(target, id);
    if (host === target) persistent = true;
    applyTerminalState(next, id);
  } catch (error) {
    fail(error);
  } finally {
    connecting = false;
    el("terminalConnect").disabled = !host;
  }
}

let namingId;
el("renameSession").onclick = () => {
  namingId = activeSession.id;
  el("sessionOrigin").textContent = activeSession.host + " · " + activeSession.label;
  el("sessionName").value = activeSession.nickname || activeSession.task || "";
  el("nameDialog").showModal();
  el("sessionName").select();
};
el("cancelName").onclick = () => el("nameDialog").close();
el("nameForm").onsubmit = async event => {
  event.preventDefault();
  const name = el("sessionName").value.trim();
  if (!name) return el("sessionName").focus();
  el("nameDialog").close();
  try {
    applyTerminalState(await api("terminal/rename", { session: namingId, name }));
  } catch (error) {
    fail(error);
  }
};

let closingId;
function confirmDisconnect(session) {
  closingId = session.id;
  el("disconnectName").textContent = [session.host, session.nickname || session.task, session.label, "#" + session.id.slice(0, 8)]
    .filter(Boolean).join(" · ");
  el("disconnectDialog").showModal();
}
el("terminalDisconnect").onclick = () => confirmDisconnect(activeSession);
el("cancelDisconnect").onclick = () => el("disconnectDialog").close();
el("confirmDisconnect").onclick = async () => {
  const session = closingId;
  el("disconnectDialog").close();
  try {
    applyTerminalState(await api("terminal/disconnect", { session }));
  } catch (error) {
    fail(error);
  }
};

function expand(on) {
  el("liveFrame").classList.toggle("expanded", on);
  const button = el("expandTerminal");
  button.setAttribute("aria-pressed", String(on));
  button.replaceChildren(icon(on ? "shrink" : "expand"));
  button.title = on ? "退出放大" : "放大终端";
  button.setAttribute("aria-label", button.title);
}
el("expandTerminal").onclick = () => expand(!el("liveFrame").classList.contains("expanded"));
document.addEventListener("keydown", event => {
  if (document.querySelector("dialog[open]") || event.isComposing) return;
  if (event.key === "Escape") {
    if (compact.matches && !el("sidebar").hidden) el("closeNav").click();
    for (const menu of document.querySelectorAll(".host-menu[open]")) menu.open = false;
    expand(false);
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" &&
      !el("liveFrame").classList.contains("expanded") &&
      !(event.ctrlKey && event.target.closest(".xterm"))) {
    event.preventDefault();
    if (compact.matches) setNavigation(false);
    el("openSwitch").click();
  }
});
el("sessionId").onclick = async () => {
  const id = activeSession.id;
  try {
    await navigator.clipboard.writeText(id);
    if (activeSession?.id !== id) return;
    el("sessionId").textContent = "已复制";
    setTimeout(() => {
      if (activeSession?.id === id) el("sessionId").textContent = "#" + id.slice(0, 8);
    }, 1300);
  } catch {
    if (activeSession?.id === id) window.prompt("请手动复制会话编号", id);
  }
};

const labels = {
  running: "执行中",
  success: "成功",
  failed: "失败",
  pending: "待审批",
  unknown: "远端结果未知",
  cancelled: "已取消",
  cancelling: "正在取消",
  queued: "已入队",
  submitted: "已提交",
  approved: "已批准",
  "cancel requested": "请求取消",
};
const actors = { human: "人工", agent: "Agent", system: "系统" };
const names = new Map();
let hosts = [],
  host = null,
  rows = [],
  selected = null,
  offset = 0,
  decoder = new TextDecoder(),
  revision = 0;
async function api(route, body) {
  const r = await fetch(
    "/api/" + route,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await r.json();
  if (route === "downloads" && r.status === 409 && data.confirmation) {
    if (body.confirmation) throw Error("目标文件已变化，请重新确认");
    if (!confirm("文件已存在，确认覆盖？\n" + data.local)) return null;
    return api(route, {...body, confirmation:data.confirmation});
  }
  if (route === "downloads" && r.status === 404) throw Error("请重启管理台以启用自定义下载");
  if (!r.ok) throw Error(data);
  return data;
}
function fail(e) {
  el("error").textContent = e.message;
}
const stamp = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false });
function summary(op) {
  if (op.kind === "terminal") return "持久化终端";
  if (op.kind === "exec") return op.cmd;
  if (op.kind === "upload") return "上传 " + op.local + " → " + op.remote;
  return "下载 " + op.remote;
}
function choose(id) {
  if (id === selected) return;
  selected = id;
  revision++;
  offset = 0;
  decoder = new TextDecoder();
  el("output").textContent = "";
  el("output").hidden = true;
  el("auditTerminal").hidden = true;
  auditTerminal?.dispose();
  auditTerminal = undefined;
  el("auditDownload").hidden = true;
  el("revealDownload").hidden = el("copyDownload").hidden = el("fileNotice").hidden = true;
  el("fileNotice").textContent = "";
  el("history").textContent = "";
  el("meta").textContent = id
    ? "读取中…"
    : "选择一条操作查看输出和审计记录。";
  el("approve").hidden = el("cancel").hidden = true;
}
function activityTitle(o) {
  return o.kind === "terminal" ? shortLabel(o.task || "持久化终端") : summary(o);
}
function operationStatus(op) {
  if (op.kind === "terminal") {
    if (op.status === "running") return "已连接";
    if (op.status === "cancelled") return "已断开";
  }
  return labels[op.status] || op.status;
}
function showAudit(id = "") {
  expand(false);
  el("search").value = id;
  el("actor").value = el("day").value = "";
  el("riskOnly").checked = false;
  choose(id || null);
  if (!el("audit").open) el("audit").showModal();
  draw();
  el("log").scrollTop = 0;
}
el("sessionAudit").onclick = () => showAudit(activeSession.id);
el("allActivity").onclick = el("openAudit").onclick = el("clearSearch").onclick = () => showAudit();
el("audit").onclose = () => choose(null);

const operationIcons = {terminal:"shell",exec:"bolt",upload:"transfer",download:"transfer"};
const kinds = {terminal:"持久化终端",exec:"单次命令",upload:"上传文件",download:"下载文件"};
function drawRecent(operations) {
  const pending = operations.filter(o => o.status === "pending").length;
  el("pendingCount").hidden = !pending;
  setText(el("pendingCount"), pending);
  el("noActivity").hidden = operations.length > 0;
  const sessions = new Map(sharedState?.sessions.map(s => [s.id,s]));
  const latest = op => sessions.get(op.id)?.steps?.[0]?.time || op.start;
  const recent = [...operations].sort((a,b) => latest(b)-latest(a)).slice(0,4);
  reconcile(el("recentList"), recent, "op", (button, op) => {
    if (!button.children.length) {
      const symbol = node("span", null, "badge " + op.kind);
      symbol.append(icon(operationIcons[op.kind] || "terminal"));
      button.append(symbol, node("span", null, "operation-name"), node("span", kinds[op.kind], "operation-type"),
        node("span", actors[op.actor], "actor"), node("span"), node("time"), icon("arrow"));
      button.onclick = () => showAudit(op.id);
    }
    const [,name,,,state,time] = button.children;
    const session = sessions.get(op.id);
    const last = session?.steps?.[0];
    const title = session ? sessionName(session) : preview(op.task || activityTitle(op));
    const sub = last ? stepTitle(last) || last.command : op.purpose || (op.task && op.kind !== "terminal" ? preview(summary(op)) : "");
    if (!name.children.length) name.append(node("strong"), node("small"));
    setText(name.firstChild, title);
    setText(name.lastChild, sub || "");
    name.lastChild.hidden = !sub || sub === title;
    name.title = [op.task, sub, last?.command || preview(summary(op))].filter(Boolean).join("\n");
    const actor = button.children[3];
    setText(actor, last?.agent || op.agentName || actors[op.actor]);
    actor.title = actor.textContent;
    const detail = last && op.status === "running" && workState(session,last);
    state.className = detail ? "work-state " + detail.tone : "result " + op.status;
    setText(state, detail ? detail.label : operationStatus(op));
    const date = new Date(latest(op));
    const today = date.toDateString() === new Date().toDateString();
    const short = date.toLocaleTimeString("zh-CN", {hour12:false});
    setText(time, today ? short : date.toLocaleDateString("sv-SE") + " " + short.slice(0,5));
    time.title = stamp(latest(op));
  });
}
function draw() {
  drawSidebar(liveSessions());
  const operations = rows.filter(o => o.host === host);
  drawRecent(operations);
  const hostOps = operations.filter(o => o.kind !== "terminal");
  const active = hostOps.filter(o => o.status === "running" || o.status === "cancelling").length;
  setText(el("activity"), active ? "正在执行 " + active + " 项操作" : hostOps.length
    ? "最近操作" + labels[hostOps[0].status] : "尚无执行记录");
  if (!el("audit").open) return;
  const filter = el("search").value.toLowerCase();
  const list = operations.filter(o =>
    (!el("actor").value || [o.actor, o.matching_actor].includes(el("actor").value)) &&
    (!el("riskOnly").checked || o.high_risk) &&
    (!el("day").value || new Date(o.start).toLocaleDateString("sv-SE") === el("day").value) &&
    [o.id, o.task, o.agentName, o.purpose, o.matching_purpose, o.matching_command, summary(o)].join(" ").toLowerCase().includes(filter));
  if (!list.some(o => o.id === selected)) choose(list[0]?.id || null);
  reconcile(el("log"), list, "entry", (button, o) => {
    if (!button.children.length) {
      button.append(node("span"), node("small"), node("strong"), node("small","高危","risk-badge"));
      button.onclick = () => { choose(o.id); draw(); };
    }
    button.setAttribute("aria-current", String(o.id === selected));
    setText(button.children[0], o.matching_command || activityTitle(o));
    setText(button.children[1], stamp(o.start) + " · " + (o.agentName || actors[o.actor]));
    button.children[2].className = "result " + o.status;
    setText(button.children[2], operationStatus(o));
    button.lastChild.hidden = !o.high_risk;
  });
}

const profiles = new Map();
let currentTarget = null;
let activeConfigTab = "bootstrap";
const configTabs = [
  ["bootstrap", "tabBootstrap", "bootstrapPanel", "bootstrapUser"],
  ["key", "tabKey", "keyLoginPanel", "keyUser"],
  ["password", "tabPassword", "loginPanel", "loginUser"],
];
function selectConfigTab(tab, focusInput = false) {
  activeConfigTab = tab;
  el("configError").textContent = "";
  for (const [name, buttonId, panelId, focusId] of configTabs) {
    const active = name === tab;
    el(buttonId).classList.toggle("selected", active);
    el(buttonId).setAttribute("aria-pressed", String(active));
    el(panelId).hidden = !active;
    if (active && focusInput) el(focusId).focus();
  }
}
for (const [name, buttonId] of configTabs) {
  el(buttonId).onclick = () => selectConfigTab(name, true);
}
function fillAuthForms(target) {
  const profile = profiles.get(host);
  const config = target?.keyConfig;
  el("keyUser").value = config?.username || "";
  el("keyUser").placeholder = target?.user || "";
  el("keyPort").value = config?.port || "";
  el("keyPort").placeholder = target?.port || "";
  el("keyIdentity").value = config?.identityFile || "";
  el("keyIdentity").placeholder = target?.identityHint || "~/.ssh/id_ed25519";
  el("keyStatus").textContent = "";

  el("loginStatus").textContent = profile?.ready
    ? "已存入本机钥匙串 · 更换凭据"
    : "首次保存后会存入本机登录钥匙串";
  el("loginUser").value = profile?.username || "";
  el("loginUser").placeholder = target?.user || "root";
  el("loginPort").value = profile?.port || "";
  el("loginPort").placeholder = target?.port || "22";
  el("loginPassword").value = "";

  el("bootstrapUser").value = config?.username || profile?.username || "";
  el("bootstrapUser").placeholder = target?.user || "root";
  el("bootstrapPort").value = config?.port || profile?.port || "";
  el("bootstrapPort").placeholder = target?.port || "22";
  el("bootstrapIdentity").value = config?.identityFile || "";
  el("bootstrapPassword").value = "";
  el("bootstrapStatus").textContent = "";
}
function preferredConfigTab(target) {
  if (profiles.has(host)) return "password";
  const cfg = target?.keyConfig;
  if (cfg && (cfg.username || cfg.port || cfg.identityFile || target?.identityHint)) {
    return "key";
  }
  return "bootstrap";
}
async function setHost(h) {
  currentTarget = null;
  if (host !== h) {
    el("search").value = "";
    el("transcript").replaceChildren();
    entries.clear();
    el("purpose").value = "";
    el("transferForm").reset();
    el("kind").onchange();
    el("cmd").value = "";
  }
  historyIndex = -1;
  draft = "";
  host = h;
  renderWorkspace();
  fillAuthForms(null);
  showLoginCommand(null);
  el("auth").hidden = true;
  el("routeBadge").hidden = true;
  el("openLogin").disabled = true;
  el("openTransfer").disabled = !h;
  el("editConfig").disabled = !h;
  el("terminalConnect").disabled = !h;
  if (!el("singlePanel").hidden && !el("connectionConfig").open) el("cmd").focus();
  choose(null);
  el("hostTitle").textContent = h ? names.get(h) || h : "请添加服务器";
  for (const id of ["renameHost", "removeHost", "send", "cmd"])
    el(id).disabled = !h;
  el("transferForm").querySelector('button[type="submit"]').disabled = !h;
  if (!h) {
    setNavigation(true);
    toggleHostForm(true);
    el("target").textContent = "尚未选择服务器";
    draw();
    el("newHost").focus();
    return;
  }
  el("target").textContent = "读取 SSH 配置…";
  draw();
  try {
    const cfg = await api("target?host=" + encodeURIComponent(h));
    if (host === h) {
      currentTarget = cfg;
      el("routeBadge").hidden = !cfg.route;
      el("routeBadge").textContent = cfg.route?.label || "";
      if (cfg.authMode === "password" && cfg.passwordConfig) {
        profiles.set(h, { host: h, ...cfg.passwordConfig });
      } else {
        profiles.delete(h);
      }
      showLoginCommand(cfg.command);
      fillAuthForms(cfg);
      const profile = profiles.get(h);
      el("target").textContent = (profile?.username || cfg.user) + "@" + cfg.hostname + ":" + cfg.port;
      el("auth").hidden = false;
      el("authText").textContent = profile ? "密码登录" : "公钥登录";
      el("openLogin").disabled = !cfg.command;
    }
  } catch (e) {
    fail(e);
  }
}
async function poll() {
  try {
    const [catalog, operations, terminal] = await Promise.all([api("hosts"), api(el("audit").open ? "ops?" + new URLSearchParams({search:el("search").value, actor:el("actor").value}) : "ops"), api("terminal")]);
    rows = operations;
    applyCatalog(catalog);
    if (!hosts.includes(host) && (host || hosts.length))
      await setHost(hosts[0] || null);
    applyTerminalState(terminal);
    draw();
    if (!el("refreshState").classList.contains("online")) el("refreshState").textContent = "管理台在线";
    el("refreshState").classList.add("online");
    if (!persistent) await updateTranscript();
    if (selected && el("audit").open) {
      const rev = revision,
        d = await api("ops/" + selected + "?offset=" + offset);
      if (rev === revision) {
        const o = d.op;
        el("meta").textContent = [
          summary(o),
          o.host + " · " + (o.agentName || actors[o.actor]) + " · " + operationStatus(o),
          o.task,
          o.purpose,
          stamp(o.start) +
            " · " +
            (((o.end || Date.now()) - o.start) / 1000).toFixed(1) +
            " s" +
            (o.code === null ? "" : " · 退出码 " + o.code),
          o.id,
          o.kind === "download" && o.local ? "本机路径  " + o.local : "",
          o.downloadPolicy?.startsWith("replace:") ? "已确认覆盖同名文件" : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (o.kind === "download" && o.status === "success" && o.local) {
          el("copyDownload").dataset.path = o.local;
          el("revealDownload").hidden = el("copyDownload").hidden = el("fileNotice").hidden = false;
        }
        const bytes = Uint8Array.from(atob(d.output), (c) =>
          c.charCodeAt(0),
        );
        if (o.kind === "terminal") {
          el("auditTerminal").hidden = false;
          el("auditDownload").href = "/api/ops/" + o.id + "/transcript";
          el("auditDownload").hidden = false;
          auditTerminal ??= createAuditTerminal(el("auditTerminal"));
          auditTerminal.write(bytes, offset, d.events, el("showPurposes").checked);
        } else {
          el("output").hidden = false;
          if (bytes.length)
            el("output").append(decoder.decode(bytes, { stream: true }));
        }
        offset = d.next;
        el("cancel").textContent = o.kind === "terminal" ? "断开会话" : "取消操作";
        el("approve").hidden = o.status !== "pending";
        el("cancel").hidden = !["running", "pending"].includes(o.status);
        el("history").textContent = d.events
          .map(
            (e) =>
              stamp(e.time) +
              "  " +
              actors[e.actor] +
              " · " +
              (e.purpose ? e.purpose + " · " : "") + (labels[e.message] || e.message),
          )
          .join("\n");
        if (d.more) {
          setTimeout(poll, 0);
          return;
        }
      }
    }
  } catch (e) {
    el("refreshState").classList.remove("online");
    el("refreshState").textContent = "管理台连接中断";
    fail(e);
  }
  setTimeout(poll, 500);
}
function applyCatalog(list) {
  hosts = list.map((row) => row.host);
  names.clear();
  for (const row of list) names.set(row.host, row.label);
  if (host && hosts.includes(host))
    el("hostTitle").textContent = names.get(host) || host;
}
function toggleHostForm(show) {
  el("hostForm").hidden = !show;
  el("addHost").setAttribute("aria-expanded", String(show));
  el("addHost").replaceChildren(icon(show ? "close" : "plus"));
  if (show) el("newHost").focus();
}
el("addHost").onclick = () => toggleHostForm(el("hostForm").hidden);
el("hostForm").onsubmit = async (e) => {
  e.preventDefault();
  const h = el("newHost").value.trim();
  try {
    applyCatalog(await api("hosts", { action: "add", host: h }));
    el("newHost").value = "";
    toggleHostForm(false);
    if (compact.matches) setNavigation(false);
    await selectHost(h);
  } catch (error) {
    fail(error);
  }
};
let editTarget, editAction;
function editHost(action) {
  el("hostTools").open = false;
  editTarget = host;
  editAction = action;
  const rename = action === "rename";
  el("dialogTitle").textContent = rename
    ? "修改服务器名称"
    : "从列表删除服务器？";
  el("dialogHost").textContent = rename
    ? host
    : host + " · 历史操作和钥匙串凭据将保留。";
  el("labelField").hidden = !rename;
  el("hostLabel").required = rename;
  el("hostLabel").value = names.get(host) || host;
  el("applyChange").textContent = rename ? "保存名称" : "确认删除";
  el("applyChange").classList.toggle("destructive", !rename);
  el("hostDialog").showModal();
  if (rename) el("hostLabel").select();
}
el("renameHost").onclick = () => editHost("rename");
el("removeHost").onclick = () => editHost("remove");
el("dismiss").onclick = () => el("hostDialog").close();
el("editHostForm").onsubmit = async (e) => {
  e.preventDefault();
  const button = el("applyChange");
  button.disabled = true;
  try {
    applyCatalog(
      await api("hosts", {
        host: editTarget,
        action: editAction,
        label: el("hostLabel").value,
      }),
    );
    el("hostDialog").close();
    if (!hosts.includes(host)) await setHost(hosts[0] || null);
    else draw();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
const entries = new Map();
let historyIndex = -1,
  draft = "";
async function updateTranscript() {
  const pane = el("transcript");
  const operations = rows
    .filter((o) => o.host === host && o.kind !== "terminal")
    .slice(0, 40)
    .reverse();
  const ids = new Set(operations.map((o) => o.id));
  for (const [id, item] of entries)
    if (!ids.has(id)) {
      item.block.remove();
      entries.delete(id);
    }
  const follow =
    pane.scrollHeight - pane.clientHeight - pane.scrollTop < 45;
  await Promise.all(
    operations.map(async (op) => {
      let item = entries.get(op.id);
      if (!item) {
        const block = document.createElement("div"),
          title = document.createElement("code"),
          out = document.createElement("pre"),
          state = document.createElement("small");
        block.className = "entry";
        const source = node("span", op.actor === "human" ? "用户" : actors[op.actor], "input-source");
        source.dataset.source = op.actor;
        title.append(source, "$ " + summary(op));
        if (op.purpose) block.append(node("span", "◆ 目的 · " + op.purpose, "purpose"));
        block.append(title, out, state);
        pane.append(block);
        item = {
          block,
          out,
          state,
          offset: 0,
          decoder: new TextDecoder(),
          done: false,
        };
        entries.set(op.id, item);
      }
      if (item.done) return;
      const d = await api("ops/" + op.id + "?offset=" + item.offset);
      if (entries.get(op.id) !== item) return;
      const finished = d.op.end !== null && !d.more;
      const bytes = Uint8Array.from(atob(d.output), (c) => c.charCodeAt(0));
      item.out.append(item.decoder.decode(bytes, { stream: !finished }));
      item.offset = d.next;
      item.done = finished;
      const started = d.events.find(e => e.message === "running")?.time;
      const timing = started ? " · 开始 " + stamp(started) + " · 耗时 " + (Math.max(0,(d.op.end ?? Date.now()) - started) / 1000).toFixed(2) + " 秒" : "";
      item.state.dataset.status = d.op.status;
      item.state.textContent =
        (d.summary || labels[d.op.status]) + timing +
        (d.op.status === "success" && d.op.code !== null ? " · 退出码 " + d.op.code : "") +
        (d.downloadPath ? " · 本地文件 " + d.downloadPath : "");
    }),
  );
  if (follow) pane.scrollTop = pane.scrollHeight;
}
el("cmd").onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  const hist = rows.filter(
    (o) => o.host === host && o.kind === "exec" && o.actor === "human",
  );
  if (!hist.length) return;
  e.preventDefault();
  if (historyIndex === -1) draft = e.target.value;
  historyIndex = Math.max(
    -1,
    Math.min(
      hist.length - 1,
      historyIndex + (e.key === "ArrowUp" ? 1 : -1),
    ),
  );
  e.target.value = historyIndex < 0 ? draft : hist[historyIndex].cmd;
};
if (!/Mac/.test(navigator.platform)) el("revealDownload").textContent = "打开所在文件夹";
el("copyDownload").onclick = async () => {
  try {
    await navigator.clipboard.writeText(el("copyDownload").dataset.path);
    el("fileNotice").textContent = "已复制路径";
  } catch { el("fileNotice").textContent = "复制失败，请手动复制上方路径"; }
};
el("revealDownload").onclick = async () => {
  try {
    await api("ops/" + selected + "/reveal", {});
    el("fileNotice").textContent = "";
  } catch (error) { el("fileNotice").textContent = error.message; }
};
let lastRemoteName = "";
function suggestDownloadName() {
  const field = el("downloadName");
  const name = el("remote").value.split("/").pop();
  if (!field.value || field.value === lastRemoteName) field.value = name;
  lastRemoteName = name;
}
el("remote").oninput = suggestDownloadName;
el("kind").onchange = () => {
  const download = el("kind").value === "download";
  el("localField").hidden = download;
  el("local").required = !download;
  el("downloadFields").hidden = !download;
  el("downloadDirectory").required = download;
  el("transferError").textContent = "";
  if (download) suggestDownloadName();
};
el("browseDirectory").onclick = async () => {
  const current = host;
  el("transferError").textContent = "";
  el("browseDirectory").disabled = true;
  try {
    const {directory} = await api("download-directory", {});
    if (directory && current === host && el("transferDialog").open)
      el("downloadDirectory").value = directory;
  } catch (error) { el("transferError").textContent = error.message; }
  finally { el("browseDirectory").disabled = false; }
};
async function submit(e) {
  e.preventDefault();
  const form = e.currentTarget,
    isCmd = form.id === "promptForm",
    button = isCmd ? el("send") : form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const cmd = el("cmd").value,
    targetHost = host;
  if (isCmd && !cmd.trim()) return;
  button.disabled = true;
  try {
    const download = !isCmd && el("kind").value === "download";
    const directory = el("downloadDirectory").value;
    const remember = el("rememberDirectory").checked;
    if (download && el("browseDirectory").disabled) throw Error("请先完成目录选择");
    const o = await api(download ? "downloads" : "ops", {
      host: targetHost,
      kind: isCmd ? "exec" : el("kind").value,
      cmd: isCmd ? cmd : "",
      local: isCmd || download ? "" : el("local").value,
      ...(download && {directory, name:el("downloadName").value || undefined,
        conflict:el("downloadConflict").value}),
      remote: isCmd ? "" : el("remote").value,
      purpose: el(isCmd ? "purpose" : "transferPurpose").value,
      task: el(isCmd ? "task" : "transferTask").value,
      review: el(isCmd ? "review" : "transferReview").checked,
    });
    if (!o || host !== targetHost) return;
    el(isCmd ? "purpose" : "transferPurpose").value = "";
    if (download) savePreference("download-dir-" + targetHost, remember ? directory : "");
    if (!rows.some((row) => row.id === o.id)) rows.unshift(o);
    choose(o.id);
    draw();
    el("error").textContent = "";
    if (isCmd) {
      if (el("cmd").value === cmd) el("cmd").value = "";
      el("cmd").focus();
      historyIndex = -1;
      draft = "";
    }
    el("transcript").scrollTop = el("transcript").scrollHeight;
    if (!isCmd) el("transferDialog").close();
    if (!isCmd || o.status === "pending") showAudit(o.id);
  } catch (error) {
    if (!isCmd) el("transferError").textContent = error.message;
    else fail(error);
  } finally {
    button.disabled = false;
  }
}
el("promptForm").onsubmit = el("transferForm").onsubmit = submit;
for (const action of ["approve", "cancel"]) {
  el(action).onclick = () => {
    const operation = rows.find(row => row.id === selected);
    if (!operation) return;
    if (action === "cancel" && operation.kind === "terminal") return confirmDisconnect(operation);
    api("ops/" + selected + "/" + action, {}).catch(fail);
  };
}
for (const key of ["search", "day", "actor", "riskOnly"]) el(key).oninput = draw;
el("editConfig").onclick = () => {
  if (!host) return;
  fillAuthForms(currentTarget);
  el("connectionConfig").showModal();
  selectConfigTab(preferredConfigTab(currentTarget), true);
};
el("connectionConfig").onclose = () => {
  el("bootstrapPassword").value = el("loginPassword").value = "";
};

el("bootstrapForm").onsubmit = async (event) => {
  event.preventDefault();
  const chosen = host;
  el("configError").textContent = "";
  el("bootstrapStatus").textContent = "正在通过密码写入公钥并验证免密登录…";
  const button = el("bootstrapForm").querySelector("button");
  button.disabled = true;
  const password = el("bootstrapPassword").value;
  el("bootstrapPassword").value = "";
  try {
    const result = await api("bootstrap-key", {
      host: chosen,
      username: el("bootstrapUser").value.trim(),
      port: el("bootstrapPort").value.trim(),
      password,
      identityFile: el("bootstrapIdentity").value.trim(),
    });
    profiles.delete(chosen);
    if (host === chosen) {
      el("error").textContent = "";
      await setHost(chosen);
      selectConfigTab("key");
      el("keyStatus").textContent =
        "已完成公钥自动配置（" +
        (result.generated ? "已自动生成专用密钥" : "已复用指定密钥") +
        "），后续全部走公钥免密登录";
    }
  } catch (error) {
    if (host === chosen) {
      el("bootstrapStatus").textContent = "";
      el("configError").textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
};

el("keyLoginForm").onsubmit = async (event) => {
  event.preventDefault();
  const chosen = host;
  el("configError").textContent = "";
  const button = el("keyLoginForm").querySelector("button");
  button.disabled = true;
  try {
    await api("key-config", {
      host: chosen,
      username: el("keyUser").value.trim(),
      port: el("keyPort").value.trim(),
      identityFile: el("keyIdentity").value.trim(),
    });
    profiles.delete(chosen);
    if (host === chosen) {
      el("error").textContent = "";
      await setHost(chosen);
      el("keyStatus").textContent = "已保存，当前使用公钥登录";
    }
  } catch (error) {
    if (host === chosen) el("configError").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
el("loginForm").onsubmit = async (e) => {
  e.preventDefault();
  const chosen = host,
    username = el("loginUser").value.trim(),
    port = el("loginPort").value.trim(),
    password = el("loginPassword").value;
  el("configError").textContent = "";
  el("loginPassword").value = "";
  try {
    await api("login", {
      host: chosen,
      username,
      port,
      password,
    });
    profiles.set(chosen, { host: chosen, username, port, ready: true });
    if (host === chosen) {
      el("error").textContent = "";
      await setHost(chosen);
      el("connectionConfig").close();
    }
  } catch (error) {
    if (host === chosen) el("configError").textContent = error.message;
  }
};
let riskDefaults = [];
function showRiskAudit(settings) {
  riskDefaults = settings.defaults;
  el("riskAuditEnabled").checked = settings.enabled;
  el("riskAuditRules").value = settings.rules.join("\n");
  el("riskAuditStatus").textContent = settings.enabled ? "已开启" : "已关闭";
  el("riskAuditStatus").classList.toggle("enabled", settings.enabled);
  el("riskSave").disabled = false;
  el("riskReset").disabled = false;
}
el("riskReset").onclick = () => {
  el("riskAuditRules").value = riskDefaults.join("\n");
  el("riskResult").textContent = "保存后应用默认规则";
};
el("riskAuditForm").onsubmit = async (event) => {
  event.preventDefault();
  el("riskSave").disabled = true;
  try {
    const settings = await api("risk-audit", {
      enabled: el("riskAuditEnabled").checked,
      rules: el("riskAuditRules").value.split(/\r?\n/).filter((line) => line.trim()),
    });
    showRiskAudit(settings);
    el("riskResult").textContent = "已保存";
  } catch (error) {
    el("riskResult").textContent = error.message;
  } finally {
    el("riskSave").disabled = false;
  }
};
// During an upgrade an older daemon may still serve the latest files from disk.
let tasks, preview = value => value, stepTitle = () => "", workState = () => ({label:"已连接"});
async function init() {
  api("risk-audit").then(showRiskAudit).catch((error) => {
    el("riskResult").textContent = error.message;
  });
  for (const row of await api("password-hosts")) {
    profiles.set(row.host, row);
  }
  let legacy = [];
  try { legacy = JSON.parse(localStorage.getItem("servers") || "[]"); } catch {}
  for (const h of legacy)
    if (typeof h === "string" && /^[\w][\w.@-]*$/.test(h))
      await api("hosts", { action: "import", host: h });
  try { localStorage.removeItem("servers"); } catch {}
  applyCatalog(await api("hosts"));
  const requested = query.get("host");
  const initial = await api("terminal");
  if (initial.agentTasks) {
    const { agentPanel, ...helpers } = await import("/agent-panel.mjs");
    ({ stepTitle, workState } = helpers);
    ({ preview } = await import("/agent-activity.mjs"));
    const { setupRoutes } = await import("/route-panel.mjs");
    tasks = agentPanel({ el, node, icon, setText, reconcile, jumpTo, hostName, operationStatus, summary,
      async audit(h, id) { await selectHost(h); showAudit(id); } });
    setupRoutes({ api, el, node, names, current: () => host, connectTerminal, refresh: () => setHost(host) });
  } else {
    const notify = () => fail(Error("后台仍运行旧版本，请在现有任务结束后重启管理台并刷新页面，以启用连接策略和任务总览。"));
    el("openBoard").onclick = el("openRoutes").onclick = el("editRoutes").onclick = notify;
    el("boardCount").hidden = true;
  }
  const suggested = initial.sessions?.find(s => s.status === "connected")?.host;
  await setHost(hosts.includes(requested) ? requested : suggested || hosts[0] || null);
  applyTerminalState(initial);
  poll();
}
init().catch(fail);
