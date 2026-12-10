---
name: markov-project-ssh
description: 使用 Markov-project-ssh 网页面板和可审计 CLI 管理服务器（支持首次密码自动配公钥、公钥与密码多种认证切换），连接共享持久化 SSH 终端、执行命令、上传下载及查询操作与高危指令审计。
---

本地管理端支持 Windows 10/11 x64（PowerShell、.NET Framework 4.x 和 OpenSSH 客户端）与 macOS（Xcode Command Line Tools 和 OpenSSH）。两者都需要 Node.js 22.13 或更高版本及 npm。首次安装或更新后从技能目录执行 `scripts/manage setup`，Windows PowerShell 使用 `.\scripts\manage.ps1 setup`。下文所有 `manage` 命令在 Windows 上使用同一个 PowerShell 入口；若本机限制脚本执行，可在 `scripts/runtime` 执行 `npm.cmd ci`，再通过 `node <技能目录>/scripts/runtime/manage.mjs` 调用各子命令。open 打开界面，start 仅启动本地执行服务。连接默认复用系统 OpenSSH 配置或管理台保存的主机配置。给用户显示的项目名称为 Markov-project-ssh。

## 新服务器接入（推荐：首次密码 → 自动配置公钥私钥 → 后续全走公钥）

- **主机管理命令**：可用 `manage host list` 查看已添加主机、`manage host add HOST` 添加主机、`manage host target HOST` 查看当前 `authMode`（`publickey` / `password`）与配置详情。
- **收到新服务器地址与密码时的标准 3 步流程**：
  1. 先执行 `manage host add HOST`（已存在时用 `manage host target HOST` 检查 `authMode` 与是否已有可用公钥），再执行 `manage open` 打开本地管理台网页。
  2. 若尚未配好公钥免密，直接引导用户在网页选中该主机，点击「编辑配置 → 首次密码自动配公钥（推荐）」，填入用户名、可选端口与本次密码（私钥路径留空即自动生成专用 Ed25519 密钥）；或由用户在本机终端交互运行 `manage host bootstrap-key HOST --user USER [--port PORT] [--identity FILE]`（密码经交互隐藏输入或标准输入读取）。**禁止** Agent 在命令行参数、临时脚本或明文文件中硬编码密码，也不要手写 `curl` 或直接改 SQLite 绕过管理台（既不安全，也容易触发客户端自动审批分类器拦截）。
  3. 系统会用本次密码一次性登录写入远端 `~/.ssh/authorized_keys`，校验 `BatchMode=yes` 免密成功后自动切为纯公钥模式（密码仅在内存中用一次，不落盘、不保留）。用户提交后，Agent 运行 `manage host target HOST` 确认 `authMode` 为 `publickey`，再用 `manage terminal connect HOST` 或 `manage exec` 开始操作。
- **多种认证与随时切换**：
  - **公钥模式**：`manage host key-config HOST [--user USER] [--port PORT] [--identity FILE]` 或网页「公钥登录配置」；
  - **密码模式（降级兜底，仅当远端禁用公钥认证时）**：`manage host login HOST --user USER [--port PORT]` 或网页「密码登录配置」，支持任意已添加的新老主机（macOS 存入钥匙串，Windows 走 DPAPI 当前用户加密）；后续随时可通过「首次密码自动配公钥」或公钥配置切回纯公钥模式。
- **升级后接口不可用排查**：若更新插件后网页未出现「首次密码自动配公钥」标签或新接口报错，说明旧版管理台仍在占用端口；先检查现有会话，征得用户同意断开后重启本机服务即可生效。

exec HOST '命令'、upload HOST 本地文件 远端路径、download HOST 远端文件 均返回操作编号。用 show ID 查看当前已归档输出及状态；跟踪到终态后再报告结果。list 查询历史，cancel ID 请求停止本地 SSH 客户端。unknown 表示远端结果待核实，先独立核对再决定是否重试。设置 MARKOV_SSH_TASK 标注任务，MARKOV_SSH_REVIEW=1 可先入队再由用户在网页中批准。

## 共享持久化终端

- 首次使用可用 `manage open` 打开管理台，在服务器列表中添加目标主机的 SSH 别名或地址。
- 用 `manage terminal status` 查看当前会话。按目标工作区的 AGENTS.md 选择主机，运行 `manage terminal connect HOST` 并读取返回的会话编号。相同主机会接入已有会话，其他主机已有会话时先保留并报告冲突。
- 用 `manage terminal exec ID 'COMMAND'` 提交可审计的命令，用 `manage terminal read ID` 查看近期输出。网页与 Agent 共用远端 Shell，命令、输出、变量和工作目录即时共享。`terminal send ID 'INPUT'` 用于交互输入。
- 会话转录和 Agent 提交命令在网页「操作时间线与审计」或 `manage show ID` 查看。高危标记与规则在网页「高危指令审计」管理，可用「仅看高危」筛选。该开关控制标记，命中后命令仍可执行。
- 更新服务前查看当前会话和正在运行的单次操作。用户同意重开时，用 `terminal disconnect ID` 正常断开，再重启本机服务并按原主机重新连接。更换会话会清空临时环境。
- 持久化终端用绿色提示符、青色命令和灰白输出，保留远端 ANSI 颜色。拖动终端底边可调高度。前端改动刷新页面后生效。

通过管理台执行用户要求的远程操作，让界面与审计记录同步。主机凭据优先使用管理台自动配置的公钥或系统 SSH 配置，远端禁用公钥时可回退至本机加密凭据库；归档和下载在本机 `~/.markov-project-ssh/runs/编号/`，可在启动服务前用 `MARKOV_SSH_DATA` 指定已有数据目录。遵循项目原有 cloud_jobs 提交确认和提交工具约定。管理台只归档经其执行服务提交的操作，外部工具单独发起的连接不在时间线内。
