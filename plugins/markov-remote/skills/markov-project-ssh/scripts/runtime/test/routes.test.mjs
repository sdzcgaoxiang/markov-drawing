import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { generateNegotiateResponse } from "@node-ntlm/core/testing/index.js";
import { createRoutes, routeEnv, diagnose, parseSystemProxies } from "../routes.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE host_list(host TEXT PRIMARY KEY,removed INTEGER DEFAULT 0); INSERT INTO host_list(host) VALUES ('legacy')",
  );
  const credentials = new Map();
  const cfg = {
    helper: "/bin/echo",
    credentialDir: "/tmp",
    credential([cmd, account], options) {
      if (cmd === "delete") credentials.delete(account);
      else credentials.set(account, options.input.toString());
    },
    jumpLogin: () => ({ opts: ["-i", "/tmp/sample key"], env: {} }),
  };
  const routes = createRoutes(db, cfg);
  db.exec("INSERT INTO host_list(host) VALUES ('target'),('gateway')");
  return { db, credentials, ...routes, reload: () => createRoutes(db, cfg) };
}

test("old hosts keep SSH settings, new hosts inherit, direct overrides SSH multiplexing and proxies", (t) => {
  const r = fixture(t);
  r.change({ action: "set", route: "direct" });
  assert.deepEqual(r.resolve("legacy").opts, []);
  assert.equal(r.reload().resolve("target").id, "direct");
  const opts = r.resolve("target").opts;
  for (const line of ["ProxyJump gateway", "ProxyCommand false"]) {
    const config = execFileSync("ssh", ["-T", "-G", "-F", "/dev/stdin", ...opts, "target"], {
      input: "Host *\n " + line + "\n ControlPath /tmp/unwanted\n",
      encoding: "utf8",
    });
    assert.doesNotMatch(config, /^(proxyjump|proxycommand|controlpath) (?!none)/im);
  }
  assert.deepEqual(routeEnv({ https_proxy: "proxy", ALL_PROXY: "other", PATH: "ok" }, "direct"), {
    PATH: "ok",
  });
  assert.throws(() => r.resolve("target", "missing"), /不存在/);
  const jump = r.change({ action: "save", name: "Gateway", type: "jump", address: "gateway" });
  assert.throws(() => r.resolve("gateway", jump.id), /相同/);
  r.change({ action: "set", host: "gateway", route: "global" });
  assert.throws(() => r.change({ action: "set", route: jump.id }), /通过自身/);
  assert.throws(() => r.checkRemoval("gateway"), /跳板/);
  assert.match(r.resolve("target", jump.id).opts.at(-1), /ProxyCommand=/);
});

test("credentials stay outside SQLite, argv and API, and cannot follow an edited endpoint", (t) => {
  const r = fixture(t);
  const p = {
    action: "save",
    name: "Corporate",
    type: "https",
    address: "proxy.invalid",
    port: 8080,
    username: "user",
  };
  const saved = r.change({ ...p, password: "secret-for-test" });
  const { id } = saved;
  r.change({ action: "set", host: "target", route: id });
  const first = r.resolve("target");
  assert.equal(r.credentials.size, 1);
  assert.doesNotMatch(
    JSON.stringify([saved, first, r.db.prepare("SELECT * FROM proxies").all()]),
    /secret-for-test/,
  );
  assert.throws(() => r.change({ ...p, id, address: "other.invalid" }), /重新输入/);
  assert.throws(() => r.change({ ...p, id, address: "a;command" }), /地址/);
  r.change({ ...p, id, name: "office" });
  assert.notEqual(r.resolve("target").key, first.key);
  assert.throws(() => r.change({ action: "delete", id }), /引用/);
  r.change({ action: "set", host: "target", route: "global" });
  r.change({ action: "delete", id });
  assert.equal(r.credentials.size, 0);
});

async function listen(t, handler) {
  const server = net
    .createServer((socket) => {
      socket.on("error", () => {});
      handler(socket);
    })
    .listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server.address().port;
}

async function bridge(t, type, port, auth = "auto", username = "") {
  const r = fixture(t);
  const { id } = r.change({
    action: "save",
    type,
    name: "Proxy",
    address: "127.0.0.1",
    port,
    auth,
    username,
    password: username ? "fixture" : "",
  });
  const cmd = r
    .resolve("target", id)
    .opts.at(-1)
    .slice("ProxyCommand=".length)
    .replace("%h", "host.invalid")
    .replace("%p", "2222");
  const proc = spawn("/bin/sh", ["-c", cmd], {
    timeout: 4000,
    env: { ...process.env, MARKOV_SSH_DIAG: "1" },
  });
  const chunks = [];
  let logs = "";
  proc.stdout.on("data", (data) => chunks.push(data));
  proc.stderr.on("data", (data) => {
    logs += data;
  });
  proc.stdin.on("error", () => {});
  proc.stdin.end(Buffer.from([0, 255, 254, 42]));
  const [code] = await once(proc, "close");
  return { code, logs, bytes: Buffer.concat(chunks) };
}

