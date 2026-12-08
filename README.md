# markov-drawing

本仓库提供 Codex 插件市场 `markov`。其中 `markov-remote` 用于 SSH 服务器管理，`markov-drawing` 包含 **5 个技能**，覆盖架构图、源码讲解、HTML 交互汇报、PPT 制作与 Codex 产出物二次精修。

---

## markov-drawing 的技能与来源

| 技能 | 定位与核心能力 | 来源 / 底座说明 |
| :--- | :--- | :--- |
| **`archify`** | 生成可交互的架构图、流程图、时序图、数据流图与单页 Explainer。代码节点支持原位展开输入、处理步骤、分支和输出，支持跨图定位 | 基于开源 [tt-a1i/archify](https://github.com/tt-a1i/archify) `3.3.2` 的 **Markov 定制版**（扩展了节点处理过程卡与跨图定位，保留上游全部许可证与声明） |
| **`markov-html-slide-skill`** | 制作可离线打开的浏览器 HTML 技术汇报与交互简报。内置多模板体系：<br>① **仿真结果交互汇报模板**（`assets/html-report-template.html`，含章节导航、筛选器、主图、选点拆解、逐点表与附录）；<br>② **系统实测与拓扑联动简报**（`references/system-benchmark-briefing.md`，线性长页简报、右侧独立标注列柱状图、高保真硬件拓扑联动与异常锚点跳转）；<br>附通用 HTML 绘图与排版规范 | 底座（仿真结果交互汇报模板与逐页汇报结构）源自**王喆**；在此基础上扩充了「系统实测与拓扑联动简报」模板及通用工程绘图规范 |
| **`ppt-production`** | 制作或修改可编辑的中文技术汇报 PPT，覆盖「方案分析、介绍与洞察」与「仿真结果、图表排布与数据分析」两类页面，支持用户提供的 PPT 模板 | 来源于**王喆** |
| **`codex-output-polish`** | 对 Codex 产出的各类工程结果（Archify 图谱、交互式数据 HTML 报告、Markdown 报告/方案/验收文档、SVG 图件）做二次精修、去源码腔与黑话、构建链防呆及无头浏览器目视验收；与 `markov-html-slide-skill` 联动，支持从全量报告派生线性简报页 | Markov 团队工程精修沉淀 |
| **`code-learning-explainer`** | 依据源码讲解模块结构、计算过程与运行时行为，附名词库与源码证据对照 | Markov 团队沉淀 |

---

## 技能协作关系

- **新建 HTML 汇报 / 简报**：使用 `markov-html-slide-skill` 按场景选择模板 1（仿真结果交互汇报）或模板 2（系统实测与拓扑联动简报）。
- **精修已有 Codex 产物 / 派生线性简报**：使用 `codex-output-polish`，在不改动底层实测数据与原始归档的前提下修复视觉重叠、构建脚本隐患与表达口径问题。
- **架构图与源码讲解**：用 `archify` 绘制交互架构图与数据流图，用 `code-learning-explainer` 组织源码级讲解。
- **可编辑中文汇报 PPT**：使用 `ppt-production` 配合本地模板库生成并由 PowerPoint 渲染终检。

---

## 安装

有仓库读取权限的用户可在 Codex CLI 中添加市场并安装插件：

```sh
codex plugin marketplace add sdzcgaoxiang/markov-drawing
codex plugin add markov-drawing@markov
```

已安装 `archify-markov@markov` 的用户，先运行 `codex plugin marketplace upgrade markov` 刷新市场，再运行 `codex plugin add markov-drawing@markov` 安装。确认新插件可用后，可以运行 `codex plugin remove archify-markov@markov` 卸载旧插件。引用带 `archify-markov:` 前缀的技能时，将前缀同步更新为 `markov-drawing:`。

更新市场用 `codex plugin marketplace upgrade markov`，然后重新安装插件以获取新版本。

---

## markov-remote 服务器管理

本地管理端支持 **Windows 10/11 x64 和 macOS**，两端均需 Node.js 22.13 或更高版本、npm 和 OpenSSH 客户端。Windows 使用 PowerShell 与系统 .NET Framework 4.x，macOS 使用 Xcode Command Line Tools。已添加市场的用户可直接刷新并安装：

```sh
codex plugin marketplace upgrade markov
codex plugin add markov-remote@markov
```

在 Codex 中调用 `markov-remote:markov-project-ssh`，例如“初始化服务器管理面板，打开网页让我添加 SSH 主机”。首次使用时，Windows 在技能目录执行 `.\scripts\manage.ps1 setup` 安装依赖，再用 `.\scripts\manage.ps1 open` 打开面板；macOS 对应命令为 `scripts/manage setup` 和 `scripts/manage open`。网页和 CLI 可共享同一个 SSH 终端，也可执行单次命令、上传下载文件并查看操作记录。新服务默认将记录保存到 `~/.markov-project-ssh/`。

---

## 使用与维护说明

- **Archify CLI**：需要 Node.js 18 或更高版本；浏览器验证和部分导出需要 Chrome 或 Chromium。
- **PPT 制作**：遵循 Codex 的 Presentations 工作流。提供一个适用的模板，或将 `MARKOV_DRAWING_PPT_TEMPLATES` 指向自己的模板目录。
- **版本管理**：用 Git 管理发布版本；更新插件发版时递增 `plugins/markov-drawing/plugin.json` 的版本号。
- **Archify 定制与许可**：本仓库中的 `archify` 基于 [tt-a1i/archify](https://github.com/tt-a1i/archify) `3.3.2` 定制维护（保留实文件以确保插件安装可靠，不采用 Git submodule），上游许可证与第三方声明随 `plugins/markov-drawing/skills/archify/` 一并保留。
