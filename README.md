# Markov 插件市场

`markov` 是托管在 `sdzcgaoxiang/markov-drawing` 的插件市场，为编码助手提供工程可视化和 SSH 服务器管理工具。各客户端从同一仓库读取插件，按需安装其中一个或两个。

| 插件 | 适合的任务 |
| --- | --- |
| [markov-drawing](#markov-drawing-的技能与来源) | 讲解源码、绘制架构图，把工程数据整理成 HTML 简报或可编辑的 PowerPoint。 |
| [markov-remote](#markov-remote-的技能与来源) | 从本机通过 SSH 管理服务器，与助手共用终端，传输文件并查阅操作记录。 |

## 按客户端安装

### 命令行

在本机终端执行对应行的命令。先添加市场，再选择需要的插件。

| 客户端 | 添加市场（首次使用） | 安装绘图插件 | 安装服务器管理插件 |
| --- | --- | --- | --- |
| Codex | `codex plugin marketplace add sdzcgaoxiang/markov-drawing` | `codex plugin add markov-drawing@markov` | `codex plugin add markov-remote@markov` |
| Claude Code | `claude plugin marketplace add sdzcgaoxiang/markov-drawing` | `claude plugin install markov-drawing@markov` | `claude plugin install markov-remote@markov` |
| GitHub Copilot CLI | `copilot plugin marketplace add sdzcgaoxiang/markov-drawing` | `copilot plugin install markov-drawing@markov` | `copilot plugin install markov-remote@markov` |

要试用本地改动，可将上表添加市场命令中的仓库名替换为本仓库的绝对路径，后续安装命令相同。

已有 Codex 用户可运行 `codex plugin marketplace upgrade markov` 刷新市场，再执行上表的安装命令获取新版本。Claude Code 和 Copilot CLI 都能读取仓库中的 `.claude-plugin/marketplace.json`。[Claude Code 市场说明](https://code.claude.com/docs/en/plugins/create-marketplace) · [Copilot CLI 插件参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)

### Google Antigravity

在本仓库根目录打开终端，按需运行以下安装命令。两个插件都使用 Antigravity 可识别的根目录 `plugin.json` 和 `skills/`。

```sh
agy plugin install ./plugins/markov-drawing
agy plugin install ./plugins/markov-remote
agy plugin list
```

安装后可在 Antigravity 的 **Customizations → Installed** 查看技能。这里使用本地目录安装；Google 官方和合作伙伴目录另有上架流程。[Google Antigravity 插件指南](https://antigravity.google/docs/build-plugins/)

### 编辑器

| 客户端 | 如何找到这两个插件 |
| --- | --- |
| VS Code（GitHub Copilot） | 在 Agent Customizations 中选择 **Browse → Configure Marketplaces → Add Marketplace**，输入 `sdzcgaoxiang/markov-drawing`。回到 Browse，选择 `markov` 并按插件名安装。也可在同一台机器上通过 Copilot CLI 安装，再到 VS Code 的 Plugins 页查看。[官方安装说明](https://code.visualstudio.com/docs/agent-customization/agent-plugins) |
| Cursor 团队市场 | 团队管理员在市场管理页选择 **Import from a repository**，输入 `https://github.com/sdzcgaoxiang/markov-drawing`，按团队需要开放插件。成员从团队市场安装。仓库提供 Cursor 多插件清单，公开市场上架需另行审核。[团队市场说明](https://cursor.com/docs/plugins) · [官方多插件模板](https://github.com/cursor/plugin-template) |

## markov-drawing 的技能与来源

把源码、设计方案和实测数据整理成工程团队可以阅读、演示和继续编辑的图表与汇报。

| 技能 | 定位与核心能力 | 来源 / 底座说明 |
| :--- | :--- | :--- |
| [archify](plugins/markov-drawing/skills/archify/SKILL.md) | 生成可交互的架构图、流程图、时序图、数据流图与单页 Explainer。代码节点支持原位展开输入、处理步骤、分支和输出，支持跨图定位 | 基于开源 [tt-a1i/archify](https://github.com/tt-a1i/archify) `3.5.0` 的 **Markov 定制版**（扩展了节点处理过程卡与跨图定位，保留上游全部许可证与声明） |
| [markov-html-slide-skill](plugins/markov-drawing/skills/markov-html-slide-skill/SKILL.md) | 制作可离线打开的浏览器 HTML 技术汇报与交互简报。内置多模板体系：<br>① **仿真结果交互汇报模板**（[assets/html-report-template.html](plugins/markov-drawing/skills/markov-html-slide-skill/assets/html-report-template.html)，含章节导航、筛选器、主图、选点拆解、逐点表与附录）；<br>② **系统实测与拓扑联动简报**（[references/system-benchmark-briefing.md](plugins/markov-drawing/skills/markov-html-slide-skill/references/system-benchmark-briefing.md)，线性长页简报、右侧独立标注列柱状图、高保真硬件拓扑联动与异常锚点跳转）；<br>③ **多流调度时间轴与资源水位对比模板**（[assets/multistream-timeline-template.html](plugins/markov-drawing/skills/markov-html-slide-skill/assets/multistream-timeline-template.html) · [规范](plugins/markov-drawing/skills/markov-html-slide-skill/references/multistream-timeline-briefing.md)，面向 NPU 拆 Prefill、PD 分离与训练激活卸载的多方案同轴总览、三流时间轴与同步 HBM 水位阶梯图）；<br>附通用 HTML 绘图与排版规范 | 底座（仿真结果交互汇报模板与逐页汇报结构）源自**王喆**；在此基础上扩充了「系统实测与拓扑联动简报」「多流调度时间轴与资源水位对比」模板及通用工程绘图规范 |
| [ppt-production](plugins/markov-drawing/skills/ppt-production/SKILL.md) | 制作或修改可编辑的中文技术汇报 PPT，覆盖「方案分析、介绍与洞察」与「仿真结果、图表排布与数据分析」两类页面，支持用户提供的 PPT 模板 | 来源于**王喆** |
| [codex-output-polish](plugins/markov-drawing/skills/codex-output-polish/SKILL.md) | 对 Codex 产出的各类工程结果（Archify 图谱、交互式数据 HTML 报告、Markdown 报告/方案/验收文档、SVG 图件）做二次精修、去源码腔与黑话、构建链防呆及无头浏览器目视验收；与 `markov-html-slide-skill` 联动，支持从全量报告派生线性简报页 | Markov 团队工程精修沉淀 |
| [code-learning-explainer](plugins/markov-drawing/skills/code-learning-explainer/SKILL.md) | 依据源码讲解模块结构、计算过程与运行时行为，附名词库与源码证据对照 | Markov 团队沉淀 |

### 效果预览与技能选型

不确定该点名哪个技能时，可先看下面的**场景速查**与**实际渲染效果**：

| 想做的交付物 | 推荐技能 / 模板 |
| :--- | :--- |
| 画系统架构图、调用时序图、数据流/状态机，或用一页交互 HTML 代替一页 PPT 讲清机制 | **`archify`**（原生图谱 / 单页 Explainer） |
| 展示多参数仿真扫描曲线、筛选对比不同配置，并带全量逐点明细表与 CSV 下载 | **`markov-html-slide-skill`** · 模板 1（仿真结果交互汇报） |
| 一页线性讲透硬件实测、瓶颈根因与硬件拓扑联动（如 `关键结论.html`） | **`markov-html-slide-skill`** · 模板 2（系统实测与拓扑联动简报） |
| 分析 NPU/GPU 多流并发调度与 HBM 峰值（推理拆 Prefill、PD 分离 KV 外传、训练激活卸载） | **`markov-html-slide-skill`** · 模板 3（多流调度时间轴与资源水位对比） |
| 输出可二次编辑的 `.pptx` 中文汇报稿 | **`ppt-production`** |
| 对已有 HTML 报告、Markdown 文档或图谱做去黑话精修、构建防呆与无头浏览器终检 | **`codex-output-polish`** |
| 带着源码文件、行号与名词库把复杂代码模块讲透 | **`code-learning-explainer`** |

#### 1. `archify`：交互式架构图与单页 Explainer

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>系统架构 / 流程 / 时序交互图</strong><br>
      适合讲清模块边界、数据流向、变更对比，支持缩放、节点详情展开及 SVG/PNG 导出。<br><br>
      <img src="docs/screenshots/archify-architecture.png" alt="archify 交互式架构图效果" />
    </td>
    <td width="50%" valign="top">
      <strong>单页 HTML Explainer（代替一页 PPT）</strong><br>
      适合把故障诊断、机制对比或设计结论压缩进一页，直接给出结论、步骤、对照表与依据。<br><br>
      <img src="docs/screenshots/archify-explainer.png" alt="archify 单页 Explainer 效果" />
    </td>
  </tr>
</table>

#### 2. `markov-html-slide-skill` · 模板 1：仿真结果交互汇报

适合多模型、多卡数、多上下文长度的仿真结果扫描与交互筛选（内置示例见 [html-report-template.html](plugins/markov-drawing/skills/markov-html-slide-skill/assets/html-report-template.html)）：

![markov-html-slide-skill 模板 1 仿真结果交互汇报效果](docs/screenshots/html-slide-sim-report.png)

#### 3. `markov-html-slide-skill` · 模板 3：多流调度时间轴与资源水位对比

适合分析 **NPU/GPU 多流并行、计算-通信/搬运重叠、显存撞车与分配器水位**（内置双场景离线模板见 [multistream-timeline-template.html](plugins/markov-drawing/skills/markov-html-slide-skill/assets/multistream-timeline-template.html)）：

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>场景示例 A · 推理拆 Prefill 与 PD 分离 KV 外传</strong><br>
      同轴对比整段 Prefill / 串行拆块 / 三流流水 / PD 异步外传，联动展示计算流、通信流、KV 搬运流与卡内 HBM 峰值（GiB）。<br><br>
      <img src="docs/screenshots/html-slide-multistream-prefill.png" alt="模板 3 推理拆 Prefill 多流与 HBM 峰值效果" />
    </td>
    <td width="50%" valign="top">
      <strong>场景示例 B · 训练激活异步卸载与分配器记账</strong><br>
      同轴对比过早分配 / 设备侧流等待 / 主机背压 / 字节预算门禁，直观定位 4 份撞车、Loss 卡死与 101ms 重叠收益。<br><br>
      <img src="docs/screenshots/html-slide-multistream-offload.png" alt="模板 3 训练激活卸载多流与分配器水位效果" />
    </td>
  </tr>
</table>

### 运行环境

- 绘制 Archify 图需要 Node.js 18 或更高版本。浏览器验证和部分导出功能需要 Chrome 或 Chromium。
- 制作 PPT 时可直接提供参考文件，或用 `MARKOV_DRAWING_PPT_TEMPLATES` 指定模板目录。在 Codex 中，PPTX 创建与编辑依赖另行提供的 Presentations 技能。其他客户端需要自行配备可编辑 PPTX 的工具，原生图表终检需要本机 PowerPoint。

### 使用示例

在助手的对话中描述要交付的结果，也可以点名技能。

> 用 code-learning-explainer 讲清一次推理请求经过哪些模块，再用 archify 画出调用时序图，标出每一步对应的源码位置。

> 把这份仿真结果做成可离线打开的 HTML 简报，保留每个测点的原始值，再用 codex-output-polish 检查图表和结论是否一致。

```sh
# 命令行可指定目录，也可同时指定文件名。目录必须已存在。
manage download HOST /mnt/data/report.csv --dir ~/Downloads --wait
manage download HOST /mnt/data/report.csv --output ./result.csv --wait
manage host remove HOST
```

### 维护说明

同步 Archify 时，在上游源码根目录应用 [Markov 查看器补丁](patches/archify-viewer.patch)，运行 `node scripts/generate-viewer.mjs`，再将生成的 `archify/assets/template.html` 复制到插件。补丁当前基于 v3.5.0。

Archify 的上游许可证和第三方声明随插件源码一起分发。[许可与声明](plugins/markov-drawing/skills/archify/)

Codex 上的旧版插件名为 `archify-markov`。刷新市场并安装 `markov-drawing` 后，将已有指令中的技能前缀改为 `markov-drawing:`。确认可用后，可运行 `codex plugin remove archify-markov@markov` 移除旧版。[插件版本](plugins/markov-drawing/plugin.json)

## markov-remote 的技能与来源

**0.4.0** 支持多个独立终端、显式共享、Agent 任务、代理与跳板机、自定义下载目录。升级后从技能目录运行 `scripts/manage setup`（Windows 用 `.\scripts\manage.ps1 setup`）。先用 `manage terminal status --all` 和 `manage list` 检查会话和操作，等工作结束再重启服务、刷新页面。

| 任务 | 入口 |
| --- | --- |
| 查看等待、受阻、待审批或失败的操作 | 顶栏「Agent 任务」，可按服务器、目的和命令搜索 |
| 查看当前终端最近 12 步 | 展开「步骤」，可查看目的、命令和进度报告 |
| 在网页输入命令 | 选中会话并接管输入。归还后 Agent 可以继续输入 |
| 修改当前服务器的策略 | 「主机设置」→「主机连接策略与测试」 |
| 管理全局代理与默认策略 | 「全局设置」 |
| 保存远端文件 | 「命令与工具」→「文件传输」→「从服务器下载」 |
| 预览文件或从文件树下载 | 「会话操作」→「远程文件」 |

连接策略可选 SSH 配置、直连、HTTP/HTTPS CONNECT、SOCKS5、单跳 SSH 跳板机。可先测试再保存。策略作用于新连接，现有会话保持原线路。移除主机时仍保留登录配置与审计记录。

网页首次下载默认使用 `~/Downloads`，可浏览本机目录、改名，并让浏览器按服务器记住选择。重名时默认自动改名，也可以询问覆盖或取消。完成后可在审计记录中复制路径或定位文件。

| 技能 | 定位与核心能力 | 来源 / 底座说明 |
| :--- | :--- | :--- |
| [markov-project-ssh](plugins/markov-remote/skills/markov-project-ssh/SKILL.md) | 管理 SSH 主机（支持「首次密码自动配公钥」、纯公钥及密码登录多种方式并可随时切换），接入共享持久化终端或执行单次命令，上传下载文件，并按操作编号查看输出、会话记录和高危指令标记。 | 基于 Markov-project-ssh 管理台，随插件提供网页面板、命令行工具和运行所需的源码。 |

### 运行环境

运行面板的电脑需要 Node.js 22.13 或更高版本、npm 和 OpenSSH 客户端，并具备对应平台的工具。

| 本机系统 | 所需工具 |
| --- | --- |
| Windows 10/11 x64 | PowerShell、系统自带的 .NET Framework 4.x |
| macOS | Xcode Command Line Tools |

### 使用示例

> 用 markov-remote 初始化服务器管理面板，打开网页让我添加 SSH 主机。

首次使用时，可让助手代你安装依赖并打开本机面板。Windows 上由 PowerShell 调用启动脚本。面板打开后，添加 SSH 别名或地址，就可以请助手操作指定主机。

> 在我刚添加的主机上接入共享终端，查看磁盘使用情况，并告诉我在哪里可以看到这次操作记录。

助手默认通过 `manage run HOST 'ls -la' --purpose '列出当前目录，寻找目标项目'` 执行命令。它会自动接入或复用当前身份的持久化终端，沿用工作目录和环境变量，等待并返回本条命令的输出与退出码。多个 Agent 应各自沿用唯一的 `MARKOV_SSH_AGENT`。要共同操作同一 Shell，分别使用 `manage terminal connect HOST --shared TEAM`，再通过返回的会话编号使用 `terminal exec` 和 `terminal read`。详见 [身份、会话与 CLI 命令](plugins/markov-remote/skills/markov-project-ssh/SKILL.md)。

共享终端在命令左侧用蓝色「用户」和绿色「Agent」标注输入来源，历史回放也会显示。网页手动输入默认归为用户，命令行默认归为 Agent。亲自使用命令行时可用 `manage --human run HOST 'pwd'` 标为用户。

助手可以给每条命令附上一句目的。说明会显示在命令上方，可通过「显示操作目的」开关隐藏。展开「操作时间线与审计」可按目的查找历史命令。连接、单次命令和文件传输也支持这个可选参数。

确需隔离执行或审批时使用单次命令。单次命令和文件传输推荐加 `--wait`，例如 `manage download HOST '/mnt/data/report.csv' --wait`。下载成功后会显示本地文件的绝对路径和大小。省略 `--wait` 时，提交后用 `manage wait ID` 确认结果。远端文件使用 POSIX 绝对路径。Windows 优先用 PowerShell，Git Bash 下直接调用 Node 时请参考 [路径转换和结果核验说明](plugins/markov-remote/skills/markov-project-ssh/SKILL.md)。

打开「远程文件」后，在终端执行 `cd`，文件树会切到实际工作目录。点击目录展开，点击文本文件预览；选中条目后可复制名称或远程绝对路径。选择“在终端中打开”才会切换左侧 Shell 的目录。单次命令和共享终端都会显示命令开始时间、耗时和退出码。共享终端的逐条计时支持远端 Bash 4.4+ 或 Zsh，文件浏览还需要远端 Python 3。

### 维护说明

新服务默认将操作记录和未指定目标的 CLI 下载文件保存在本机用户目录的 `.markov-project-ssh/runs/` 下。要沿用已有数据目录，可在启动服务前设置 `MARKOV_SSH_DATA`。[插件版本](plugins/markov-remote/plugin.json) · [命令与配置说明](plugins/markov-remote/skills/markov-project-ssh/SKILL.md)
