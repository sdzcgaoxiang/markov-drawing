import { remotePath, summary } from "./operation.mjs";
import { createRoutes, routeEnv, diagnose, systemProxies } from "./routes.mjs";
import { agentLabel, preview } from "./agent-activity.mjs";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream";
import { createRiskAudit } from "./risk-audit.mjs";
import { attachTerminals, serveTerminal } from "./terminal-server.mjs";
import { bootstrapPublicKey } from "./bootstrap-key.mjs";
import { chooseDirectory, downloadTarget, publishDownload, revealFile } from "./download.mjs";

const project = process.cwd();
const root = path.resolve(process.env.MARKOV_SSH_DATA || path.join(os.homedir(), ".markov-project-ssh"));
const port = Number(process.env.MARKOV_SSH_PORT || 47832);
const origin = "http://127.0.0.1:" + port;
fs.mkdirSync(path.join(root, "runs"), { recursive: true, mode: 0o700 });
const auditFile = path.join(root, "audit.sqlite");
const auditFd = fs.openSync(auditFile, "a", 0o600);
try {
  if (process.platform !== "win32") fs.fchmodSync(auditFd, 0o600);
} finally {
  fs.closeSync(auditFd);
}
const db = new DatabaseSync(auditFile);
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS ops(id TEXT PRIMARY KEY,host TEXT,actor TEXT,kind TEXT,cmd TEXT,local TEXT,remote TEXT,task TEXT,status TEXT,start INTEGER,end INTEGER,code INTEGER);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,op TEXT,time INTEGER,actor TEXT,message TEXT);
CREATE INDEX IF NOT EXISTS by_op ON events(op,id);`);
if (!db.prepare("PRAGMA table_info(ops)").all().some(col => col.name === "downloadPolicy")) {
  db.exec("ALTER TABLE ops ADD COLUMN downloadPolicy TEXT");
}
if (!db.prepare("PRAGMA table_info(ops)").all().some(col => col.name === "agentName"))
  db.exec("ALTER TABLE ops ADD COLUMN agentName TEXT NOT NULL DEFAULT ''");
// Existing audit databases must remain readable after upgrading.
for (const table of ["ops", "events"]) {
  const columns = db.prepare("PRAGMA table_info(" + table + ")").all();
  if (!columns.some(col => col.name === "purpose")) {
    db.exec("ALTER TABLE " + table + " ADD COLUMN purpose TEXT NOT NULL DEFAULT ''");
  }
  if (table === "events" && !columns.some(col => col.name === "output_offset")) {
    db.exec("ALTER TABLE events ADD COLUMN output_offset INTEGER");
  }
  if (table === "events" && !columns.some(col => col.name === "is_input")) {
    db.exec("ALTER TABLE events ADD COLUMN is_input INTEGER NOT NULL DEFAULT 0");
    // Previous versions stored locations only on commands with a purpose.
    db.exec("UPDATE events SET is_input=1 WHERE output_offset IS NOT NULL AND message LIKE '提交命令 %'");
  }
}
db.exec("CREATE INDEX IF NOT EXISTS by_purpose ON events(op,id) WHERE purpose <> ''");
for (const suffix of ["-wal", "-shm"]) {
  try {
    if (process.platform !== "win32") fs.chmodSync(auditFile + suffix, 0o600);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS password_hosts(host TEXT PRIMARY KEY, username TEXT, port TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS key_hosts(
  host TEXT PRIMARY KEY, username TEXT NOT NULL, port TEXT NOT NULL, identityFile TEXT NOT NULL
);`);
if (!db.prepare("PRAGMA table_info(password_hosts)").all().some((col) => col.name === "port")) {
  db.exec("ALTER TABLE password_hosts ADD COLUMN port TEXT NOT NULL DEFAULT ''");
}
db.exec(`CREATE TABLE IF NOT EXISTS host_list(host TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', removed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS host_changes(host TEXT, action TEXT, label TEXT, time INTEGER);
INSERT OR IGNORE INTO host_list(host) SELECT host FROM password_hosts;
INSERT OR IGNORE INTO host_list(host) SELECT DISTINCT host FROM ops;`);
const listHosts = () =>
  db
    .prepare("SELECT host,label FROM host_list WHERE removed=0 ORDER BY rowid")
    .all();
