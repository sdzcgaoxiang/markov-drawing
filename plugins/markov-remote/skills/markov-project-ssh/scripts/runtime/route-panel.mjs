export function setupRoutes({ api, el, node, names, current, connectTerminal, refresh }) {
  const dialog = el("routesDialog"),
    editor = el("proxyEditor");
  const hostRoute = el("hostRoute"),
    globalRoute = el("globalRoute");
  const type = el("proxyType"),
    auth = el("proxyAuth"),
    password = el("proxyPassword");
  let host,
    profile,
    testId = 0;
  const action = (body) => api("routes", { host, ...body });
  const error = (e) => {
    el("routeError").textContent = e.message;
  };
  function reset() {
    testId++;
    for (const id of ["routeError", "routeNote", "routeStages"]) el(id).textContent = "";
  }
  function draw(data) {
    el("readProxies").hidden = !data.canImport;
    el("systemProxies").hidden = true;
    const options = new Map([
      ["system", "跟随 SSH 配置"],
      ["direct", "直接连接"],
    ]);
    const list = el("proxyList");
    list.replaceChildren();
    if (!data.proxies.length) list.append(node("p", "可添加公司代理、SOCKS5 或 SSH 跳板机。", "muted"));
    for (const p of data.proxies) {
      const kind = p.type === "jump" ? "SSH 跳板机" : p.type.toUpperCase();
      options.set(p.id, p.name + " · " + kind);
      const row = node("div", null, "proxy-item"),
        text = node("div", p.name);
      text.append(node("small", kind + " · " + p.address + (p.port ? ":" + p.port : "")));
      const edit = node("button", "编辑"),
        remove = node("button", "删除", "danger");
      edit.onclick = () => openEditor(p);
      remove.onclick = async () => {
        if (!confirm("删除代理「" + p.name + "」及其凭据？")) return;
        reset();
        try {
          draw(await action({ action: "delete", id: p.id }));
        } catch (e) {
          error(e);
        }
      };
      row.append(text, edit, remove);
      list.append(row);
    }
    for (const select of [hostRoute, globalRoute]) {
      select.replaceChildren();
      if (select === hostRoute) select.add(new Option("跟随全局 · " + options.get(data.global), "global"));
      for (const [id, label] of options) select.add(new Option(label, id));
      select.value = select === hostRoute ? data.selected : data.global;
    }
  }
  async function open(global) {
    host = global ? "" : current() || "";
    el("routeScope").textContent = global ? "全局策略与代理" : "主机连接策略";
    el("globalRouteBox").hidden = !global;
    el("proxyList").hidden = !global;
    reset();
    el("routeHost").textContent = "服务器 · " + host;
    el("hostRouteBox").hidden = !host;
    hostRoute.replaceChildren();
    globalRoute.replaceChildren();
    dialog.showModal();
    el("hostRouteBox").inert = el("saveRoute").disabled = el("saveGlobal").disabled = el("addProxy").disabled = true;
    el("proxyList").replaceChildren();
    try {
      draw(await api("routes?host=" + encodeURIComponent(host)));
      el("hostRouteBox").inert = el("saveRoute").disabled = el("saveGlobal").disabled = el("addProxy").disabled = false;
    } catch (e) {
      error(e);
    }
  }
  el("editRoutes").onclick = () => open(false);
  el("openRoutes").onclick = () => open(true);
  hostRoute.onchange = globalRoute.onchange = reset;
  async function save(global) {
    reset();
    try {
      const data = await action({
        action: "set",
        host: global ? "" : host,
        route: (global ? globalRoute : hostRoute).value,
      });
      draw(global ? await api("routes?host=" + encodeURIComponent(host)) : data);
      el("routeNote").textContent = global ? "已更新全局默认策略" : "已保存，新连接将使用此策略";
      if (current() && (global || host === current())) await refresh();
    } catch (e) {
      error(e);
    }
  }
  el("saveGlobal").onclick = () => save(true);
  el("saveRoute").onclick = () => save(false);
  el("onceRoute").onclick = () => {
    if (host !== current()) return error(Error("当前服务器已更改，请重新选择"));
    dialog.close();
    el("connectionConfig").close();
    connectTerminal(hostRoute.value);
  };
  el("testRoute").onclick = async () => {
    reset();
    const id = testId;
    const stages = el("routeStages");
    stages.classList.remove("failed");
    stages.textContent = "正在连接并验证 SSH 登录…";
    try {
      const result = await action({ action: "test", route: hostRoute.value });
      if (id !== testId) return;
      stages.classList.toggle("failed", !result.ok);
      stages.textContent =
        result.route +
        (result.ok ? " · 连接成功" : " · 测试失败") +
        "\n" +
        result.stages.map((s) => s.ms + " ms   " + s.message).join("\n");
    } catch (e) {
      if (id === testId) {
        stages.textContent = "";
        error(e);
      }
    }
  };
  function toggle() {
    const jump = type.value === "jump",
      socks = type.value === "socks5";
    el("proxyJumpBox").hidden = !jump;
    el("proxyNetwork").hidden = jump;
    el("proxyAddress").disabled = el("proxyPort").disabled = jump;
    el("proxyJump").required = jump;
    for (const option of auth.options) option.hidden = socks && ["basic", "ntlm"].includes(option.value);
    if (auth.selectedOptions[0]?.hidden) auth.value = "auto";
    el("proxyLogin").hidden = auth.value === "none";
    el("proxyHelp").textContent =
      auth.value === "none"
        ? "不会提交代理凭据。"
        : "免认证时留空。代理密码单独存入系统凭据库。" +
          (type.value === "http" && auth.value !== "ntlm"
            ? " HTTP 的 Basic 认证不加密密码，建议使用 HTTPS。"
            : "");
  }
  type.onchange = auth.onchange = toggle;
  function openEditor(p, importing = false) {
    profile = importing ? null : p;
    el("proxyTitle").textContent = profile ? "编辑代理" : "添加代理";
    el("proxyError").textContent = "";
    password.value = "";
    el("proxyName").value = p?.name || "";
    type.value = p?.type || "http";
    auth.value = p?.auth || "auto";
    el("proxyAddress").value = p?.type === "jump" ? "" : p?.address || "";
    el("proxyPort").value = p?.port || "";
    el("proxyJump").replaceChildren(
      ...Array.from(names, ([h, label]) => new Option(label ? label + " · " + h : h, h)),
    );
    if (p?.type === "jump") el("proxyJump").value = p.address;
    el("proxyUser").value = p?.username || "";
    password.placeholder = p?.hasPassword ? "留空沿用原密码" : "可选";
    toggle();
    editor.showModal();
  }
  el("readProxies").onclick = async () => {
    const box = el("systemProxies");
    reset();
    try {
      const list = await api("system-proxies");
      box.replaceChildren(
        node(
          "p",
          list.length
            ? "选择地址填入表单，保存前请核对协议。只读取手动配置的代理地址和端口。"
            : "未找到已启用的手动代理。PAC 和 VPN 请手动确认可用的代理地址。",
          "muted",
        ),
      );
      box.hidden = false;
      for (const p of list) {
        const button = node("button", p.name + " · " + p.address + ":" + p.port);
        button.onclick = () => openEditor(p, true);
        box.append(button);
      }
    } catch (e) {
      error(e);
    }
  };
  el("addProxy").onclick = () => openEditor();
  editor.onclose = () => {
    password.value = "";
  };
  el("proxyForm").onsubmit = async (e) => {
    e.preventDefault();
    const jump = type.value === "jump",
      login = !jump && auth.value !== "none";
    el("saveProxy").disabled = true;
    try {
      const data = await action({
        action: "save",
        id: profile?.id,
        name: el("proxyName").value.trim(),
        type: type.value,
        address: jump ? el("proxyJump").value : el("proxyAddress").value.trim(),
        port: el("proxyPort").value,
        auth: auth.value,
        username: login ? el("proxyUser").value.trim() : "",
        password: login ? password.value : "",
      });
      editor.close();
      reset();
      draw(data);
      if (host && !profile) hostRoute.value = data.id;
      el("routeNote").textContent =
        host && !profile ? "代理已添加。可先测试，再保存主机策略。" : "代理已保存";
      if (current() && (!host || current() === host)) await refresh();
    } catch (e) {
      el("proxyError").textContent = e.message;
    } finally {
      password.value = "";
      el("saveProxy").disabled = false;
    }
  };
}
