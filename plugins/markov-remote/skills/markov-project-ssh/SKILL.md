---
name: markov-project-ssh
description: 管理 SSH 服务器和文件传输。Agent 默认通过 manage run 在持久化终端执行命令，自动复用工作目录和环境，等待并核验结果。支持主机配置、公钥或密码登录、操作审计。
---

## Agent 默认执行路径

**普通远程命令一律优先使用当前身份的持久化终端。** 包括只执行一次的 `ls`、`pwd`、查日志、编译和测试。不要按命令条数选择模式。下文 `manage` 表示技能目录下的 `scripts/manage`，Windows PowerShell 用 `.\scripts\manage.ps1`。遵循用户和项目指定的主机、审批要求与专用工具。

```sh
manage run HOST 'pwd' --purpose '确认当前工作目录，避免在错误位置操作'
manage run HOST 'ls -la' --purpose '列出当前目录，寻找目标项目'
```

1. 已知主机时直接用 `manage run HOST '单行命令' --purpose '做什么，为什么'`。它会自动连接或复用同一持久化会话、等待本条命令返回并打印本次输出，stderr 显示会话编号、耗时和命令退出码。下一条继续用同一 HOST，按顺序执行，不要并发写入。命令失败时 CLI 返回 1，结果未知返回 2。默认等 300 秒，`--timeout 秒数` 可调整。
2. 遇到忙碌、未提交的输入、超时或主机冲突时，先用 `manage terminal status` 和 `manage terminal read ID` 核实。保留现有连接，不自动断开、不重复提交、不改用独立 Shell。超时返回 124，远端命令可能仍在运行。
3. `run` 依赖远端 Bash 4.4+ 或 Zsh 的提示符集成。需要交互、工作区指定显式会话编号或服务不支持 `run` 时，按下文「共享持久化终端」使用 `terminal connect`、`terminal exec`、`terminal read`，先确认 Shell 空闲。
4. 仅在用户明确指定、要求独立环境、必须走单次审批流程或项目规定时用 `manage exec`。使用前说明原因。设置 `MARKOV_SSH_REVIEW=1` 时按审批流程执行，不绕开审批。上传和下载使用相应传输接口，不影响现有会话。

本地管理端支持 Windows 10/11 x64（PowerShell、.NET Framework 4.x 和 OpenSSH 客户端）与 macOS（Xcode Command Line Tools 和 OpenSSH）。两者都需要 Node.js 22.13 或更高版本及 npm。首次安装或更新后从技能目录执行 `scripts/manage setup`，Windows PowerShell 使用 `.\scripts\manage.ps1 setup`。下文所有 `manage` 命令在 Windows 上使用同一个 PowerShell 入口；若本机限制脚本执行，可在 `scripts/runtime` 执行 `npm.cmd ci`，再通过 `node <技能目录>/scripts/runtime/manage.mjs` 调用各子命令。open 打开界面，start 仅启动本地执行服务。连接默认复用系统 OpenSSH 配置或管理台保存的主机配置。管理台标题为 Markov Remote，技能名为 markov-project-ssh。

## 身份、任务和连接策略

- 每个 Agent 使用一个稳定的 `MARKOV_SSH_AGENT`，同一任务后续命令沿用。CLI 还会参考 Codex 线程标识。无身份时普通 `terminal connect` 每次新建会话，`run` 使用本机默认会话。多 Agent 场景务必区分身份。
- `manage terminal connect HOST --task '任务名称'` 按身份、主机和线路复用独立终端。要共享 Shell，各方显式加 `--shared TEAM`，核对相同的 `session.id`，用 `terminal exec ID` 和 `terminal read ID` 操作。`run` 不会自动加入命名共享会话。网页默认旁观，接管期间暂停 Agent 输入。
- `manage terminal status` 查询自己的活动终端，`--all` 查看全部。设置 `MARKOV_SSH_VERBOSE=1` 获取完整回执。用 `manage terminal report ID waiting '等待设备空闲'` 更新任务，状态可为 `running`、`waiting`、`blocked` 或 `done`。报告不会发送给远端。任务和目的可用 `MARKOV_SSH_TASK`、`MARKOV_SSH_PURPOSE` 设置。不要将密码、密钥或令牌放进任务、目的或命令。
- 主机设置支持 SSH 配置、直连、HTTP/HTTPS CONNECT、SOCKS5 和单跳 SSH 跳板机。用 `manage route list HOST` 查看线路，`manage route test HOST ID` 测试，`manage route set HOST ID` 设置，`manage route default ID` 更改全局默认。ID 可为 `system`、`direct` 或代理编号，主机可选 `global`。临时连接可用 `terminal connect HOST --route ID`。代理口令只在网页录入，支持 Basic、NTLMv2 和 SOCKS5 认证。普通 HTTP 的 Basic 认证无传输加密，优先使用 HTTPS。
- `manage host remove HOST` 与 `host delete` 仅从列表移除主机，保留凭据、策略和历史，`host add` 可恢复。活跃终端和被引用的跳板机会阻止移除。

