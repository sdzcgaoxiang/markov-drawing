// OpenSSH ProxyCommand. Only SSH bytes may be written to stdout.
import net from "node:net";
import tls from "node:tls";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { SocksClient } from "socks";
import ntlm from "@node-ntlm/core";

const [encoded, host, portText] = process.argv.slice(2);
const proxy = JSON.parse(Buffer.from(encoded, "base64url"));
const port = Number(portText);
const destination = (net.isIPv6(host) ? "[" + host + "]" : host) + ":" + port;
function stage(message) {
  if (process.env.MARKOV_SSH_DIAG === "1") console.error("MARKOV_ROUTE " + message);
}
function fail(message) {
  console.error("Markov SSH: " + message);
  process.exit(1);
}
if ((!net.isIP(host) && !/^[\w.-]{1,253}$/.test(host)) || !Number.isInteger(port) || port < 1 || port > 65535)
  fail("SSH 目标地址或端口无效");

function readPassword() {
  if (!proxy.secret) return "";
  const env = {
    ...process.env,
    MARKOV_SSH_KEYCHAIN_ACCOUNT: proxy.secret,
    MARKOV_SSH_CRED_DIR: proxy.credentialDir,
  };
  const cmd = process.platform === "win32" && /\.cmd$/i.test(proxy.helper);
  try {
    const buf = execFileSync(
      cmd ? "cmd.exe" : proxy.helper,
      cmd ? ["/c", proxy.helper, "password:"] : ["password:"],
      { env, timeout: 8000, stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      return buf.toString().replace(/\r?\n$/, "");
    } finally {
      buf.fill(0);
    }
  } catch {
    fail("代理凭据不可用，请重新保存密码");
  }
}

async function connect() {
  const options = { host: proxy.address, port: proxy.port };
  const secure = proxy.type === "https";
  const socket = secure
    ? tls.connect({
        ...options,
        rejectUnauthorized: true,
        servername: net.isIP(proxy.address) ? undefined : proxy.address,
      })
    : net.connect(options);
  socket.on("error", () =>
    fail(secure ? "HTTPS 代理连接失败，请检查地址和证书" : "无法连接代理或代理已断开"),
  );
  await once(socket, secure ? "secureConnect" : "connect");
  stage(secure ? "HTTPS 代理证书验证通过" : "已连接代理");
  return socket;
}

// The SSH banner may arrive in the same packet as the HTTP response.
async function request(socket, authorization = "") {
  socket.write(
    [
      "CONNECT " + destination + " HTTP/1.1",
      "Host: " + destination,
      "Proxy-Connection: Keep-Alive",
      ...(authorization ? ["Proxy-Authorization: " + authorization] : []),
      "",
      "",
    ].join("\r\n"),
  );
  let data = Buffer.alloc(0);
  for (;;) {
    const chunk = socket.read();
    if (chunk === null) {
      if (socket.readableEnded || socket.destroyed) fail("代理提前关闭连接");
      await once(socket, "readable");
      continue;
    }
    data = Buffer.concat([data, chunk]);
    const end = data.indexOf("\r\n\r\n");
    if (end > 32768 || (end < 0 && data.length > 32768)) fail("代理响应头过长");
    if (end < 0) continue;
    const header = data.toString("latin1", 0, end);
    const status = Number(/^HTTP\/1\.[01] (\d{3})\b/.exec(header)?.[1]);
    if (!status) fail("未收到有效 HTTP 响应，请检查代理类型");
    socket.unshift(data.subarray(end + 4));
    if (status >= 200 && status < 300) return null;
    if (status !== 407) fail("代理未能建立目标隧道，HTTP " + status + "，请检查目标端口和访问权限");
    const schemes = [...header.matchAll(/^Proxy-Authenticate:\s*([^\r\n]+)/gim)].map((m) => m[1]).join(", ");
    return { header, schemes };
  }
}

async function httpTunnel(socket) {
  const challenge = await request(socket);
  if (!challenge) return socket;
  const offers = challenge.schemes;
  const hasNTLM = /(?:^|,)\s*NTLM\b/i.test(offers);
  const hasBasic = /(?:^|,)\s*Basic\b/i.test(offers);
  if (!proxy.secret) fail("HTTP 407，代理需要认证，请填写代理账号和密码");
  const method = proxy.auth === "auto" ? (hasNTLM ? "ntlm" : "basic") : proxy.auth;
  if ((method === "basic" && !hasBasic) || (method === "ntlm" && !hasNTLM))
    fail("HTTP 407，认证方式不匹配，当前支持 Basic 或 NTLM");
  socket.destroy();
  const password = readPassword();
  socket = await connect();
  let auth;
  if (method === "basic") {
    auth = "Basic " + Buffer.from(proxy.username + ":" + password).toString("base64");
  } else {
    const parts = proxy.username.split("\\");
    const options = {
      domain: parts.length > 1 ? parts.shift() : "",
      username: parts.join("\\"),
      workstation: "",
      password,
    };
    const next = await request(socket, ntlm.createType1Message(options));
    if (!next) return socket;
    // NTLM requires the challenge and response on the same TCP connection.
    const size = Number(/^Content-Length:\s*(\d+)/im.exec(next.header)?.[1] || 0);
    if (size > 65536 || /^Transfer-Encoding:|^(?:Proxy-)?Connection:\s*close/im.test(next.header))
      fail("NTLM 代理未提供可复用的连接");
    while (size && !socket.read(size)) {
      if (socket.readableEnded || socket.destroyed) fail("NTLM 代理中断连接");
      await once(socket, "readable");
    }
    const token = /(?:^|,)\s*NTLM\s+([\w+/=]+)/i.exec(next.schemes)?.[1];
    if (!token) fail("NTLM 代理未返回认证质询");
    const msg = ntlm.parseType2Message("NTLM " + token);
    if (!msg.targetInfo?.length || !(msg.negotiateFlags & 0x80000)) fail("代理未提供 NTLMv2 支持");
    auth = ntlm.createType3Message(msg, options);
  }
  if (await request(socket, auth)) fail("HTTP 407，代理认证失败，请检查账号与密码");
  stage(method.toUpperCase() + " 代理认证通过");
  return socket;
}

async function tunnel() {
  const socket = await connect();
  if (proxy.type !== "socks5") return httpTunnel(socket);
  try {
    const result = await SocksClient.createConnection({
      command: "connect",
      existing_socket: socket,
      timeout: 8000,
      proxy: {
        host: proxy.address,
        port: proxy.port,
        type: 5,
        userId: proxy.username,
        password: readPassword(),
      },
      destination: { host, port },
    });
    return result.socket;
  } catch {
    fail("SOCKS5 认证或目标连接失败，请检查账号与目标地址");
  }
}

if (proxy.type === "jump") {
  // Never let the jump host consume the target's one-shot password.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(SSH_ASKPASS|MARKOV_SSH_ASKPASS|MARKOV_SSH_KEYCHAIN)/.test(key),
    ),
  );
  if (proxy.account)
    Object.assign(env, {
      SSH_ASKPASS_REQUIRE: "force",
      SSH_ASKPASS: proxy.askpass,
      MARKOV_SSH_KEYCHAIN_ACCOUNT: proxy.account,
      MARKOV_SSH_CRED_DIR: proxy.credentialDir,
    });
  const child = spawn("ssh", [...proxy.opts, "-W", destination, proxy.host], { env, stdio: "inherit" });
  child.on("error", () => fail("无法启动跳板机 SSH"));
  child.on("close", (code) => {
    if (code !== 0) fail("跳板机登录或转发失败");
  });
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, () => child.kill());
} else {
  const timer = setTimeout(() => fail("代理连接超时"), 12000);
  const socket = await tunnel().catch(() => fail("代理协议或认证响应无效"));
  clearTimeout(timer);
  stage("代理已建立目标隧道");
  process.stdout.on("error", () => socket.destroy());
  socket.on("close", () => process.stdin.destroy());
  process.stdin.pipe(socket).pipe(process.stdout);
}
