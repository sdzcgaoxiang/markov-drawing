import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const host = "local-test", remote = "/tmp/报告 1.csv";
let dir, origin, service, env;
before(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "markov-download-")));
  await fs.writeFile(path.join(dir, "scp"), `#!/bin/sh
if [ -f "$MARKOV_SSH_DATA/local-sftp" ]; then
  exec /usr/bin/scp -S "$MARKOV_SSH_DATA/local-sftp" "$@"
fi
for arg do src=$dest; dest=$arg; done
printf '%s' "$src" > "$dest"
case "$src" in
  *fail) exit 1;;
  *slow) exec sleep 10;;
esac
`, {mode: 0o700});
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  origin = "http://127.0.0.1:" + port;
  env = {...process.env, PATH: dir + path.delimiter + process.env.PATH,
    MARKOV_SSH_PORT: String(port), MARKOV_SSH_DATA: path.join(dir, "audit"),
    MARKOV_SSH_REVIEW: "0", MARKOV_SSH_KEYCHAIN_HELPER: "/usr/bin/false"};
  service = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("../", import.meta.url), env, stdio: ["ignore", "pipe", "inherit"],
  });
  await once(service.stdout, "data");
});
after(async () => {
  if (service?.kill()) await once(service, "exit");
  if (dir) await fs.rm(dir, {recursive:true, force:true});
});
async function post(route, body = {}, expected = 200) {
  const response = await fetch(origin + "/api/" + route, {
    method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
const download = (options, expected = 201) =>
  post("downloads", {host, remote, kind:"download", directory:dir, ...options}, expected);
async function done({id}, status = "success") {
  for (let i = 0; i < 150; i++) {
    const {op, output} = await (await fetch(origin + "/api/ops/" + id)).json();
    if (!["running", "cancelling", "queued"].includes(op.status)) {
      assert.equal(op.status, status, Buffer.from(output, "base64").toString());
      return op;
    }
    await delay(20);
  }
  assert.fail("download timed out");
}
async function cli(...args) {
  const script = fileURLToPath(new URL("../manage.mjs", import.meta.url));
  return JSON.parse((await promisify(execFile)(process.execPath,
    [script, "download", host, remote, ...args], {cwd:dir, env})).stdout);
}

test("CLI keeps legacy destination, supports --dir and --output relative to caller", async () => {
  const legacy = await done(await cli());
  assert.equal(await fs.readFile(path.join(dir, "audit", "runs", legacy.id, "download"), "utf8"), host+":"+remote);
  const folder = await done(await cli("--dir", "."));
  assert.equal(folder.local, path.join(dir, "报告 1.csv"));
  const file = await done(await cli("--output", "手动 改名.csv"));
  assert.equal(file.local, path.join(dir, "手动 改名.csv"));
  assert.equal(await fs.readFile(file.local, "utf8"), host+":"+remote);
  await assert.rejects(cli("--dir", dir, "--output", "a"), /用法/);
  await assert.rejects(cli("--output", dir + "/"), /文件名/);
});
test("legacy upload value never becomes a download destination", async () => {
  const local = path.join(dir, "upload");
  await fs.writeFile(local, "original");
  await done(await post("ops", {host, remote, local, kind:"download"}, 201));
  assert.equal(await fs.readFile(local, "utf8"), "original");
});
test("concurrent downloads keep both files and record final names", async () => {
  const pair = await Promise.all([1,2].map(async () => done(await download({name:"same.csv"}))));
  assert.deepEqual(pair.map(o => path.basename(o.local)).sort(), ["same (1).csv","same.csv"]);
  for (const op of pair) {
    const manifest = JSON.parse(await fs.readFile(path.join(dir,"audit","runs",op.id,"manifest.json")));
    assert.equal(manifest.download, op.local);
    assert.equal(await fs.readFile(op.local, "utf8"), host+":"+remote);
  }
});
test("ask before replacing, recheck after approval, refuse traversal or missing directory", async () => {
  const name = "exists.txt", target = path.join(dir, name);
  await fs.writeFile(target, "original");
  await download({name, conflict:"cancel"}, 409);
  const ask = {name, conflict:"ask"};
  const {confirmation} = await download(ask, 409);
  assert.ok(confirmation);
  const pending = await download({...ask, confirmation, review:true});
  assert.equal(pending.status, "pending");
  await fs.writeFile(target, "changed");
  await done(await post("ops/"+pending.id+"/approve"), "failed");
  assert.equal(await fs.readFile(target, "utf8"), "changed");
  const next = await download(ask, 409);
  await done(await download({...ask, confirmation:next.confirmation}));
  assert.equal(await fs.readFile(target, "utf8"), host+":"+remote);
  for (const name of ["../file", "..", "a/b", " ", "a\\b"]) await download({name}, 400);
  await download({directory:path.join(dir,"absent")}, 400);
  await download({directory:target}, 400);
  await download({conflict:"overwrite"}, 400);
  await post("ops/"+pending.id+"/reveal", {}, 409);
});
test("failed and cancelled downloads leave no partial files", async () => {
  await done(await download({remote:"/fail"}), "failed");
  const op = await download({remote:"/slow"});
  await post("ops/"+op.id+"/cancel");
  await done(op, "unknown");
  assert.deepEqual((await fs.readdir(dir)).filter(f=>f.endsWith(".part") || ["fail","slow"].includes(f)), []);
});

test("macOS scp transfers a binary file via a local SFTP subprocess without SSH", {
  skip: process.platform !== "darwin",
}, async t => {
  const transport = path.join(env.MARKOV_SSH_DATA, "local-sftp");
  await fs.writeFile(transport, "#!/bin/sh\nexec /usr/libexec/sftp-server\n", {mode: 0o700});
  t.after(() => fs.unlink(transport));
  const remote = path.join(dir, "远端 文件.bin");
  const data = Buffer.from([0, 1, 2, 3, 255, 0, 9]);
  await fs.writeFile(remote, data);
  const op = await done(await download({remote, name: "本地 文件.bin"}));
  assert.deepEqual(await fs.readFile(op.local), data);
});

test("volumes without hard links preserve existing files", async t => {
  const {default: syncFs} = await import("node:fs");
  const {publishDownload} = await import("../download.mjs");
  const temp = path.join(dir, "volume.part");
  const target = path.join(dir, "volume.txt");
  await fs.writeFile(temp, "new");
  await fs.writeFile(target, "old");
  t.mock.method(syncFs, "linkSync", () => {
    throw Object.assign(Error("No hard links"), {code: "ENOTSUP"});
  });
  const saved = publishDownload(temp, target, "rename");
  assert.equal(await fs.readFile(saved, "utf8"), "new");
  assert.equal(await fs.readFile(target, "utf8"), "old");
});