## 新服务器接入（推荐：首次密码 → 自动配置公钥私钥 → 后续全走公钥）

- **主机管理命令**：可用 `manage host list` 查看已添加主机、`manage host add HOST` 添加主机、`manage host target HOST` 查看当前 `authMode`（`publickey` / `password`）与配置详情。
- **收到新服务器地址与密码时的标准 3 步流程**：
  1. 先执行 `manage host add HOST`（已存在时用 `manage host target HOST` 检查 `authMode` 与是否已有可用公钥），再执行 `manage open` 打开本地管理台网页。
  2. 若尚未配好公钥免密，直接引导用户在网页选中该主机，点击「主机设置 → 首次密码自动配公钥（推荐）」，填入用户名、可选端口与本次密码（私钥路径留空即自动生成专用 Ed25519 密钥）；或由用户在本机终端交互运行 `manage host bootstrap-key HOST --user USER [--port PORT] [--identity FILE]`（密码经交互隐藏输入或标准输入读取）。**禁止** Agent 在命令行参数、临时脚本或明文文件中硬编码密码，也不要手写 `curl` 或直接改 SQLite 绕过管理台（既不安全，也容易触发客户端自动审批分类器拦截）。
  3. 系统会用本次密码一次性登录写入远端 `~/.ssh/authorized_keys`，校验 `BatchMode=yes` 免密成功后自动切为纯公钥模式（密码仅在内存中用一次，不落盘、不保留）。用户提交后，Agent 运行 `manage host target HOST` 确认 `authMode` 为 `publickey`，再用 `manage run HOST 'pwd'` 在持久化终端核对目录。
- **多种认证与随时切换**：
  - **公钥模式**：`manage host key-config HOST [--user USER] [--port PORT] [--identity FILE]` 或网页「公钥登录配置」；
  - **密码模式（降级兜底，仅当远端禁用公钥认证时）**：`manage host login HOST --user USER [--port PORT]` 或网页「密码登录配置」，支持任意已添加的新老主机（macOS 存入钥匙串，Windows 走 DPAPI 当前用户加密）；后续随时可通过「首次密码自动配公钥」或公钥配置切回纯公钥模式。
- **升级后接口不可用排查**：若更新插件后网页未出现「首次密码自动配公钥」标签或新接口报错，说明旧版管理台仍在占用端口；先检查现有会话，征得用户同意断开后重启本机服务即可生效。

## 文件传输及需要独立执行的例外

文件传输和确需独立执行时，给 `upload`、`download`、`exec` 加 `--wait`。以返回 JSON 的 `status`、CLI 退出码和实际结果共同判定。仅拿到操作编号、提交命令退出 0 或看到部分日志时，不能向用户报告成功。保留操作编号，勿用 `tail` 截断 JSON 或丢弃 stderr。

