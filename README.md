# archify-markov

一个 Codex 插件，内含五个技能。

- **Archify** 生成可交互的架构图、流程图、时序图等。代码节点可在原位展开输入、处理步骤、分支和输出，附有运行记录时也可查看对应结果。需要放大时，使用详情卡的「定位到节点」。
- **codex-output-polish** 专门用于精修与目视验收 Codex 产出的各类工程结果（Archify 架构/数据流图谱、交互式仿真数据 HTML 报告、Markdown 技术报告与验收文档等），在不改动实测数据与源码证据的前提下，系统提升表达口径、结论呈现、视觉清晰度与交付物整洁度。
- **code-learning-explainer** 依据源码讲解模块和计算过程，附名词库。
- **ppt-production** 绘制可编辑的中文技术汇报图，支持用户提供的 PPT 模板。
- **markov-html-slide-skill** 制作用浏览器打开的技术汇报幻灯片，按页组织结论、图表与附录。

## 安装

有仓库读取权限的用户可在 Codex CLI 中添加市场并安装插件。

```sh
codex plugin marketplace add sdzcgaoxiang/markov-drawing
codex plugin add archify-markov@markov
```

从 0.1.0 升级时，先刷新市场并安装新版，确认启用后用 `codex plugin remove markov-drawing@markov` 移除旧 ID。

更新市场用 `codex plugin marketplace upgrade markov`，然后重新安装插件以获取新版本。

## 使用

- Archify CLI 需要 Node.js 18 或更高版本。浏览器验证和部分导出需要 Chrome 或 Chromium。
- PPT 制作遵循 Codex 的 Presentations 工作流。提供一个适用的模板，或将 `MARKOV_DRAWING_PPT_TEMPLATES` 指向自己的模板目录。
- 用 Git 管理发布版本。更新插件时递增 `plugins/markov-drawing/plugin.json` 的版本号。

Archify 基于 [tt-a1i/archify](https://github.com/tt-a1i/archify) 3.3.2。此版本扩展了节点处理过程卡和跨图定位，相关许可证和声明随 Archify 一并保留。
