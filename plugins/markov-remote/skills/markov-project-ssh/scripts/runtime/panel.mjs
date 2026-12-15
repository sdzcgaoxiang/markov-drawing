import { loginCommandControl } from "/terminal/login-command.mjs";
import { createAuditTerminal, createTerminalView } from "/terminal/client.mjs";

import { createFileTree } from "/terminal/file-tree.mjs";

const el = (id) => document.getElementById(id);
const showLoginCommand = loginCommandControl(el("sshLoginCommand"));
const updateFiles = createFileTree(el("termFiles"), api);
let sharedState;
let terminalView;
let auditTerminal;

const purposeToggle = el("showPurposes");
try {
  purposeToggle.checked = localStorage.getItem("markov-show-purposes") !== "false";
} catch { /* Use the default in private browsing. */ }
purposeToggle.onchange = () => {
  try {
    localStorage.setItem("markov-show-purposes", String(purposeToggle.checked));
  } catch { /* Display preference still applies to this tab. */ }
  if (sharedState) terminalView?.show(sharedState.session, purposeToggle.checked);
  if (auditTerminal) {
    const previous = selected;
    choose(null);
    choose(previous);
  }
};

async function applyTerminalState(next) {
  if (sharedState?.epoch === next.epoch && sharedState.revision > next.revision) return;
  sharedState = next;
  const persistent = next.mode === "persistent";
  el("singlePanel").hidden = persistent;
  el("persistentPanel").hidden = !persistent;
  for (const [id, chosen] of [["persistentMode", persistent], ["singleMode", !persistent]]) {
    el(id).classList.toggle("selected", chosen);
    el(id).setAttribute("aria-pressed", String(chosen));
  }
  const session = next.session;
  const active = session && session.status !== "ended";
  el("terminalConnect").hidden = !!active;
  el("terminalConnect").disabled = !host;
  el("terminalDisconnect").hidden = !active;
  el("terminalDisconnect").disabled = session?.status === "closing";
  if (!persistent) return;
  if (active && host !== session.host && hosts.includes(session.host) &&
      !el("connectionConfig").open) {
    await setHost(session.host);
    if (sharedState !== next) return;
  }
  terminalView ??= createTerminalView(el("persistentPanel"));
  terminalView.show(session, purposeToggle.checked);
  updateFiles(session);
}

async function changeMode(mode) {
  try {
    el("error").textContent = "";
    const active = sharedState?.session?.status === "connected" ||
      sharedState?.session?.status === "closing";
    const route = mode === "persistent" && host && !active ? "connect" : "mode";
    const body = route === "connect" ? { host } : { mode };
    await applyTerminalState(await api("terminal/" + route, body));
  } catch (error) {
    fail(error);
  }
}

async function selectHost(h) {
  if (sharedState?.mode === "persistent" && h !== host) {
    await applyTerminalState(await api("terminal/mode", { mode: "single" }));
  }
  await setHost(h);
}