- **成功**。等待模式下确认退出码为 0 且 `status=success`。用 `manage show ID` 读取命令输出，核实是否达到任务目标。下载还要检查 `downloadPath` 和 `downloadBytes`，向用户报告本机绝对路径和大小。默认文件为 `~/.markov-project-ssh/runs/<ID>/download`，末尾的 `download` 是文件名。以服务返回的路径为准，空文件可以是合法结果。
- **异步与长任务**。省略 `--wait` 时只提交，随后执行 `manage wait ID` 跟踪同一操作并读取输出。`manage show ID` 只读取当前快照。`--wait` 和 `wait ID` 默认最多等 300 秒，可追加 `--timeout 900`。超时返回 124，不会取消任务，继续跟踪原 ID。用 `manage list` 查询历史，`manage cancel ID` 请求停止本地 SSH 客户端。
- **审批与失败**。`MARKOV_SSH_REVIEW=1` 时等待模式遇到 `pending` 返回 3，请用户在网页审批后跟踪原 ID。失败或取消返回 1，`unknown` 返回 2。先用 `manage show ID` 查看完整日志和最后一行摘要，报告操作编号、失败原因和可行的下一步。结果未知或查询中断时先核实远端状态，避免重复提交。
- **持久化终端**。`terminal exec` 只向已有 Shell 提交输入，不能用 `wait` 等待单条命令。用 `terminal read ID` 核对本条命令的输出及退出码。远端未提供逐条退出码时，单独验证实际结果。

## 自定义本机保存位置

网页通过「命令与工具 → 文件传输 → 从服务器下载」选择目录和文件名。浏览器按服务器记忆目录，首次默认 `~/Downloads`。重名可自动改名、询问覆盖或取消。完成后可复制路径、定位文件。

```sh
manage download HOST /tmp/report.csv --dir ~/Downloads --wait
manage download HOST /tmp/report.csv --output ./result.csv --wait --purpose '取回结果'
```

两参数互斥，目录必须存在。相对路径按调用目录解析。CLI 自定义路径同名时自动改名，以返回的 `downloadPath` 为准。未指定目标时保留原归档路径。

## 传输路径与 Windows Git Bash

上传目标和下载来源使用远端 POSIX 绝对路径，如 `/mnt/data/report.csv`。含空格时给整个路径加引号。遇到相对路径或 `..`，先在远端确认完整路径。不要把 Windows 盘符、反斜杠或 Git 安装目录当成远端路径，也不要猜测并剪掉本地前缀。

Windows 优先使用 PowerShell。Git Bash 可能在启动原生程序时把 `/mnt/...` 改成 `C:/Program Files/Git/mnt/...`。新版 `scripts/manage` 在 Git Bash 下自动保护远端参数。直接调用 Node 时用下面的方式临时关闭路径转换，或用 `//mnt/...` 前缀。关闭转换后，本机路径用 Windows 原生格式或相对路径。

```sh
MSYS_NO_PATHCONV=1 node scripts/runtime/manage.mjs download HOST '/mnt/data/report.csv' --wait --purpose '取回报告，验证统计结果'
```

