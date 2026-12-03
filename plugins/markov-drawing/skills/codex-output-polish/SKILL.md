---
name: codex-output-polish
description: "Use when polishing, auditing, or upgrading outputs produced by Codex (or other coding agents)—including Archify HTML diagrams, interactive data/benchmark HTML reports, Markdown technical reports/plans/acceptance docs, and SVG figures—into high-density, visually verified engineering deliverables without altering measured data or source evidence."
---

# Codex 输出精修与工程验收规范

本技能专门用于对 **Codex 产出的各类工程结果**（Archify 架构/数据流图谱、交互式仿真数据 HTML 报告、Markdown 技术分析/方案/验收文档、SVG 图件等）做**二次工程级精修与目视验收**。

> **定位与原则**：Codex 的强项是源码溯源、数据计算、脚本构建与测试闭环；本技能不推翻它的事实底座，而是系统性消除 Codex 产出物中高频出现的**源码腔/自造黑话、缺首屏结论、视觉拥挤/重叠、只过机器校验不过人眼、以及交付物与构建物混放**五类短板。

---

## 一、五条通用精修铁律（所有 Codex 产出物均适用）

### 1. 事实与数据绝对保真（红线）
- **严禁篡改实测数值、源码行号证据、统计口径或原始归档**；任何 KPI、结论数字必须直接从已有 `data.json` / CSV / 实测日志计算或复核。
- **优先改上游模板并走原构建链**：若 Codex 提供了构建脚本（如 `build_report.py` + `report-template.html`、`archify.mjs finalize`），必须改模板/JSON 源后重新跑构建脚本，禁止只手改生成产物导致源码与产物脱节。
- **原版只读留存**：大幅改写已有图谱或报告时，保留 Codex 原版（如 `*-source/`）供对照溯源，不覆盖历史归档。

### 2. 读者定位与「三类词分治」
目标读者是**有领域背景、但没读过本仓源码的工程师**（既不是源码作者，也不是零基础小白）：

| 词类 | 典型示例 | 处理方式 |
| :--- | :--- | :--- |
| **① 业内标准工程术语** | `LRU`、`Tiling`、`Roofline`、`L0A/L0B/L0C`、`1F1B`、`OOM`、`NUMA`、`H2D/D2H`、`Kernel 启动开销` | **直接保留**，保持工程信息密度 |
| **② 项目私有源码符号** | `CompactModelIR`、`estimate_compact_costs`、`formal-2.7-numa3` | **移出标题与主句**，留给源码锚点、附表或括号注释 |
| **③ 自造压缩词 / 幼稚比喻 / PPT 黑话** | 自造词：「模型方言」「局部绑定」「片段成本目录」「训练活跃量」<br>幼稚比喻：「备忘录」「切砖块」「矩阵口粮盒」「大管家」<br>营销/PPT 黑话：「破局方式」「赋能」「抓手」 | **全部清零**，改写为直白的工程语义（如「应对方式」「优化手段」） |

### 3. 结论先行 + 契约化扫读结构
- **先给核心判断，再给展开证据**：报告/页面顶部必须有 3 秒可读的结论区（数据报告配数据驱动 KPI 卡片；文档配一句话结论 + 核心对照表；图谱配清晰视角引导）。
- **拒绝「以及」长散文**：多入参、多出参、多条件禁止拧成一句长句，必须拆成多条列表并标清**数据结构形态、字段或物理单位**（如 `recompute_op_ids: tuple[str]`、`dict[op_id → float 秒]`、`1 MB → 65.5 GB`）。
- **去重复废话**：删除顶部说明与步骤之间的重复叙述、输出栏里与箭头重复的「送往 / 汇入 XXX」、以及无价值的命令流水账。

### 4. 机器校验 + 强制目视终检（不止信脚本 Pass）
Codex 往往在 JSON/CLI/单测通过后即交付，但视觉与交互缺陷必须靠人眼复核：
- **HTML / 图表 / SVG 产物**：必须用无头 Chrome / `visual-check` 在真实桌面视口（如 `1440px` 宽）渲染截图，并用视觉方式**亲自打开图片逐张检查**；同时检查控制台 0 JS 报错。
- **重点扫雷清单**：标题异常折行、曲线或文字标签重叠压线、图例遮挡控件或数据、CSS 规则覆盖 `[hidden]` 导致冗余控件泄露、列头双编号（如 `01 / 1 ·`）、非人类友好单位（如 `0.001 GB` 未转为 `1 MB`）、跨数量级数据未提供对数刻度。

### 5. 成品与构建物分离交付
- 禁止把给人打开的最终成品与几十个 JSON 收据、`review-*` 调试目录、临时日志混在隐藏目录或根目录。
- 按 **人看成品（显式干净目录） / 源码依赖 / 机器构建物与归档（`.archify/` 或 `archive/`）** 三分离整理，并维护一份全链接校验通过的唯一总索引。

---

## 二、按 Codex 产物类型路由专项清单

收到具体 Codex 产出物时，先识别产物类型，读取对应专项参考后再动手：

| Codex 产出物类型 | 读取专项参考 | 配套脚本 / 验证动作 |
| :--- | :--- | :--- |
| **Archify 架构 / 数据流多图套件** | [Archify 图谱精修规范](references/archify-atlas.md) | 运行 `scripts/audit_atlas.py` + `archify.mjs finalize` + `visual-check` 1440×900 截图目视复核 |
| **交互式仿真数据 / 性能曲线 HTML 报告** | [数据报告 HTML 精修规范](references/data-report-html.md)（与 `markov-html-slide-skill` 联动：新建选模板走前者，对 Codex 既有产物精修或派生线性简报走本规范） | 改模板 → 跑原构建脚本（如 `build_report.py`）→ `node --check` 语法与映射校验 + 无头 Chrome 多视图截图 |
| **Markdown 技术方案 / 分析 / 验收报告** | [Markdown 工程文档精修规范](references/markdown-report.md) | 核对数据表与结论一致性、清理源码腔与冗余过程日志、校验全部文件链接有效 |
| **其他产出（SVG 图件 / 汇总表 / 索引）** | 直接遵循上方「五条通用精修铁律」 | 渲染导出为 PNG 肉眼复检版式与文字边界 |

---

## 三、标准精修工作流（4 步闭环）

1. **只读诊断（先看现状，不盲改）**
   - 识别构建链（找模板、数据文件、重建脚本），确认实测数据来源。
   - 若为可视化 HTML/SVG，**先截现状图（before）**并亲自查看，列出全部体验/表达/结构痛点。
2. **定点重构（守红线，改上游）**
   - 在模板、JSON 源或文档正文中逐项落地通用铁律 + 对应专项规范，不改动底层实测数据。
3. **重建 + 自动校验 + 目视复检**
   - 运行原构建脚本重新生成成品；跑专项质检脚本（如 `audit_atlas.py`）和零报错检查。
   - 截取改后画面（after）逐页目视检查；只要发现任何压字、错位、遮挡、样式漏控，立即修完再截一轮，直到视觉干净。
4. **收口交付**
   - 保持目录整洁、链接有效；简明汇报改动点、数据一致性校验结果与目视复核发现并修复的问题。
