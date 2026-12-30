import { commandHint, preview, reports } from "./agent-activity.mjs";

export function stepTitle(step) {
  return step?.purpose || (step?.command && commandHint(step.command)) || "";
}

export function workState(session, step) {
  if (session.status === "ended") return { label: "会话结束", tone: "quiet" };
  if (session.status === "closing") return { label: "断开中", tone: "quiet" };
  if (session.controlled) return { label: "人工接管", tone: "waiting" };
  if (step?.kind === "report") return { label: reports[step.status], tone: step.status };
  if (step?.risky) return { label: "高危命令", tone: "blocked" };
  if (step?.kind === "interrupt") return { label: "已请求中断", tone: "waiting" };
  if (step?.kind === "send") return { label: "已输入", tone: "submitted" };
  if (step?.kind === "exec") return { label: "已提交", tone: "submitted" };
  return { label: "待提交", tone: "quiet" };
}

function age(time) {
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 5) return "刚刚";
  if (seconds < 60) return seconds + " 秒前";
  if (seconds < 3600) return Math.floor(seconds / 60) + " 分钟前";
  if (seconds < 86400) return Math.floor(seconds / 3600) + " 小时前";
  return Math.floor(seconds / 86400) + " 天前";
}

const clock = (t) => new Date(t).toLocaleTimeString("zh-CN", { hour12: false });
const kind = (s) =>
  s?.kind === "report"
    ? "Agent 报告"
    : s?.kind === "exec"
      ? s.purpose
        ? "本步目的"
        : stepTitle(s)
          ? "命令摘要"
          : "最近命令"
      : "任务动态";
const active = new Set(["running", "pending", "queued", "cancelling"]);
const attention = new Set(["waiting", "blocked", "failed", "pending", "unknown"]);