遇到路径错误先核对调用方传参和操作记录中的 `remote`，修正后再判断远端文件是否存在。[Git for Windows 路径转换说明](https://github.com/git-for-windows/build-extra/blob/main/ReleaseNotes.md?plain=1) · [MSYS2 参数转换说明](https://www.msys2.org/docs/filesystem-paths/#process-arguments)

## 操作目的（可选，推荐）

Agent 调用下列命令时，推荐在末尾加 `--purpose '一句话说明做什么、为什么做'`。结合当前任务说明想确认的结果，避免简单复述命令。省略参数时仍按原方式执行。目的会写入本机审计，请勿填写密码、密钥、令牌或其他敏感内容。

```sh
manage terminal connect HOST --purpose '接入开发机，检查项目部署位置'
manage terminal exec ID 'ls -la' --purpose '列出当前目录，寻找目标项目'
manage run HOST 'df -h' --purpose '查看可用空间，判断能否上传构建产物'
manage upload HOST ./report.csv /tmp/report.csv --wait --purpose '上传报告，供远端分析脚本读取'
manage download HOST /tmp/result.csv --wait --purpose '取回分析结果，核对汇总数据'
```

Windows PowerShell 使用相同参数，例如 `.\scripts\manage.ps1 run HOST 'ls -la' --purpose '列出当前目录，寻找目标项目'`。每次提交独立填写，`MARKOV_SSH_TASK` 仍用于给多次操作分组。交互式 `terminal send` 不带目的。

后端的 `POST /api/terminal/connect`、`POST /api/terminal/exec` 和 `POST /api/ops` 接受可选 JSON 字段 `purpose`，限单行 240 个字符。例如提交持久化终端命令时可传 `{"actor":"agent","session":"ID","line":"ls -la","purpose":"列出当前目录，寻找目标项目"}`。

网页默认在命令上方显示目的。关闭「显示操作目的」只影响终端视图。「操作时间线与审计」仍可按目的搜索，`manage show ID` 可查看对应事件。目的不传入远端 Shell，也不会混入 `terminal read` 或下载的原始转录。

## 共享持久化终端

### 输入来源

- 网页键盘输入、点击「在终端中打开」和网页提交的单次命令显示蓝色「用户」。CLI 默认显示绿色「Agent」。Agent 应使用默认来源。
- 用户亲自使用 CLI 时，可在子命令前加 `--human`，例如 `manage --human run HOST 'pwd'`。直接调用 API 的 Agent 应发送 `"actor":"agent"`。来源标签依据调用入口或声明生成，不验证操作者身份。
- 关闭「显示操作目的」后仍显示来源。可在「操作时间线与审计」中按用户或 Agent 筛选事件。终端回放保留双方的上下文。旧记录缺少来源位置时不补猜。
- 网页输入的来源事件只记录时间、位置和来源，不保存按键内容。远端回显仍会进入原有会话转录。标签不会写入远端命令或原始转录。文件树自动刷新归为系统操作。

### 连接和操作

- 首次使用可用 `manage open` 打开管理台，在服务器列表中添加目标主机的 SSH 别名或地址。
- 用 `manage terminal status` 查看当前会话。按目标工作区的 AGENTS.md 选择主机，运行 `manage terminal connect HOST` 并读取返回的会话编号。不同身份、主机或线路可以并存，保留其他会话。
- 用 `manage terminal exec ID 'COMMAND'` 提交可审计的命令，用 `manage terminal read ID` 查看近期输出。网页与 Agent 共用远端 Shell，命令、输出、变量和工作目录即时共享。`terminal send ID 'INPUT'` 用于交互输入。
- 会话转录和 Agent 提交命令在网页「操作时间线与审计」或 `manage show ID` 查看。高危标记与规则在网页「高危指令审计」管理，可用「仅看高危」筛选。该开关控制标记，命中后命令仍可执行。
- 更新服务前用 `terminal status --all` 和 `list` 查看全部会话和正在运行的单次操作。用户同意重开时，用 `terminal disconnect ID` 正常断开，再重启本机服务并按原主机重新连接。更换会话会清空临时环境。
- 持久化终端用绿色提示符、青色命令和灰白输出，保留远端 ANSI 颜色。拖动终端底边可调高度。前端改动刷新页面后生效。

通过管理台执行用户要求的远程操作，让界面与审计记录同步。主机凭据优先使用管理台自动配置的公钥或系统 SSH 配置，远端禁用公钥时可回退至本机加密凭据库；归档和未指定目标的 CLI 下载在本机 `~/.markov-project-ssh/runs/编号/`，可在启动服务前用 `MARKOV_SSH_DATA` 指定已有数据目录。遵循项目原有 cloud_jobs 提交确认和提交工具约定。管理台只归档经其执行服务提交的操作，外部工具单独发起的连接不在时间线内。

### 目录联动与命令时间

新连接的持久化终端在远端 Bash 4.4+ 或 Zsh 提示符处同步工作目录，并在每条交互命令前后显示开始时间、耗时和退出码。在「会话操作」打开「远程文件」，终端恢复提示符后刷新文件树。目录和文本通过同一 SSH 主机配置的独立只读连接获取，需要远端提供 Python 3。点目录展开，选中文本文件可预览前 64 KiB，复制按钮可复制名称或绝对路径。接管输入后，「在终端中打开」会在空闲提示符执行 cd。选中普通文件可以直接下载。单次命令的开始时间和耗时显示在命令输出下方。需要传统 SSH 登录（如远端为 Windows 原生命令行）时，在启动本地服务前设置 `MARKOV_SSH_PLAIN_TERMINAL=1`。
