import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const askpassScript = fileURLToPath(new URL("askpass-once.mjs", import.meta.url));
const windows = process.platform === "win32";
const PUBKEY_RE =
  /^(?:ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-nistp(?:256|384|521)|sk-[\w@.-]+)\s+[A-Za-z0-9+/=]+(?:\s+[^\r\n]*)?$/;

function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}

function safeHostSlug(host) {
  const slug = host
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[._-]+/, "");
  return slug || "host";
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function spawnAsync(command, args, { env, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

function ensureAskpassProgram(root, nativeHelper) {
  if (windows && nativeHelper) {
    return nativeHelper;
  }
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const wrapper = path.join(binDir, "markov-ssh-askpass");
  const content =
    "#!/bin/sh\n" +
    `exec ${shellQuote(process.execPath)} ${shellQuote(askpassScript)} "$@"\n`;
  if (!fs.existsSync(wrapper) || fs.readFileSync(wrapper, "utf8") !== content) {
    fs.writeFileSync(wrapper, content, { mode: 0o700 });
  }
  fs.chmodSync(wrapper, 0o700);
  return wrapper;
}

async function restrictKeyPermissions(keyPath, pubPath) {
  if (!windows) {
    fs.chmodSync(keyPath, 0o600);
    if (fs.existsSync(pubPath)) fs.chmodSync(pubPath, 0o644);
    return;
  }
  const account = process.env.USERNAME || os.userInfo().username;
  if (!account) return;
  try {
    await execFileAsync("icacls", [
      keyPath,
      "/inheritance:r",
      "/grant:r",
      `${account}:(F)`,
    ]);
  } catch {
    // Non-fatal fallback if icacls is unavailable or customized ACLs are already valid.
  }
}

async function startOneShotAskpassServer(secretBuffer) {
  const token = randomBytes(24).toString("hex");
  const expected = Buffer.from(token, "utf8");
  let consumed = false;
  let closed = false;

  const server = net.createServer((socket) => {
    const remote = socket.remoteAddress || "";
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) {
      socket.destroy();
      return;
    }
    socket.setTimeout(3000);
    const chunks = [];
    let size = 0;
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > 256) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const newline = text.indexOf("\n");
      if (newline === -1) return;
      const candidate = Buffer.from(text.slice(0, newline).trim(), "utf8");
      const valid =
        !consumed &&
        candidate.length === expected.length &&
        timingSafeEqual(candidate, expected);
      if (!valid) {
        socket.end();
        return;
      }
      consumed = true;
      const copy = Buffer.from(secretBuffer);
      secretBuffer.fill(0);
      socket.end(copy, () => {
        copy.fill(0);
        close();
      });
    });
    socket.on("timeout", () => socket.destroy());
    socket.on("error", () => {});
  });

  function close() {
    if (closed) return;
    closed = true;
    secretBuffer.fill(0);
    try {
      server.close();
    } catch {}
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  return {
    port: address.port,
    token,
    close,
  };
}

function resolveIdentityPath(identityFile) {
  if (!identityFile) return "";
  const relativeToHome =
    identityFile.startsWith("~/") || (windows && identityFile.startsWith("~\\"));
  return relativeToHome
    ? path.join(os.homedir(), identityFile.slice(2))
    : identityFile;
}

async function prepareKeyPair({ root, host, username, identityFile }) {
  const custom = resolveIdentityPath(identityFile);
  if (custom) {
    if (!path.isAbsolute(custom) || !fs.statSync(custom, { throwIfNoEntry: false })?.isFile()) {
      throw Object.assign(Error("请填写存在的本机私钥文件路径"), { status: 400 });
    }
    let publicKey = "";
    const pubPath = custom + ".pub";
    if (fs.statSync(pubPath, { throwIfNoEntry: false })?.isFile()) {
      publicKey = fs.readFileSync(pubPath, "utf8").trim();
    } else {
      try {
        const result = await execFileAsync("ssh-keygen", ["-y", "-f", custom], {
          encoding: "utf8",
          timeout: 5000,
          env: { ...process.env, SSH_ASKPASS_REQUIRE: "never" },
        });
        publicKey = result.stdout.trim();
      } catch {
        throw Object.assign(
          Error("无法从指定私钥读取公钥（如私钥设有口令，请留空以自动生成免密专用密钥）"),
          { status: 400 },
        );
      }
    }
    const line = publicKey.split(/\r?\n/)[0]?.trim() || "";
    if (!PUBKEY_RE.test(line)) {
      throw Object.assign(Error("私钥对应的公钥格式无效"), { status: 400 });
    }
    return { keyPath: custom, publicKey: line, generated: false };
  }

  const keysDir = path.join(root, "keys");
  fs.mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  if (!windows) fs.chmodSync(keysDir, 0o700);
  const keyPath = path.join(keysDir, safeHostSlug(host) + "_id_ed25519");
  const pubPath = keyPath + ".pub";
  let generated = false;
  if (!fs.statSync(keyPath, { throwIfNoEntry: false })?.isFile()) {
    await execFileAsync(
      "ssh-keygen",
      ["-q", "-t", "ed25519", "-N", "", "-C", `markov-project-ssh:${username}@${host}`, "-f", keyPath],
      { encoding: "utf8", timeout: 10000 },
    );
    generated = true;
  }
  await restrictKeyPermissions(keyPath, pubPath);
  let publicKey = "";
  if (fs.statSync(pubPath, { throwIfNoEntry: false })?.isFile()) {
    publicKey = fs.readFileSync(pubPath, "utf8").trim();
  } else {
    const result = await execFileAsync("ssh-keygen", ["-y", "-f", keyPath], {
      encoding: "utf8",
      timeout: 5000,
    });
    publicKey = result.stdout.trim();
    fs.writeFileSync(pubPath, publicKey + "\n", { mode: 0o644 });
  }
  const line = publicKey.split(/\r?\n/)[0]?.trim() || "";
  if (!PUBKEY_RE.test(line)) {
    throw Object.assign(Error("自动生成的公钥格式无效"), { status: 500 });
  }
  return { keyPath, publicKey: line, generated };
}