export function agentPanel({
  el,
  node,
  icon,
  setText,
  reconcile,
  jumpTo,
  hostName,
  operationStatus,
  summary,
  audit,
}) {
  const board = el("agentBoard"),
    search = el("boardSearch"),
    list = el("boardRows");
  const steps = el("focusSteps"),
    toggle = el("toggleSteps");
  let filter = "live",
    current,
    sessions = [],
    operations = [],
    lastSteps = null;

  function showSteps() {
    if (steps.hidden || !current) return;
    const data = current.steps || [];
    const key = JSON.stringify(data);
    if (key === lastSteps) return;
    lastSteps = key;
    steps.replaceChildren();
    for (const item of data) {
      const row = node("div", null, "step-row");
      const detail = node("div");
      detail.append(node("small", [item.agent, item.task].filter(Boolean).join(" · ")));
      const state = workState({ status: "connected" }, item);
      detail.append(node("span", [kind(item), stepTitle(item)].filter(Boolean).join(" · ")));
      if (item.command) detail.append(node("code", item.command));
      row.append(
        node("time", clock(item.time)),
        detail,
        node("span", state.label, "work-state " + state.tone),
      );
      steps.append(row);
    }
  }
  function collapse() {
    steps.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    lastSteps = null;
    steps.replaceChildren();
  }
  toggle.onclick = () => {
    if (!steps.hidden) return collapse();
    steps.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    showSteps();
  };

  function focus(s) {
    if (s?.id !== current?.id) collapse();
    current = s;
    el("agentFocus").hidden = s?.actor !== "agent";
    if (s?.actor !== "agent") return;
    const last = s.steps?.[0],
      status = workState(s, last);
    const title = last?.task || s.nickname || (!s.shared && s.task) || "未填写任务目标";
    setText(el("focusTask"), title);
    el("focusTask").title = title;
    setText(el("focusBy"), last?.agent || s.agents?.[0]?.name || s.label);
    el("focusBy").title = (s.agents || [])
      .map((m) => [m.name, m.task].filter(Boolean).join(" · "))
      .join("\n");
    setText(el("focusState"), status.label);
    el("focusState").className = "work-state " + status.tone;
    const time = last?.time || s.started;
    setText(el("focusTime"), age(time));
    el("focusTime").title = new Date(time).toLocaleString("zh-CN");
    setText(el("focusKind"), kind(last));
    const purpose = stepTitle(last) || (!last ? "等待 Agent 提交下一步操作" : "");
    setText(el("focusPurpose"), purpose);
    el("focusPurpose").title = purpose;
    el("focusPurpose").hidden = !purpose;
    const cmd = last?.command || last?.previousCommand || "";
    setText(el("focusCommand"), cmd);
    el("focusCommand").hidden = !cmd;
    el("focusCommand").title = (last?.previousCommand ? "上次命令 · " : "") + cmd;
    toggle.disabled = !last;
    setText(toggle.lastChild, last ? "最近 " + s.steps.length + " 步" : "步骤");
    showSteps();
  }

  function tasks() {
    const rows = [];
    const since = Date.now() - 86400000;
    let count = 0, urgent = 0;
    function track(live, time, risky, tone) {
      if (live) count++;
      const needsAttention = (live || time > since) && (risky || attention.has(tone));
      if (needsAttention) urgent++;
      return needsAttention;
    }
    for (const s of sessions) {
      if (s.actor !== "agent" || s.status === "ended") continue;
      const members = s.agents || [{ name: s.label, task: s.task }];
      members.forEach((member, i) => {
        const last = member.last;
        const state = workState(s, last);
        const needsAttention = track(true, last?.time, last?.risky, state.tone);
        if (!board.open) return;
        rows.push({
          needsAttention,
          id: s.id + "-" + i,
          session: s.id,
          host: s.host,
          name: member.name,
          task: member.task || s.nickname || "未填写任务目标",
          purpose: stepTitle(last),
          command: last?.command || last?.previousCommand,
          risky: !!last?.risky,
          time: last?.time || s.started,
          state,
          origin: last && kind(last),
          info: s.shared ? "共享 · " + s.shared : s.route,
          live: true,
        });
      });
    }
    for (const op of operations) {
      if (op.actor !== "agent") continue;
      const live = active.has(op.status);
      if (live && op.kind === "terminal") continue;
      const needsAttention = track(live, op.end || op.start, op.high_risk, op.status);
      if (!board.open) continue;
      const command = preview(summary(op));
      const hint = op.kind === "exec" && commandHint(command);
      const title = preview(op.task).replace(/^Agent · [a-f\d]{6} \/ /i, "");
      rows.push({
        needsAttention,
        id: op.id,
        host: op.host,
        name: op.agentName || "Agent",
        task: title || hint || command,
        purpose: op.purpose,
        command,
        origin: op.purpose ? "本步目的" : "",
        time: op.end || op.start,
        info: op.kind === "terminal" ? "持久化终端" : op.kind === "exec" ? "单次命令" : "文件传输",
        state: { label: operationStatus(op), tone: op.status },
        risky: !!op.high_risk,
        live,
      });
    }
    return { rows, count, urgent };
  }

  function drawBoard(selectAttention = false) {
    const { rows, count, urgent } = tasks();
    setText(el("boardCount"), count);
    el("attentionCount").hidden = !urgent;
    setText(el("attentionCount"), urgent + " 需关注");
    el("openBoard").classList.toggle("attention", urgent > 0);
    el("openBoard").setAttribute("aria-label", "Agent 任务总览，当前 " + count + " 项，需关注 " + urgent + " 项");
    if (!board.open) return;
    const q = search.value.toLowerCase().trim();
    const records = rows.sort((a, b) => b.time - a.time).filter(
      (r) =>
        !q ||
        [r.host, hostName(r.host), r.task, r.name, r.purpose, r.command, r.info, r.state.label]
          .join(" ")
          .toLowerCase()
          .includes(q),
    );
    const groups = {
      live: records.filter((r) => r.live),
      attention: records.filter((r) => r.needsAttention),
      recent: records.filter((r) => !r.live).slice(0, 50),
    };
    if (selectAttention) filter = groups.attention.length ? "attention" : "live";
    for (const b of el("boardFilter").children) {
      b.setAttribute("aria-pressed", String(filter === b.dataset.filter));
      setText(b.firstElementChild, groups[b.dataset.filter].length);
    }
    const shown = groups[filter];
    el("boardEmpty").hidden = !!shown.length;
    setText(
      el("boardEmpty"),
      q
        ? "未找到匹配的任务"
        : filter === "live"
          ? "当前没有 Agent 会话或进行中的操作"
          : filter === "attention"
            ? "当前和过去 24 小时内没有需要关注的任务"
            : "暂无已结束的操作",
    );
    reconcile(list, shown, "work", (button, r) => {
      if (!button.children.length) {
        const mark = node("span", null, "badge");
        mark.append(icon(r.session ? "bot" : "history"));
        const desc = node("div", null, "work-copy"),
          meta = node("div", null, "work-meta");
        desc.append(node("strong"), node("small"), node("span"), node("code"));
        meta.append(node("span"), node("time"), node("small"));
        button.append(mark, desc, meta, icon("arrow"));
        button.onclick = () => {
          board.close();
          if (r.session) jumpTo(r.host, r.session);
          else audit(r.host, r.id);
        };
      }
      const [, desc, meta] = button.children;
      setText(desc.children[0], r.task);
      setText(desc.children[1], [r.name, hostName(r.host), r.info].filter(Boolean).join("   ·   "));
      setText(desc.children[2], r.purpose ? r.origin + " · " + r.purpose : "");
      setText(desc.children[3], r.command && r.command !== r.task ? r.command : "");
      meta.firstChild.className = "work-state " + r.state.tone;
      setText(meta.firstChild, r.state.label);
      setText(meta.children[1], age(r.time));
      setText(meta.children[2], (r.risky ? "高危记录 · " : "") + (r.session ? "查看终端" : "查看审计"));
      button.title = new Date(r.time).toLocaleString("zh-CN") + " · " + (r.session ? "打开会话" : "查看审计");
    });
  }
  el("openBoard").onclick = () => {
    search.value = "";
    board.showModal();
    list.scrollTop = 0;
    drawBoard(true);
    search.focus();
  };
  search.oninput = () => drawBoard();
  for (const button of el("boardFilter").children)
    button.onclick = () => {
      filter = button.dataset.filter;
      drawBoard();
      list.scrollTop = 0;
    };
  return {
    render(s, all, rows) {
      sessions = all;
      operations = rows;
      focus(s);
      drawBoard();
    },
  };
}