const windows = process.platform === "win32";
const helperSource = fileURLToPath(new URL(windows ? "windows-credential.cs" : "keychain.c", import.meta.url));
const helper =
  process.env.MARKOV_SSH_KEYCHAIN_HELPER ||
  (windows || process.platform === "darwin" ?
  path.join(root, "bin", windows ? "markov-ssh-credential.exe" : "markov-ssh-keychain") : null);
if (helper && !process.env.MARKOV_SSH_KEYCHAIN_HELPER) {
  fs.mkdirSync(path.dirname(helper), { recursive: true, mode: 0o700 });
  if (
    !fs.existsSync(helper) ||
    fs.statSync(helperSource).mtimeMs > fs.statSync(helper).mtimeMs
  ) {
    const tmp = helper + "." + process.pid + (windows ? ".exe" : "");
    if (windows) {
      const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
      execFileSync(compiler, ["/nologo", "/target:exe", "/reference:System.Security.dll", "/out:" + tmp, helperSource], { windowsHide: true });
    } else {
      execFileSync("/usr/bin/clang", [
        "-Wno-deprecated-declarations",
        "-framework",
        "Security",
        "-framework",
        "CoreFoundation",
        helperSource,
        "-o",
        tmp,
      ]);
    }
    fs.renameSync(tmp, helper);
  }
}
const accountFor = (host, username) => username + "@" + host;
const winCredentialDir = path.join(root, "credentials");
function runCredentialHelper(args, options = {}) {
  if (!helper) throw Error("未配置本机凭据存储");
  return execFileSync(helper, args, { windowsHide:true, ...options });
}
function hasPassword(host, username) {
  if (!username || !helper) return false;
  try {
    runCredentialHelper(["exists", accountFor(host, username)], {
      stdio: "ignore",
    });
    return true;
  } catch (error) {
    if (error.status === 3) return false;
    throw Error("无法访问本机登录凭据库");
  }
}
const profileFor = (host) =>
  db.prepare("select username, port from password_hosts where host=?").get(host);
const savePasswordProfile = db.prepare(`INSERT INTO password_hosts(host, username, port) VALUES (?, ?, ?)
  ON CONFLICT(host) DO UPDATE SET username=excluded.username, port=excluded.port`);
const readKeyConfig = db.prepare("SELECT username, port, identityFile FROM key_hosts WHERE host=?");
const saveKeyConfig = db.prepare(`INSERT INTO key_hosts VALUES (?, ?, ?, ?)
  ON CONFLICT(host) DO UPDATE SET username=excluded.username, port=excluded.port,
    identityFile=excluded.identityFile`);

const jobs = new Map();
const get = (id) => db.prepare("select * from ops where id=?").get(id);
const all = (query = "", actor = "") =>
  db.prepare(`SELECT ops.*, EXISTS(
    SELECT 1 FROM events WHERE events.op=ops.id AND events.message LIKE '高危指令 [%'
  ) AS high_risk, matched.purpose AS matching_purpose, matched.actor AS matching_actor,
    CASE WHEN matched.message LIKE '提交命令 %' THEN substr(matched.message, 6) END AS matching_command
  FROM ops LEFT JOIN events AS matched ON matched.id=(
    SELECT id FROM events WHERE op=ops.id AND (? = '' OR actor = ?)
      AND ((? = '' AND is_input=1)
        OR (purpose <> '' AND instr(lower(purpose), lower(?)) > 0)
        OR (? <> '' AND message LIKE '提交命令 %' AND instr(lower(substr(message, 6)), lower(?)) > 0))
    ORDER BY id DESC LIMIT 1
  ) ORDER BY ops.start DESC, ops.rowid DESC`).all(actor, actor, query, query, query, query);
