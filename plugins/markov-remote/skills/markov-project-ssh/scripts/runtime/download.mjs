import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export function expandHome(value) {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\")))
    return path.join(os.homedir(), value.slice(2));
  return value;
}

function version(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw Error("不能覆盖文件夹、符号链接或特殊文件");
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs].join("-");
}

export function downloadTarget({directory, remote, name = path.posix.basename(remote),
  conflict = "rename", confirmation}) {
  if (typeof directory !== "string" || /[\0\r\n]/.test(directory) || !path.isAbsolute(expandHome(directory)))
    throw Error("请选择本机文件夹，或输入绝对路径或 ~/ 开头的路径");
  if (typeof name !== "string" || !name.trim() || name === "." || name === ".." ||
      /[\\/\0\r\n]/.test(name) || (process.platform === "win32" && /[:*?"<>|]|[. ]$/.test(name)))
    throw Error("请输入有效的文件名，不要包含路径");
  if (!["rename", "ask", "cancel"].includes(conflict)) throw Error("同名文件处理方式无效");
  const folder = path.resolve(expandHome(directory));
  if (!fs.statSync(folder, {throwIfNoEntry:false})?.isDirectory()) throw Error("本机保存目录不存在或不是文件夹");
  fs.accessSync(folder, fs.constants.W_OK);
  const local = path.join(folder, name);
  if (conflict === "rename") return {local, policy:"rename"};
  const current = version(local);
  if (!current) return {local, policy:"cancel"};
  if (conflict === "cancel") throw Object.assign(Error("同名文件已存在，已取消下载"), {status:409});
  if (confirmation !== current) return {confirmation:current, local};
  return {local, policy:"replace:" + current};
}

function saveNewFile(temp, candidate) {
  try {
    // Link only if the name is still free, even when transfers finish together.
    fs.linkSync(temp, candidate);
  } catch (error) {
    if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(error.code)) throw error;
    // Some removable volumes (e.g. exFAT) have no hard links. Reserve the name first.
    fs.closeSync(fs.openSync(candidate, "wx", 0o600));
    try {
      fs.renameSync(temp, candidate);
    } catch (renameError) {
      fs.rmSync(candidate, {force:true});
      throw renameError;
    }
  }
}

export function publishDownload(temp, file, policy) {
  if (!fs.lstatSync(temp).isFile()) throw Error("下载结果不是普通文件");
  if (policy.startsWith("replace:")) {
    if (version(file) !== policy.slice(8)) throw Error("确认后目标文件已变化，未覆盖，请重新下载");
    fs.renameSync(temp, file);
    return file;
  }
  const {dir, name, ext} = path.parse(file);
  for (let n = 0; n < 10000; n++) {
    const candidate = n ? path.join(dir, name + " (" + n + ")" + ext) : file;
    try {
      saveNewFile(temp, candidate);
      return candidate;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (policy !== "rename") throw Error("同名文件已存在，未覆盖");
    }
  }
  throw Error("同名文件过多，请修改文件名");
}

export async function chooseDirectory() {
  try {
    let result;
    if (process.platform === "darwin") {
      result = await run("/usr/bin/osascript", ["-e", `try
        activate
        return POSIX path of (choose folder with prompt "选择下载保存目录")
      on error number -128
        return ""
      end try`]);
    } else if (process.platform === "win32") {
      result = await run("powershell.exe", ["-NoProfile", "-STA", "-Command",
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8
         Add-Type -AssemblyName System.Windows.Forms
         $dialog = New-Object Windows.Forms.FolderBrowserDialog
         if ($dialog.ShowDialog() -eq 'OK') { $dialog.SelectedPath }`]);
    } else {
      result = await run("zenity", ["--file-selection", "--directory", "--title=选择下载保存目录"]);
    }
    return result.stdout.replace(/\r?\n$/, "");
  } catch (error) {
    if (process.platform === "linux" && error.code === 1) return "";
    throw Error("无法打开系统目录选择器，请手动输入本机路径");
  }
}

export async function revealFile(file) {
  if (!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile()) throw Error("文件已移动或删除");
  if (process.platform === "darwin") await run("/usr/bin/open", ["-R", file]);
  else if (process.platform === "win32") await run("explorer.exe", ["/select,", file]);
  else await run("xdg-open", [path.dirname(file)]);
}