function buildInstallCommand(publicKey) {
  const quoted = shellQuote(publicKey);
  return [
    "umask 077",
    "mkdir -p ~/.ssh",
    "chmod 700 ~/.ssh",
    "touch ~/.ssh/authorized_keys",
    "chmod 600 ~/.ssh/authorized_keys",
    `k=${quoted}`,
    '(grep -qxF -- "$k" ~/.ssh/authorized_keys || { [ ! -s ~/.ssh/authorized_keys ] || [ "$(tail -c 1 ~/.ssh/authorized_keys | wc -l)" -gt 0 ] || printf "\\n" >> ~/.ssh/authorized_keys; printf "%s\\n" "$k" >> ~/.ssh/authorized_keys; })',
  ].join(" && ");
}

function summarizeSshError(stderr, timedOut) {
  if (timedOut) return "连接超时";
  const lines = String(stderr || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Warning: Permanently added /i.test(line));
  return lines.slice(-2).join(" / ");
}

export async function bootstrapPublicKey({
  root,
  nativeHelper = "", routeOpts = [], routeEnv = process.env,
  host,
  username,
  port = "",
  password,
  identityFile = "",
}) {
  const secret = Buffer.from(password, "utf8");
  let askpassServer = null;
  let generatedKeyPath = null;
  try {
    const { keyPath, publicKey, generated } = await prepareKeyPair({
      root,
      host,
      username,
      identityFile,
    });
    if (generated) generatedKeyPath = keyPath;
    const askpassProgram = ensureAskpassProgram(root, nativeHelper);
    askpassServer = await startOneShotAskpassServer(secret);

    const passwordArgs = [
      ...routeOpts,
      "-o", "BatchMode=no",
      "-o", "PreferredAuthentications=password,keyboard-interactive",
      "-o", "PubkeyAuthentication=no",
      "-o", "NumberOfPasswordPrompts=1",
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ConnectTimeout=8",
      "-o", "User=" + username,
    ];
    if (port) passwordArgs.push("-o", "Port=" + port);
    passwordArgs.push(host, buildInstallCommand(publicKey));

    const install = await spawnAsync("ssh", passwordArgs, {
      env: {
        ...routeEnv,
        SSH_ASKPASS_REQUIRE: "force",
        SSH_ASKPASS: askpassProgram,
        MARKOV_SSH_ASKPASS_PORT: String(askpassServer.port),
        MARKOV_SSH_ASKPASS_TOKEN: askpassServer.token,
      },
      timeoutMs: 20000,
    });
    askpassServer.close();
    askpassServer = null;

    if (install.timedOut || install.code !== 0) {
      const detail = summarizeSshError(install.stderr, install.timedOut);
      throw Object.assign(
        Error("首次密码登录写入公钥失败" + (detail ? "：" + detail : "")),
        { status: 400 },
      );
    }

    const verifyArgs = [
      ...routeOpts,
      "-o", "BatchMode=yes",
      "-o", "PreferredAuthentications=publickey",
      "-o", "IdentitiesOnly=yes",
      "-i", keyPath,
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ConnectTimeout=8",
      "-o", "User=" + username,
    ];
    if (port) verifyArgs.push("-o", "Port=" + port);
    verifyArgs.push(host, "printf markov-key-ok");

    const verify = await spawnAsync("ssh", verifyArgs, {
      env: routeEnv,
      timeoutMs: 15000,
    });
    if (verify.timedOut || verify.code !== 0 || !verify.stdout.includes("markov-key-ok")) {
      const detail = summarizeSshError(verify.stderr, verify.timedOut);
      throw Object.assign(
        Error(
          "公钥已写入远端 authorized_keys，但公钥免密验证失败" +
            (detail ? "（" + detail + "）" : "") +
            "；请检查远端 sshd 是否启用 PubkeyAuthentication 或 ~/.ssh 权限，如需临时走密码可改用「密码登录配置」",
        ),
        { status: 400 },
      );
    }

    generatedKeyPath = null;
    return {
      host,
      username,
      port,
      identityFile: keyPath,
      generated,
    };
  } finally {
    secret.fill(0);
    askpassServer?.close();
    if (generatedKeyPath) {
      try {
        fs.rmSync(generatedKeyPath, { force: true });
        fs.rmSync(generatedKeyPath + ".pub", { force: true });
      } catch {}
    }
  }
}
