import path from "node:path";

export function remotePath(value) {
  if (typeof value !== "string" || !value.startsWith("/") ||
      /^\/+[a-z]:/i.test(value) || /[\\\x00-\x1f\x7f]/.test(value)) {
    throw Error("远端路径必须是 POSIX 绝对路径，例如 /mnt/data/report.csv。若出现 Windows 盘符，可能是 Git Bash 改写了参数。请使用 PowerShell，或在 Git Bash 单次命令前加 MSYS_NO_PATHCONV=1。");
  }
  // Resolving .. locally can silently change the target across remote symlinks.
  if (value.split("/").includes("..")) throw Error("远端路径不能包含 ..，请先确认目标的完整绝对路径");
  return path.posix.normalize(value.endsWith("/.") ? value + "/" : value);
}

export function inProgress(op) {
  return ["queued", "running", "cancelling"].includes(op.status);
}

export function summary(op, log = "") {
  const label = { exec: "命令执行", upload: "上传", download: "下载", terminal: "终端会话" }[op.kind] || "操作";
  if (op.status === "success") return label + "成功";
  if (op.status === "cancelled") return label + "已取消";
  if (op.status === "pending") return label + "等待网页审批，尚未执行";
  if (inProgress(op)) return label + (op.status === "cancelling" ? "正在取消" : "已提交，尚未完成");
  const uncertain = op.status === "unknown";
  const reasons = [];
  if (op.kind === "download" || op.kind === "upload" || op.code === 255) {
    if (/permission denied|authentication failed/i.test(log)) {
      reasons.push("访问被拒绝，请检查登录凭据和文件权限");
    } else if (/could not resolve hostname|connection refused|connection timed out|no route to host/i.test(log)) {
      reasons.push("无法连接 SSH 主机，请检查地址、端口和网络");
    } else if (/no such file or directory/i.test(log) && op.kind !== "exec") {
      const local = /(?:stat|open) local|local file/i.test(log);
      reasons.push(local ? "本地文件或目录不存在" :
        op.kind === "download" ? "找不到远端文件或目录，请核对远端路径" : "找不到文件或目录，请核对本地文件及远端目录");
    } else if (/not a regular file|is a directory/i.test(log)) {
      reasons.push("仅支持传输单个普通文件");
    } else if (/no space left on device/i.test(log)) {
      reasons.push("磁盘空间不足");
    } else if (/spawn (scp|ssh) ENOENT/i.test(log)) {
      reasons.push("本机找不到 OpenSSH 客户端");
    } else if (/未生成本地下载文件/.test(log)) {
      reasons.push("未生成本地下载文件");
    }
  }
  if (op.code != null) reasons.push("退出码 " + op.code);
  if (uncertain) reasons.push("请核实远端状态后再决定是否重试");
  return label + (uncertain ? "结果未知" : "失败") + "：" + (reasons.join("，") || "请查看操作日志");
}