for (const method of ["none", "basic", "ntlm"]) {
  test("HTTP CONNECT " + method + " preserves the banner and binary SSH data", async (t) => {
    let complete = false;
    const port = await listen(t, (socket) => {
      let pending = "",
        ntlmStarted = false;
      function receive(chunk) {
        pending += chunk.toString();
        if (!pending.includes("\r\n\r\n")) return;
        assert.match(pending, /^CONNECT host\.invalid:2222 HTTP\/1.1/);
        const auth = /Proxy-Authorization: (.+)\r/.exec(pending)?.[1];
        pending = "";
        if (method !== "none" && !auth) {
          return socket.end(
            "HTTP/1.1 407 Required\r\nProxy-Authenticate: " +
              (method === "ntlm" ? "Negotiate, NTLM, Basic" : "Basic") +
              "\r\nContent-Length: 0\r\n\r\n",
          );
        }
        if (method === "ntlm" && !ntlmStarted) {
          ntlmStarted = true;
          return socket.write(
            "HTTP/1.1 407 Required\r\nProxy-Authenticate: " +
              generateNegotiateResponse(auth) +
              "\r\nContent-Length: 3\r\n\r\nabc",
          );
        }
        if (method === "ntlm") assert.equal(Buffer.from(auth.slice(5), "base64").readUInt32LE(8), 3);
        if (method === "basic")
          assert.equal(auth, "Basic " + Buffer.from("user:password:").toString("base64"));
        complete = true;
        socket.off("data", receive);
        socket.write("HTTP/1.1 200 OK\r\n\r\nSSH-2.0-test\r\n");
        socket.pipe(socket);
      }
      socket.on("data", receive);
    });
    const result = await bridge(t, "http", port, "auto", method === "none" ? "" : "user");
    assert.equal(result.code, 0, result.logs);
    assert.ok(complete);
    assert.deepEqual(
      result.bytes,
      Buffer.concat([Buffer.from("SSH-2.0-test\r\n"), Buffer.from([0, 255, 254, 42])]),
    );
    assert.doesNotMatch(result.logs, /password:|Proxy-Authorization/);
  });
}

test("SOCKS5 sends DNS name to the proxy and relays binary data", async (t) => {
  const port = await listen(t, (socket) => {
    socket.once("data", (hello) => {
      assert.equal(hello[0], 5);
      socket.write(Buffer.from([5, 0]));
      socket.once("data", (request) => {
        assert.equal(request[3], 3);
        assert.equal(request.subarray(5, -2).toString(), "host.invalid");
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 22]));
        socket.pipe(socket);
      });
    });
  });
  const result = await bridge(t, "socks5", port);
  assert.equal(result.code, 0, result.logs);
  assert.deepEqual(result.bytes, Buffer.from([0, 255, 254, 42]));
});

test("real OpenSSH diagnostics report HTTP 403 with no direct fallback", async (t) => {
  let direct = 0;
  const target = await listen(t, (socket) => {
    direct++;
    socket.end();
  });
  const port = await listen(t, (socket) =>
    socket.once("data", () => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")),
  );
  const r = fixture(t);
  const { id } = r.change({ action: "save", type: "http", name: "Blocked", address: "127.0.0.1", port });
  const route = r.resolve("target", id);
  const result = await diagnose("127.0.0.1", {
    route,
    env: process.env,
    opts: ["-F", "/dev/null", "-p", String(target), ...route.opts],
  });
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result.stages), /HTTP 403/);
  assert.equal(direct, 0);
});

test("macOS proxy import reads only enabled static endpoints and deduplicates HTTP CONNECT", () => {
  const sample = [
    "HTTPEnable : 1",
    "HTTPProxy : proxy.invalid",
    "HTTPPort : 8080",
    "HTTPSEnable : 1",
    "HTTPSProxy : proxy.invalid",
    "HTTPSPort : 8080",
    "SOCKSEnable : 0",
    "SOCKSProxy : localhost",
    "SOCKSPort : 1080",
    "ProxyAutoConfigURLString : https://example.invalid/test.pac",
  ].join("\n");
  const list = parseSystemProxies(sample);
  assert.deepEqual(list, [{ name: "系统 HTTP 代理", address: "proxy.invalid", port: 8080, type: "http" }]);
  assert.equal(parseSystemProxies(sample.replace("SOCKSEnable : 0", "SOCKSEnable : 1"))[1].type, "socks5");
});
