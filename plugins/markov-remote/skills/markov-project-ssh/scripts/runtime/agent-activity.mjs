// Intentionally separate the panel preview from the full local audit record.
export function preview(value) {
  const text = String(value || "")
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim();
  if (
    /(?:pass(?:word|wd)?|secret|token|api[_-]?key|authorization|cookie|private[_-]?key|bearer|credential)\s*(?:[:=]|\s)|:\/\/[^/\s]+:[^/\s]+@|\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}|(?:^|\s)(?:-p|-u)\s*\S+.*\b(?:mysql|psql)\b|\b(?:mysql|sshpass|curl)\b.*\s(?:-p|-u|--user)\S*/i.test(
      text,
    )
  )
    return "含敏感参数，已隐藏";
  return text.length > 320 ? text.slice(0, 319) + "…" : text;
}

export function agentLabel(alias, owner) {
  const name = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(alias) ? "" : preview(alias);
  return [name || "Agent", owner?.slice(0, 6)].filter(Boolean).join(" · ");
}

export const reports = { running: "进行中", waiting: "等待中", blocked: "受阻", done: "已完成" };

// Only describe the first recognizable operation. Never infer completion from a shell prompt.
export function commandHint(command) {
  const text = command.trim().replace(/^(?:[\w]+=\S+\s+|sudo\s+|env\s+)+/, "");
  for (const [pattern, hint] of [
    [/^(?:pwd|whoami|hostname|uname)\b/, "确认当前环境"],
    [/^(?:ls|find|tree|stat)\b/, "检查文件和目录"],
    [/^(?:rg|grep|ag)\b/, "搜索文本"],
    [/^(?:cat|head|tail|less|sed -n)\b/, "查看文件内容"],
    [/^(?:df|du|lsblk)\b/, "检查磁盘空间"],
    [/^(?:nvidia-smi|npu-smi|rocm-smi)\b/, "检查加速卡状态"],
    [/^(?:top|ps|pgrep|htop|free|uptime)\b/, "检查系统负载或进程"],
    [/^(?:git status|git diff|git log|git branch)\b/, "查看代码和版本变更"],
    [
      /^(?:pytest|python[\d.]* -m (pytest|unittest)|npm (run )?test|node --test|make (test|check))\b/,
      "运行测试",
    ],
    [/^(?:make|cmake|npm run build|cargo build)\b/, "构建项目"],
    [/^(?:scp|rsync|sftp)\b/, "传输文件"],
    [/^(?:curl|wget)\b/, "发起网络请求"],
    [/^(?:python[\d.]*|node|bash|sh)\s+/, "执行脚本"],
    [/^cd\s+/, "切换工作目录"],
  ])
    if (pattern.test(text)) return hint;
  return "";
}
