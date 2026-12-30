import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";

const bridge = fileURLToPath(new URL("./proxy-bridge.mjs", import.meta.url));
const direct = ["-o", "ProxyCommand=none", "-o", "ProxyJump=none"];
const isolated = ["-o", "ControlMaster=no", "-o", "ControlPath=none"];
const builtins = new Map([
  ["system", "SSH 配置"],
  ["direct", "直连"],
]);

// macOS lists separate proxies for web traffic and HTTPS destinations.
// An HTTPS destination still normally uses CONNECT on a plain HTTP proxy.
export function parseSystemProxies(output) {
  const fields = new Map(
    [...output.matchAll(/^\s*(HTTP|HTTPS|SOCKS)(Enable|Proxy|Port)\s*:\s*(\S+)\s*$/gm)].map(
      ([, kind, field, value]) => [kind + field, value],
    ),
  );
  const list = [];
  for (const kind of ["HTTP", "HTTPS", "SOCKS"]) {
    if (fields.get(kind + "Enable") !== "1") continue;
    const address = fields.get(kind + "Proxy"),
      port = Number(fields.get(kind + "Port"));
    const type = kind === "SOCKS" ? "socks5" : "http";
    if (
      (!isIP(address) && !/^[\w.-]+$/.test(address || "")) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      continue;
    if (!list.some((p) => p.address === address && p.port === port && p.type === type))
      list.push({ name: "系统 " + kind + " 代理", type, address, port });
  }
  return list;
}
export function systemProxies() {
  if (process.platform !== "darwin") return [];
  return parseSystemProxies(
    execFileSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 2000 }),
  );
}

function quotePath(value) {
  // OpenSSH expands percent tokens before starting the user's shell.
  if (/[%'"$\x60\r\n]/.test(value)) throw Error("请使用不含特殊字符的 Node 和项目安装路径");
  return '"' + value + '"';
}

export function routeEnv(env, id) {
  if (id === "system") return env;
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !/^(?:https?|all|no|ftp|socks)_proxy$/i.test(key)),
  );
}