el("persistentMode").onclick = el("terminalConnect").onclick = () => changeMode("persistent");
el("singleMode").onclick = () => changeMode("single");
el("terminalDisconnect").onclick = async () => {
  const session = sharedState?.session;
  if (!session) return;
  try {
    await applyTerminalState(await api("terminal/disconnect", { session: session.id }));
  } catch (error) {
    fail(error);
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
const actors = { human: "用户", agent: "Agent", system: "系统" };
function sourceTag(actor) {
  const tag = document.createElement("span");
  tag.className = "input-source";
  tag.dataset.source = actor;
  tag.textContent = actors[actor];
  return tag;
}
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
  el("history").textContent = "";
  el("meta").textContent = id
    ? "读取中…"
    : "选择一条操作查看输出和审计记录。";
  el("approve").hidden = el("cancel").hidden = true;
}
function draw() {
  el("hosts").replaceChildren(
    ...hosts.map((h) => {
      const b = document.createElement("button");
      b.className = "server " + (h === host ? "selected" : "");
      b.textContent = names.get(h) || h;
      b.title = h;
      b.onclick = () => selectHost(h).catch(fail);
      return b;
    }),
  );
  const hostOps = rows.filter((o) => o.host === host && o.kind !== "terminal");
  const active = hostOps.filter(
    (o) => o.status === "running" || o.status === "cancelling",
  ).length;
  el("activity").textContent = active
    ? "正在执行 " + active + " 项操作"
    : hostOps.length
      ? "当前空闲 · 最近操作" + labels[hostOps[0].status]
      : "尚无连接记录";
  const list = rows.filter(
    (o) =>
      o.host === host &&
      (!el("actor").value || [o.actor, o.matching_actor].includes(el("actor").value)) &&
      (!el("riskOnly").checked || o.high_risk) &&
      (!el("day").value ||
        new Date(o.start).toLocaleDateString("sv-SE") ===
          el("day").value) &&
      [o.id, o.task, summary(o), o.purpose, o.matching_purpose, o.matching_command]
        .join(" ")
        .toLowerCase()
        .includes(el("search").value.toLowerCase()),
  );
  if (!list.some((o) => o.id === selected)) choose(list[0]?.id || null);
  el("log").replaceChildren(
    ...list.map((o) => {
      const b = document.createElement("button"),
        c = document.createElement("code");
      b.className = "item";
      b.setAttribute("aria-current", o.id === selected);
      b.textContent =
        stamp(o.start) + " · " + actors[o.matching_actor || o.actor] + " · " + labels[o.status];
      if (o.high_risk) {
        const badge = document.createElement("small");
        badge.className = "risk-badge";
        badge.textContent = "高危";
        b.append(badge);
      }
      c.textContent = (o.task ? o.task + " / " : "") + (o.matching_command || summary(o));
      const purpose = o.matching_actor ? o.matching_purpose : o.purpose;
      if (purpose) {
        const note = document.createElement("span");
        note.className = "purpose";
        note.textContent = purpose;
        b.append(note);
      }
      b.append(c);
      b.onclick = () => {
        choose(o.id);
        draw();
      };
      return b;
    }),
  );
  if (!list.length) el("log").textContent = "暂无匹配的操作";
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
    ? "已存入本机凭据存储 · 更换凭据"
    : "首次保存后会存入本机凭据存储";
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
    el("transcript").replaceChildren();
    entries.clear();
    el("purpose").value = "";
    el("cmd").value = "";
  }
  historyIndex = -1;
  draft = "";
  host = h;
  fillAuthForms(null);
  showLoginCommand(null);
  el("editConfig").disabled = !h;
  el("terminalConnect").disabled = !h;
  if (!el("singlePanel").hidden && !el("connectionConfig").open) el("cmd").focus();
  choose(null);
  el("hostTitle").textContent = h ? names.get(h) || h : "请添加服务器";
  for (const id of ["renameHost", "removeHost", "send", "cmd"])
    el(id).disabled = !h;
  el("transferForm").querySelector("button").disabled = !h;
  if (!h) {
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
      if (cfg.authMode === "password" && cfg.passwordConfig) {
        profiles.set(h, { host: h, ...cfg.passwordConfig });
      } else {
        profiles.delete(h);
      }
      showLoginCommand(cfg.command);
      fillAuthForms(cfg);
      const profile = profiles.get(h);
      el("target").textContent =
        (profile ? profile.username || "待填用户名" : cfg.user) +
        "@" +
        cfg.hostname +
        " · 端口 " +
        cfg.port +
        " · " +
        (profile ? "密码登录" : "公钥登录");
    }
  } catch (e) {
    fail(e);
  }
}
async function poll() {
  try {
    const filters = new URLSearchParams({ search: el("search").value, actor: el("actor").value });
    const [catalog, operations, terminal] = await Promise.all([
      api("hosts"), api("ops?" + filters), api("terminal"),
    ]);
    rows = operations;
    applyCatalog(catalog);
    if (!hosts.includes(host) && (host || hosts.length))
      await setHost(hosts[0] || null);
    await applyTerminalState(terminal);
    draw();
    el("refreshState").classList.add("online");
    el("refreshState").textContent = "管理台在线";
    await updateTranscript();
    if (selected && el("audit").open) {
      const rev = revision,
        d = await api("ops/" + selected + "?offset=" + offset);
      if (rev === revision) {
        const o = d.op;
        el("meta").textContent = [
          o.purpose && "目的 · " + o.purpose,
          summary(o),
          o.host + " · " + actors[o.actor] + (o.kind === "terminal" ? "发起会话" : "") + " · " + (d.summary || labels[o.status]),
          o.task,
          stamp(o.start) +
            " · " +
            (((o.end || Date.now()) - o.start) / 1000).toFixed(1) +
            " s" +
            (o.code === null ? "" : " · 退出码 " + o.code),
          o.id,
          o.kind === "download" && o.status === "success"
            ? d.downloadPath
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        const bytes = Uint8Array.from(atob(d.output), (c) =>
          c.charCodeAt(0),
        );
        if (o.kind === "terminal") {
          el("auditTerminal").hidden = false;
          el("auditDownload").href = "/api/ops/" + o.id + "/transcript";
          el("auditDownload").hidden = false;
          auditTerminal ??= createAuditTerminal(el("auditTerminal"));
          auditTerminal.write(bytes, offset, d.events, purposeToggle.checked);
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
          .filter(e => !el("actor").value || e.actor === el("actor").value)
          .map(
            (e) =>
              stamp(e.time) +
              "  " +
              actors[e.actor] +
              " · " +
              (e.purpose ? "目的 · " + e.purpose + "\n    " : "") +
              (labels[e.message] || e.message),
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
el("hostForm").onsubmit = async (e) => {
  e.preventDefault();
  const h = el("newHost").value.trim();
  try {
    applyCatalog(await api("hosts", { action: "add", host: h }));
    el("newHost").value = "";
    await selectHost(h);
  } catch (error) {
    fail(error);
  }
};
let editTarget, editAction;
function editHost(action) {
  editTarget = host;
  editAction = action;
  const rename = action === "rename";
  el("dialogTitle").textContent = rename
    ? "修改服务器名称"
    : "从列表删除服务器？";
  el("dialogHost").textContent = rename
    ? host
    : host + " · 历史操作和本机凭据将保留。";
  el("labelField").hidden = !rename;
  el("hostLabel").required = rename;
  el("hostLabel").value = names.get(host) || host;
  el("applyChange").textContent = rename ? "保存名称" : "确认删除";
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
        title.append(sourceTag(op.actor), "$ " + summary(op));
        if (op.purpose) {
          const note = document.createElement("div");
          note.className = "purpose";
          note.textContent = "◆ 目的 · " + op.purpose;
          block.append(note);
        }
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
el("kind").onchange = () => {
  el("localField").hidden = el("kind").value !== "upload";
};
async function submit(e) {
  e.preventDefault();
  const form = e.currentTarget,
    isCmd = form.id === "promptForm",
    button = form.querySelector("button");
  if (button.disabled) return;
  const purpose = el("purpose").value;
  const cmd = el("cmd").value,
    targetHost = host;
  if (isCmd && !cmd.trim()) return;
  button.disabled = true;
  try {
    const o = await api("ops", {
      host: targetHost,
      kind: isCmd ? "exec" : el("kind").value,
      cmd: isCmd ? cmd : "",
      local: isCmd ? "" : el("local").value,
      remote: isCmd ? "" : el("remote").value,
      task: el("task").value,
      purpose,
      review: el("review").checked,
    });
    if (host !== targetHost) return;
    if (el("purpose").value === purpose) el("purpose").value = "";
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
    if (o.status === "pending") el("audit").open = true;
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
}
el("promptForm").onsubmit = el("transferForm").onsubmit = submit;
for (const action of ["approve", "cancel"])
  el(action).onclick = () =>
    api("ops/" + selected + "/" + action, {}).catch(fail);
for (const key of ["search", "day", "actor", "riskOnly"]) el(key).oninput = draw;
el("editConfig").onclick = () => {
  if (!host) return;
  fillAuthForms(currentTarget);
  el("connectionConfig").showModal();
  selectConfigTab(preferredConfigTab(currentTarget), true);
};
el("closeConfig").onclick = () => el("connectionConfig").close();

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
  el("riskAuditStatus").textContent = "高危指令审计 · " + (settings.enabled ? "已开启" : "已关闭");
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
async function init() {
  api("risk-audit").then(showRiskAudit).catch((error) => {
    el("riskResult").textContent = error.message;
  });
  for (const row of await api("password-hosts")) {
    profiles.set(row.host, row);
  }
  const legacy = JSON.parse(localStorage.getItem("servers") || "[]");
  for (const h of legacy)
    if (typeof h === "string" && /^[\w][\w.@-]*$/.test(h))
      await api("hosts", { action: "import", host: h });
  localStorage.removeItem("servers");
  applyCatalog(await api("hosts"));
  const query = new URL(location.href).searchParams;
  const requested = query.get("host");
  await setHost(hosts.includes(requested) ? requested : hosts[0] || null);
  await applyTerminalState(await api("terminal"));
  if (query.get("mode") === "persistent" && sharedState.mode !== "persistent") {
    await changeMode("persistent");
  }
  poll();
}
init().catch(fail);
