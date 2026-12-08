import fs from "node:fs";

if (process.platform === "darwin") {
  // node-pty 1.1.0 can ship its macOS helper without the owner execute bit.
  const base = new URL("./node_modules/node-pty/", import.meta.url);
  for (const dir of ["prebuilds/darwin-" + process.arch, "build/Release"]) {
    const helper = new URL(dir + "/spawn-helper", base);
    if (!fs.existsSync(helper)) continue;
    const mode = fs.statSync(helper).mode;
    if (!(mode & 0o100)) fs.chmodSync(helper, mode | 0o100);
  }
}