export function createRoutes(db, { credential, helper, credentialDir, jumpLogin }) {
  db.exec("CREATE TABLE IF NOT EXISTS proxies(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  // Pin existing hosts just once. New hosts inherit the global setting.
  db.exec("CREATE TABLE IF NOT EXISTS routes(host TEXT PRIMARY KEY, route TEXT NOT NULL)");
  if (!db.prepare("SELECT 1 FROM routes WHERE host=''").get()) {
    db.exec(
      "BEGIN; INSERT OR IGNORE INTO routes SELECT host,'system' FROM host_list; " +
        "INSERT INTO routes VALUES('','system'); COMMIT",
    );
  }
  const setting = (host) => db.prepare("SELECT route FROM routes WHERE host=?").get(host)?.route ?? "global";
  const profiles = () =>
    db
      .prepare("SELECT data FROM proxies ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(row.data));
  const active = (host) => db.prepare("SELECT 1 FROM host_list WHERE host=? AND removed=0").get(host);
  const summary = (host) => ({
    canImport: process.platform === "darwin",
    global: setting(""),
    selected: host ? setting(host) : undefined,
    proxies: profiles().map(({ secret, ...p }) => ({ ...p, hasPassword: !!secret })),
  });
  function resolve(host, selection = setting(host)) {
    const id = selection === "global" ? setting("") : selection;
    if (builtins.has(id))
      return { id, label: builtins.get(id), key: id, opts: id === "system" ? [] : [...isolated, ...direct] };
    const p = profiles().find((p) => p.id === id);
    if (!p) throw Error("连接策略不存在，请重新选择");
    let payload;
    if (p.type === "jump") {
      // A jump host itself always uses one direct hop, even under a global jump default.
      if (host === p.address) throw Error("目标与跳板机相同，请为跳板机单独指定直连");
      if (!active(p.address)) throw Error("跳板机已被移除");
      const login = jumpLogin(p.address);
      payload = {
        type: "jump",
        host: p.address,
        opts: [...isolated, ...direct, ...login.opts],
        askpass: login.env.SSH_ASKPASS,
        account: login.env.MARKOV_SSH_KEYCHAIN_ACCOUNT,
        credentialDir,
      };
    } else {
      payload = { ...p, helper, credentialDir };
    }
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const command = [quotePath(process.execPath), quotePath(bridge), encoded, '"%h"', "%p"].join(" ");
    return { id, label: p.name, key: p.revision, opts: [...isolated, "-o", "ProxyCommand=" + command] };
  }
  function checkRemoval(host) {
    if (profiles().some((p) => p.type === "jump" && p.address === host))
      throw Error("请先移除引用这台服务器的跳板机配置");
  }
  function forget(secret) {
    if (!secret) return;
    try {
      credential(["delete", secret], { stdio: "ignore" });
    } catch (e) {
      if (e.status !== 3) throw Error("无法删除代理凭据，请检查系统凭据库");
    }
  }
  function change(body) {
    const { action, host = "", route, id } = body;
    if (typeof host !== "string" || (host && !active(host))) throw Error("请选择已添加的服务器");
    if (action === "set") {
      if (!host && route === "global") throw Error("全局策略不能引用自身");
      if (typeof route !== "string") throw Error("请选择连接策略");
      resolve(host, route);
      if (!host) {
        const p = profiles().find((p) => p.id === route);
        if (p?.type === "jump" && setting(p.address) === "global")
          throw Error("请先为跳板机单独设置连接策略，避免它通过自身连接");
      }
      db.prepare("INSERT OR REPLACE INTO routes VALUES (?,?)").run(host, route);
      return summary(host);
    }
    const all = profiles();
    const old = all.find((p) => p.id === id);
    if (id && !old) throw Error("代理不存在");
    if (action === "delete" && old) {
      const used = db.prepare("SELECT host FROM routes WHERE route=?").get(id);
      if (used) throw Error("请先切换引用此代理的策略 · " + (used.host || "全局默认"));
      forget(old.secret);
      db.prepare("DELETE FROM proxies WHERE id=?").run(id);
      return summary(host);
    }
    if (action !== "save") throw Error("无效操作");
    const { name, type, address, auth = "auto", username = "", password = "" } = body;
    const jump = type === "jump";
    const port = jump ? 0 : Number(body.port);
    if (
      ![name, address, username, password].every(
        (s) => typeof s === "string" && !/[\x00-\x1f\x7f]/.test(s),
      ) ||
      !name.trim() ||
      name.length > 60 ||
      all.some((p) => p.id !== id && p.name === name.trim()) ||
      !["http", "https", "socks5", "jump"].includes(type)
    )
      throw Error("请检查代理类型和名称，名称不可重复");
    if (jump) {
      const selected = setting(address);
      if (!active(address) || (id && (selected === "global" ? setting("") : selected) === id))
        throw Error("请选择其他已添加的服务器作为跳板机");
    } else if (
      (!isIP(address) && !/^[a-zA-Z0-9_][\w.-]{0,252}$/.test(address)) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      !(type === "socks5" ? ["auto", "none"] : ["auto", "none", "basic", "ntlm"]).includes(auth) ||
      username.includes(":") ||
      Buffer.byteLength(username) > 255 ||
      Buffer.byteLength(password) > (type === "socks5" ? 255 : 16384)
    )
      throw Error("请检查代理地址、端口和认证信息");
    const p = {
      id: old?.id || randomUUID(),
      name: name.trim(),
      type,
      address,
      port,
      auth: jump ? "none" : auth,
      username: jump || auth === "none" ? "" : username.trim(),
      revision: randomUUID(),
    };
    if (p.username) {
      if (password) {
        p.secret = "proxy-" + randomUUID();
        const buf = Buffer.from(password);
        try {
          credential(["store", p.secret], { input: buf, stdio: ["pipe", "ignore", "pipe"] });
        } catch {
          throw Error("保存代理密码失败，请检查系统凭据库");
        } finally {
          buf.fill(0);
        }
      } else if (
        old?.secret &&
        ["type", "address", "port", "username", "auth"].every((k) => p[k] === old[k])
      ) {
        p.secret = old.secret;
      } else throw Error("请输入代理密码，变更服务器或认证方式需重新输入");
    } else if (password || ["basic", "ntlm"].includes(p.auth)) throw Error("请输入代理用户名和密码");
    try {
      db.exec("BEGIN");
      db.prepare("INSERT OR REPLACE INTO proxies VALUES (?,?)").run(p.id, JSON.stringify(p));
      if (old?.secret !== p.secret) forget(old?.secret);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      if (p.secret !== old?.secret) forget(p.secret);
      throw e;
    }
    return { ...summary(host), id: p.id };
  }
  return { resolve, summary, change, checkRemoval };
}

// Use the actual OpenSSH authentication path without executing a remote command.
export function diagnose(host, { opts, env, route }) {
  return new Promise((resolve) => {
    const start = Date.now(),
      stages = [];
    const child = spawn(
      "ssh",
      [
        "-v",
        "-N",
        "-T",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "PermitLocalCommand=no",
        "-o",
        "ControlPath=none",
        ...opts,
        host,
      ],
      { env: { ...env, MARKOV_SSH_DIAG: "1", LC_ALL: "C" }, stdio: ["ignore", "ignore", "pipe"] },
    );
    let done = false,
      pending = "";
    function step(message) {
      stages.push({ message, ms: Date.now() - start });
    }
    function finish(ok, message) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (message) step(message);
      child.kill();
      resolve({ ok, route: route.label, stages });
    }
    const timer = setTimeout(() => finish(false, "连接超时，请检查线路或防火墙"), 18000);
    child.on("error", () => finish(false, "无法启动 OpenSSH"));
    child.on("close", () => finish(false, "连接中断，请检查目标地址、端口和代理设置"));
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop().slice(-4096);
      for (const line of lines) {
        if (line.startsWith("MARKOV_ROUTE ")) step(line.slice(13, 150));
        else if (line.startsWith("Markov SSH: ")) finish(false, line.slice(12, 180));
        else if (/^debug1: Connection established/.test(line)) step("目标端口已连接");
        else if (/^debug1: Remote protocol version/.test(line)) step("收到 SSH 协议响应");
        else if (/^debug1: SSH2_MSG_NEWKEYS received/.test(line)) step("SSH 密钥交换完成");
        else if (/^Authenticated to /.test(line)) finish(true, "SSH 登录认证成功");
        else if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(line))
          finish(false, "目标主机密钥未通过验证");
        else if (/Permission denied/.test(line)) finish(false, "SSH 登录认证失败");
        else if (/Connection refused|Could not resolve hostname/.test(line))
          finish(false, "目标地址无法解析或端口拒绝连接");
      }
    });
  });
}
