---
name: markov-project-ssh
description: 使用 Markov-project-ssh 网页面板和可审计 CLI 管理服务器，连接共享持久化 SSH 终端、执行命令、上传下载及查询操作与高危指令审计。
---

本地管理端支持 Windows 10/11 x64（PowerShell、.NET Framework 4.x 和 OpenSSH 客户端）与 macOS（Xcode Command Line Tools 和 OpenSSH）。两者都需要 Node.js 22.13 或更高版本及 npm。首次安装或更新后从技能目录执行 `scripts/manage setup`，Windows PowerShell 使用 `.\scripts\manage.ps1 setup`。下文所有 `manage` 命令在 Windows 上使用同一个 PowerShell 入口；若本机限制脚本执行，可在 `scripts/runtime` 执行 `npm.cmd ci`，再通过 `node <技能目录>/scripts/runtime/manage.mjs` 调用各子命令。open 打开界面，start 仅启动本地执行服务。连接复用系统 OpenSSH 配置。给用户显示的项目名称为 Markov-project-ssh。

exec HOST '命令'、upload HOST 本地文件 远端路径、download HOST 远端文件 均返回操作编号。用 show ID 查看当前已归档输出及状态；跟踪到终态后再报告结果。list 查询历史，cancel ID 请求停止本地 SSH 客户端。unknown 表示远端结果待核实，先独立核对再决定是否重试。设置 MARKOV_SSH_TASK 标注任务，MARKOV_SSH_REVIEW=1 可先入队再由用户在网页中批准。

## 共享持久化终端

- 首次使用可用 `manage open` 打开管理台，在服务器列表中添加目标主机的 SSH 别名或地址。
- 用 `manage terminal status` 查看当前会话。按目标工作区的 AGENTS.md 选择主机，运行 `manage terminal connect HOST` 并读取返回的会话编号。相同主机会接入已有会话，其他主机已有会话时先保留并报告冲突。
- 用 `manage terminal exec ID 'COMMAND'` 提交可审计的命令，用 `manage terminal read ID` 查看近期输出。网页与 Agent 共用远端 Shell，命令、输出、变量和工作目录即时共享。`terminal send ID 'INPUT'` 用于交互输入。
- 会话转录和 Agent 提交命令在网页「操作时间线与审计」或 `manage show ID` 查看。高危标记与规则在网页「高危指令审计」管理，可用「仅看高危」筛选。该开关控制标记，命中后命令仍可执行。
- 更新服务前查看当前会话和正在运行的单次操作。用户同意重开时，用 `terminal disconnect ID` 正常断开，再重启本机服务并按原主机重新连接。更换会话会清空临时环境。
- 持久化终端用绿色提示符、青色命令和灰白输出，保留远端 ANSI 颜色。拖动终端底边可调高度。前端改动刷新页面后生效。

通过管理台执行用户要求的远程操作，让界面与审计记录同步。主机凭据使用系统 SSH 配置；归档和下载在 本机 `~/.markov-project-ssh/runs/编号/`，可在启动服务前用 `MARKOV_SSH_DATA` 指定已有数据目录。遵循项目原有 cloud_jobs 提交确认和提交工具约定。管理台只归档经其执行服务提交的操作，外部工具单独发起的连接不在时间线内。