const event = (id, actor, msg, purpose = "", outputOffset = null, input = false) =>
  db
    .prepare("insert into events(op,time,actor,message,purpose,output_offset,is_input) values(?,?,?,?,?,?,?)")
    .run(id, Date.now(), actor, msg, purpose, outputOffset, Number(input));
const riskAudit = createRiskAudit(db, event);
const dir = (id) => path.join(root, "runs", id);
function createOperation({ id, host, actor, kind, cmd = "", local = "", remote = "", task = "", status, agentName = "", purpose = "", downloadPolicy = null }) {
  const run = dir(id);
  fs.mkdirSync(run, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(run, "output.log"), "", { mode: 0o600 });
    db.exec("BEGIN");
    try {
      db.prepare(`INSERT INTO ops(id,host,actor,kind,cmd,local,remote,task,status,start,downloadPolicy,agentName,purpose)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, host, actor, kind, cmd, local, remote, task, status, Date.now(), downloadPolicy, agentName, purpose,
      );
      db.prepare("INSERT OR IGNORE INTO host_list(host) VALUES(?)").run(host);
      event(id, actor, "submitted", purpose, kind === "terminal" && purpose ? 0 : null);
      if (kind === "exec") riskAudit.check(id, actor, cmd);
      if (status === "running") event(id, "system", "running");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    fs.rmSync(run, { recursive: true });
    throw error;
  }
}

function finish(id, status, code = null) {
  db.exec("BEGIN");
  try {
    db.prepare("update ops set status=?,end=?,code=? where id=?").run(
      status,
      Date.now(),
      code,
      id,
    );
    event(id, "system", status);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
function publicKeyOptions(config) {
  if (!config) return [];
  const opts = ["-o", "PreferredAuthentications=publickey"];
  if (config.username) opts.push("-o", "User=" + config.username);
  if (config.port) opts.push("-o", "Port=" + config.port);
  if (config.identityFile) {
    opts.push("-o", "IdentitiesOnly=yes", "-i", config.identityFile);
  }
  return opts;
}

function shellArgument(value) {
  if (windows && !/^[\w@%+=:,./-]+$/.test(value)) return "'" + value.replaceAll("'", "''") + "'";
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const routes = createRoutes(db, {
  credential: runCredentialHelper, helper, credentialDir: winCredentialDir, jumpLogin: loginFor,
});

function sshConnection(host, selection) {
  const route = routes.resolve(host, selection);
  const login = loginFor(host);
  return { opts: [...route.opts, ...login.opts], env: routeEnv(login.env, route.id), route };
}

function loginFor(host) {
  const profile = profileFor(host);
  if (profile && !hasPassword(host, profile.username))
    throw Error("请先在管理台填写 SSH 用户名和密码。");
  const opts = profile
    ? [
        "-o",
        "BatchMode=no",
        "-o",
        "PreferredAuthentications=password,keyboard-interactive",
        "-o",
        "NumberOfPasswordPrompts=1",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "User=" + profile.username,
        ...(profile.port ? ["-o", "Port=" + profile.port] : []),
      ]
    : ["-o", "BatchMode=yes", ...publicKeyOptions(readKeyConfig.get(host))];
  opts.push("-o", "ConnectTimeout=8");
  const env = profile
    ? {
        ...process.env,
        SSH_ASKPASS_REQUIRE: "force",
        SSH_ASKPASS: helper,
        MARKOV_SSH_KEYCHAIN_ACCOUNT: accountFor(host, profile.username),
      }
    : process.env;
  return { opts, env };
}

// Older panels also sent a hidden upload path on download. Never trust that field.
function destination(op) {
  return op.downloadPolicy ? op.local : path.join(dir(op.id), "download");
}
function launch(op) {
  const { id, host, kind, cmd, local } = op;
  const remote = kind === "exec" ? "" : remotePath(op.remote);
  const { opts, env, route } = sshConnection(host);
  if (route.id !== "system") event(id, "system", "连接策略 " + route.label);
  const src = path.resolve(project, local || ".");
  const dest = kind === "download" ? destination(op) : null;
  const staging = dest && path.join(path.dirname(dest), ".markov-" + id + ".part");
  const temp = staging && path.join(staging, "file");
  const args =
    kind === "exec"
      ? [...opts, host, cmd]
      : kind === "upload"
        ? [...opts, "--", src, host + ":" + remote]
        : [...opts, "--", host + ":" + remote, temp];
  const program = kind === "exec" ? "ssh" : "scp";
  const manifest = { id, host, kind, program, args, download: dest };
  const saveManifest = () => fs.writeFileSync(
    path.join(dir(id), "manifest.json"), JSON.stringify(manifest, null, 2));
  saveManifest();
  db.prepare("update ops set status='running' where id=?").run(id);
  event(id, "system", "running");
  if (staging) fs.mkdirSync(staging, {mode:0o700});
  let child;
  try {
    child = spawn(program, args, { env, windowsHide:true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (temp) fs.rmSync(staging, {recursive:true, force:true});
    throw error;
  }
  jobs.set(id, child);
  const log = path.join(dir(id), "output.log");
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => fs.appendFileSync(log, chunk));
  child.on("error", (err) => fs.appendFileSync(log, err.message + "\n"));
  child.on("close", (code, signal) => {
    jobs.delete(id);
    const uncertain = signal || code === 255 || get(id).status === "cancelling";
    let status = uncertain ? "unknown" : code === 0 ? "success" : "failed";
    if (temp) {
      try {
        if (status === "success") {
          if (!fs.lstatSync(temp, {throwIfNoEntry:false})?.isFile()) throw Error("未生成本地下载文件");
          if (!windows) fs.chmodSync(temp, 0o600);
          const saved = publishDownload(temp, dest, op.downloadPolicy || "cancel");
          db.prepare("UPDATE ops SET local=? WHERE id=?").run(saved, id);
          if (saved !== dest) {
            manifest.download = saved;
            saveManifest();
          }
          event(id, "system", "已保存到 " + saved);
        }
      } catch (error) {
        status = "failed";
        fs.appendFileSync(log, error.message + "\n");
      } finally {
        try { fs.rmSync(staging, {recursive:true, force:true}); }
        catch (error) { fs.appendFileSync(log, "临时文件清理失败 " + error.message + "\n"); }
      }
    }
    finish(id, status, code);
  });
}
function start(op) {
  try {
    launch(op);
  } catch (e) {
    fs.appendFileSync(path.join(dir(op.id), "output.log"), e.message);
    finish(op.id, "failed");
  }
}
const server = http.createServer(async (req, res) => {
  function send(x, status = 200) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(x));
  }
  try {
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return send("invalid origin", 403);
    const u = new URL(req.url, origin);
    if (req.method === "GET" && u.pathname === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "connect-src 'self' " + origin.replace("http:", "ws:") + "; frame-ancestors 'none'; base-uri 'none'");
      res.end(fs.readFileSync(new URL("index.html", import.meta.url)));
      return;
    }
    if (req.method === "GET" && u.pathname === "/terminal") {
      const host = u.searchParams.get("host");
      const url = new URL("/", origin);
      if (validHost(host)) url.searchParams.set("host", host);
      url.searchParams.set("mode", "persistent");
      res.writeHead(302, { Location: url.pathname + url.search });
      return res.end();
    }
    if (req.method === "GET") {
      if (serveTerminal(res, u.pathname)) return;
      const terminalResponse = terminals.route(req.method, u);
      if (terminalResponse) return send(await terminalResponse);
    }
    if (req.method === "GET" && u.pathname === "/api/hosts")
      return send(listHosts());
    if (req.method === "GET" && u.pathname === "/api/risk-audit") return send(riskAudit.get());
    if (req.method === "GET" && u.pathname === "/api/ops") return send(all(u.searchParams.get("search") || "", u.searchParams.get("actor") || ""));
    if (req.method === "GET" && u.pathname === "/api/system-proxies") return send(systemProxies());
    if (req.method === "GET" && u.pathname === "/api/routes") return send(routes.summary(u.searchParams.get("host")));
    if (req.method === "GET" && u.pathname === "/api/target") {
      const host = u.searchParams.get("host");
      if (!validHost(host)) return send("invalid host", 400);
      const profile = profileFor(host);
      const username = profile?.username;
      const keyConfig = profile ? null : readKeyConfig.get(host);
      const keyOptions = publicKeyOptions(keyConfig);
      const loginOptions = profile
        ? [
            ...(username ? ["-l", username] : []),
            ...(profile.port ? ["-p", profile.port] : []),
          ]
        : keyOptions;
      const route = routes.resolve(host);
      const cfg = execFileSync("ssh", ["-G", ...route.opts, ...loginOptions, host], {
        encoding: "utf8", windowsHide:true,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      });
      const lines = cfg.split(/\r?\n/);
      const target = Object.fromEntries(
        lines
          .filter((line) => /^(hostname|user|port) /.test(line))
          .map((line) => line.split(" ")),
      );
      const identities = lines
        .filter((line) => line.startsWith("identityfile "))
        .map((line) => line.slice("identityfile ".length));
      const effectivePort = profile?.port || keyConfig?.port || target.port;
      let command = ["ssh", ...route.opts, ...keyOptions, host].map(shellArgument).join(" ");
      if (profile) {
        command = username
          ? [
              "ssh", ...route.opts, "-p", effectivePort,
              "-o", "PreferredAuthentications=password",
              "-o", "PubkeyAuthentication=no",
              "-l", username, host,
            ].map(shellArgument).join(" ")
          : null;
      }
      return send({
        ...target,
        route: { id: route.id, label: route.label },
        user: username || keyConfig?.username || target.user,
        port: effectivePort,
        authMode: profile ? "password" : "publickey",
        command,
        passwordConfig: profile
          ? {
              username: profile.username || "",
              port: profile.port || "",
              ready: hasPassword(host, profile.username),
            }
          : null,
        keyConfig: profile ? null : {
          username: keyConfig?.username || "",
          port: keyConfig?.port || "",
          identityFile: keyConfig?.identityFile || "",
        },
        identityHint: identities.length === 1 ? identities[0] : null,
      });
    }
    if (req.method === "GET" && u.pathname === "/api/password-hosts")
      return send(
        db
          .prepare("select host, username, port from password_hosts order by rowid")
          .all()
          .map((row) => ({
            ...row,
            ready: hasPassword(row.host, row.username),
          })),
      );
    let body = {};
    if (req.method === "POST") {
      if (req.headers["content-type"] !== "application/json")
        return send("JSON required", 415);
      const chunks = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > 200000) return send("too large", 413);
        chunks.push(part);
      }
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send("请求格式无效", 400);
      }
    }
    if (req.method === "POST") {
      if (body?.purpose !== undefined) {
        if (typeof body.purpose !== "string" || body.purpose.length > 240 ||
            /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(body.purpose)) {
          return send("操作目的须为不超过 240 个字符的单行文本", 400);
        }
        body.purpose = body.purpose.trim();
      }
      const terminalResponse = terminals.route(req.method, u, body);
      if (terminalResponse) return send(await terminalResponse);
    }
    if (req.method === "POST" && u.pathname === "/api/risk-audit") return send(riskAudit.save(body));
    if (req.method === "POST" && u.pathname === "/api/routes") {
      if (body.action !== "test") return send(routes.change(body));
      if (!validHost(body.host) || !activeHost.get(body.host)) return send("请选择已添加的服务器", 400);
      return send(await diagnose(body.host, sshConnection(body.host, body.route)));
    }
    const deleteHost = req.method === "DELETE" && u.pathname.match(/^\/api\/hosts\/([^/]+)$/);
    if (deleteHost || (req.method === "POST" && u.pathname === "/api/hosts")) {
      const { host, action, label } = deleteHost
        ? { host: decodeURIComponent(deleteHost[1]), action: "remove" }
        : body;
      if (
        !validHost(host) ||
        !["add", "rename", "remove", "import"].includes(action)
      )
        return send("服务器操作无效", 400);
      if (action === "remove") routes.checkRemoval(host);
      if (action === "remove" && terminals.hasHost(host))
        return send("这台服务器仍有持久化终端，请先断开对应会话", 409);
      if (
        action === "rename" &&
        (typeof label !== "string" || !label.trim() || label.trim().length > 80)
      )
        return send("请输入 1 至 80 个字符的名称", 400);
      db.exec("BEGIN");
      try {
        let result;
        if (action === "import")
          result = db
            .prepare("INSERT OR IGNORE INTO host_list(host) VALUES (?)")
            .run(host);
        if (action === "add")
          result = db
            .prepare(
              "INSERT INTO host_list(host) VALUES (?) ON CONFLICT(host) DO UPDATE SET removed=0 WHERE removed=1",
            )
            .run(host);
        if (action === "rename")
          result = db
            .prepare("UPDATE host_list SET label=? WHERE host=? AND removed=0")
            .run(label.trim(), host);
        if (action === "remove")
          result = db
            .prepare(
              "UPDATE host_list SET removed=1 WHERE host=? AND removed=0",
            )
            .run(host);
        if (result.changes)
          db.prepare("INSERT INTO host_changes VALUES(?,?,?,?)").run(
            host,
            action,
            action === "rename" ? label.trim() : "",
            Date.now(),
          );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return send(listHosts());
    }
    if (req.method === "POST" && u.pathname === "/api/login") {
      const { host, username, password, port = "" } = body;
      const portText = port === undefined || port === null ? "" : String(port).trim();
      if (
        !validHost(host) ||
        !activeHost.get(host) ||
        typeof username !== "string" ||
        !/^[-a-zA-Z0-9_.@]+$/.test(username) ||
        (portText && (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535)) ||
        typeof password !== "string" ||
        !password.length ||
        /[\x00\r\n]/.test(password)
      ) {
        delete body.password;
        return send("请填写有效的用户名、端口与密码", 400);
      }
      const normalizedPort = portText ? String(Number(portText)) : "";
      const secret = Buffer.from(password, "utf8");
      try {
        runCredentialHelper(["store", accountFor(host, username)], {
          input: secret,
          stdio: ["pipe", "ignore", "pipe"],
        });
      } catch (err) {
        return send(err.message || "无法保存到本机凭据库，请确认系统凭据库可用。", 400);
      } finally {
        secret.fill(0);
        delete body.password;
      }
      savePasswordProfile.run(host, username, normalizedPort);
      return send({
        ready: true,
        authMode: "password",
        host,
        username,
        port: normalizedPort,
      });
    }
    if (req.method === "POST" && u.pathname === "/api/bootstrap-key") {
      const { host, username, password, port = "", identityFile = "" } = body;
      const portText = port === undefined || port === null ? "" : String(port).trim();
      if (
        !validHost(host) ||
        !activeHost.get(host) ||
        typeof username !== "string" ||
        !/^[-a-zA-Z0-9_.@]+$/.test(username) ||
        (portText && (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535)) ||
        typeof identityFile !== "string" ||
        identityFile.length > 4096 ||
        /[\x00\r\n]/.test(identityFile) ||
        typeof password !== "string" ||
        !password.length ||
        /[\x00\r\n]/.test(password)
      ) {
        delete body.password;
        return send("请填写有效的用户名、端口、密码或私钥路径", 400);
      }
      const normalizedPort = portText ? String(Number(portText)) : "";
      const rawPassword = password;
      delete body.password;
      const route = routes.resolve(host);
      const result = await bootstrapPublicKey({
        nativeHelper: helper, routeOpts: route.opts, routeEnv: routeEnv(process.env, route.id),
        root,
        host,
        username,
        port: normalizedPort,
        password: rawPassword,
        identityFile: identityFile.trim(),
      });
      db.exec("BEGIN");
      try {
        saveKeyConfig.run(host, result.username, result.port, result.identityFile);
        db.prepare("DELETE FROM password_hosts WHERE host=?").run(host);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return send({
        bootstrapped: true,
        authMode: "publickey",
        ...result,
      });
    }
    if (req.method === "POST" && u.pathname === "/api/key-config") {
      const { host, username, port, identityFile } = body;
      if (!validHost(host) || !activeHost.get(host)) {
        return send("请选择已添加的服务器", 400);
      }
      if (
        typeof username !== "string" || !/^[-a-zA-Z0-9_.@]{0,255}$/.test(username) ||
        typeof port !== "string" ||
        (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) ||
        typeof identityFile !== "string" || identityFile.length > 4096 ||
        /[\x00\r\n]/.test(identityFile)
      ) {
        return send("请填写有效的用户名、端口或私钥路径", 400);
      }
      const file = identityFile.startsWith("~/") || (windows && identityFile.startsWith("~\\"))
        ? path.join(os.homedir(), identityFile.slice(2))
        : identityFile;
      if (file && (!path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())) {
        return send("请填写存在的本机私钥文件路径", 400);
      }
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM password_hosts WHERE host=?").run(host);
        if (username || port || file) {
          saveKeyConfig.run(host, username, port ? String(Number(port)) : "", file);
        } else {
          db.prepare("DELETE FROM key_hosts WHERE host=?").run(host);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return send({ saved: true, authMode: "publickey" });
    }
    const actor = body.actor === "agent" ? "agent" : "human";
    if (req.method === "POST" && u.pathname === "/api/download-directory")
      return send({directory: await chooseDirectory()});
    const customDownload = u.pathname === "/api/downloads";
    if (req.method === "POST" && (u.pathname === "/api/ops" || customDownload)) {
      const {
        host,
        kind = "exec",
        cmd = "",
        local = "",
        remote: rawRemote = "",
        task = "",
        review = false,
        alias = "", purpose = "", owner = "",
      } = body;
      if (
        !validHost(host) || (customDownload && kind !== "download") ||
        ![alias, owner, purpose].every(s => typeof s === "string" && s.length <= 240 && !/[\x00-\x1f\x7f]/.test(s)) ||
        ![cmd, local, rawRemote, task].every(
          (s) => typeof s === "string" && !s.includes("\0"),
        ) ||
        !["upload", "download", "exec"].includes(kind) ||
        (kind === "exec"
          ? !cmd.trim()
          : kind === "upload" && !local)
      )
        return send("请填写目标与操作内容", 400);
      const id = randomUUID();
      const remote = kind === "exec" ? "" : remotePath(rawRemote);
      const target = customDownload ? downloadTarget({...body, remote}) : null;
      if (target?.confirmation) return send(target, 409);
      createOperation({ id, host, actor, kind, cmd, remote, task,
        agentName: actor === "agent" ? agentLabel(alias, owner) : "", purpose: preview(purpose),
        local: kind === "download" ? target?.local ?? path.join(dir(id), "download") : local,
        downloadPolicy: target?.policy,
        status: review ? "pending" : "queued",
      });
      if (!review) start(get(id));
      return send(get(id), 201);
    }
    const match = u.pathname.match(
      /^\/api\/ops\/([\da-f-]+)(?:\/(approve|cancel|transcript|reveal))?$/,
    );
    if (!match || !get(match[1])) return send("unknown operation", 404);
    const [, id, action] = match,
      op = get(id);
    if (op.kind === "download") op.local = destination(op);
    if (req.method === "POST" && action === "reveal") {
      if (op.kind !== "download" || op.status !== "success") return send("仅可定位成功下载的文件", 409);
      await revealFile(op.local);
      return send({revealed:true});
    }
    if (req.method === "GET" && action === "transcript" && op.kind === "terminal") {
      const file = path.join(dir(id), "output.log");
      const size = fs.statSync(file).size;
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="ssh-session-' + id + '.log"',
        "Content-Length": size,
        "Cache-Control": "no-store",
      });
      if (!size) return res.end();
      pipeline(fs.createReadStream(file, { end: size - 1 }), res, () => {});
      return;
    }
    if (req.method === "GET" && !action) {
      const file = path.join(dir(id), "output.log"),
        offset = Number(u.searchParams.get("offset") || 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        return send("invalid offset", 400);
      const size = fs.statSync(file).size;
      const resultOnly = u.searchParams.get("result") === "1";
      const n = resultOnly ? 0 : Math.min(65536, Math.max(0, size - offset)),
        buf = Buffer.alloc(n);
      const fd = fs.openSync(file, "r");
      const tail = Buffer.alloc(["failed", "unknown"].includes(op.status) ? Math.min(size, 8192) : 0);
      try {
        fs.readSync(fd, buf, 0, n, offset);
        if (tail.length) fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      } finally {
        fs.closeSync(fd);
      }
      const downloadPath = op.kind === "download" && op.status === "success" ? op.local : null;
      return send({
        op,
        summary: summary(op, tail.toString()),
        downloadPath,
        events: resultOnly ? [] : db
          .prepare("SELECT * FROM events WHERE op=? ORDER BY id")
          .all(id),
        output: buf.toString("base64"),
        next: offset + n,
        more: !resultOnly && offset + n < size,
      });
    }
    if (
      req.method === "POST" &&
      action === "approve" &&
      op.status === "pending"
    ) {
      event(id, actor, "approved");
      start(op);
      return send(get(id));
    }
    if (
      req.method === "POST" &&
      action === "cancel" &&
      ["pending", "running"].includes(op.status)
    ) {
      if (op.kind === "terminal") {
        terminals.disconnect(id, actor, body.owner);
        return send(get(id));
      }
      event(id, actor, "cancel requested");
      if (op.status === "pending") finish(id, "cancelled");
      else {
        db.prepare("update ops set status='cancelling' where id=?").run(id);
        jobs.get(id)?.kill();
      }
      return send(get(id));
    }
    send("操作状态已变化", 409);
  } catch (e) {
    send(e.message, e.status || 400);
  }
});
function validHost(host) {
  return typeof host === "string" && /^[\w][\w.@-]*$/.test(host);
}
const activeHost = db.prepare("SELECT 1 FROM host_list WHERE host=? AND removed=0");
const terminalAudit = {
  start(id, host, actor, args, task, agentName, purpose) {
    createOperation({ id, host, actor, kind: "terminal", task, agentName, purpose, status: "running" });
    try {
      fs.writeFileSync(path.join(dir(id), "manifest.json"),
        JSON.stringify({ id, host, kind: "terminal", program: "ssh", args }, null, 2),
        { mode: 0o600 });
    } catch (error) {
      finish(id, "failed");
      throw error;
    }
  },
  annotations(id, start) {
    return db.prepare("SELECT actor, purpose, output_offset, is_input FROM events WHERE op=? AND output_offset>=? ORDER BY id")
      .all(id, start);
  },
  append(id, data) {
    fs.appendFileSync(path.join(dir(id), "output.log"), data);
  },
  task(id, task, message) {
    db.prepare("UPDATE ops SET task=? WHERE id=?").run(task, id);
    event(id, "agent", message);
  },
  rename(id, name, task) {
    db.exec("BEGIN");
    try {
      db.prepare("UPDATE ops SET task=? WHERE id=?").run(task, id);
      event(id, "human", "会话命名为 " + name);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
  event,
  risk: riskAudit.check,
  cancelling(id) {
    db.prepare("update ops set status='cancelling' where id=?").run(id);
  },
  finish,
};
const terminals = attachTerminals(server, origin,
  (host) => validHost(host) && !!activeHost.get(host), sshConnection, terminalAudit);
server.listen(port, "127.0.0.1", () => {
  for (const op of db
    .prepare(
      "select id from ops where status in ('running','queued','cancelling')",
    )
    .all())
    finish(op.id, "unknown");
  console.log("Markov-project-ssh http://127.0.0.1:" + port);
});
