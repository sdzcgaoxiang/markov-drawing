---
name: markov-html-slide-skill
description: Use when creating or editing browser-based HTML slides or linear technical briefings for simulation results, hardware benchmarks, or engineering reviews, especially when interactive charts, hardware topologies, tables, and conclusions need clear presentation.
---

# Markov HTML 技术汇报与交互简报

用浏览器可直接离线打开的 HTML 呈现技术汇报与实测结果。延续用户给的页面比例、参考版式和讲述顺序；未指定时，根据汇报目标在下方的**多模板体系**中选用最匹配的一种。

> **来源说明**：本技能的交互式仿真结果报告底座（`assets/html-report-template.html` 与逐页汇报主干）源自**王喆**的绘图技能；在此基础上扩充了「系统实测与拓扑联动简报」「多流调度时间轴与资源水位对比」模板及通用工程绘图规范。

---

## 一、多模板选型

按汇报任务选择对应模板，不要在同一页混用冲突的版式语言：

| 模板 | 入口 / 参考 | 适用场景 | 核心特征 |
| :--- | :--- | :--- | :--- |
| **模板 1：仿真结果交互汇报模板**（王喆底座） | [html-report-template.html](assets/html-report-template.html) | 仿真参数扫描、多策略对比、逐页汇报、需要全量点表筛选与 CSV 下载的场景 | 章节导航、筛选器、主图、选点拆解、逐点表、统计附录；内置虚构样例数据演示交互 |
| **模板 2：系统实测与拓扑联动简报** | [系统实测与拓扑联动简报规范](references/system-benchmark-briefing.md) | 硬件实测评估、瓶颈根因拆解、多阶段实验收口，需要「一页线性讲透」的评审简报（如 `关键结论.html`） | 首屏三栏目标卡 + KPI + 分界条、`PART 01..N` 色带、右侧独立标注列对比柱状图、高保真硬件拓扑联动（带「展开拓扑细节」开关）、异常波形锚点直跳根因卡片 |
| **模板 3：多流调度时间轴与资源水位对比** | [multistream-timeline-template.html](assets/multistream-timeline-template.html) · [规范](references/multistream-timeline-briefing.md) | NPU/GPU 多流并发调度与 HBM 峰值分析：如推理 Chunked Prefill 拆块、PD 分离 KV 外传、训练激活 D2H/H2D 卸载、通信-计算重叠诊断 | 四方案同轴总览（点击联动）+ 单方案三流精确时间轴与跨流事件箭头 + 同轴同步 HBM/分配器水位阶梯曲线 + 撞车/空泡贯通高亮 + 浅/深色纯离线内联样式；内置推理拆 Prefill 与训练卸载两组样例 |

- **通用绘图与排版细则**：所有模板统一遵循 [HTML 技术汇报通用绘图与排版规范](references/chart-and-layout-guide.md)（含右侧独立标注列、主指标锚定 Bound 线、强对照高亮框、统一拓扑风格、去黑话与图例零歧义）。
- **与 `codex-output-polish` 的联动**：
  - 从零新建 HTML 汇报页或搭建新模板时，优先使用本技能；
  - 对已有 Codex 产出的全量 HTML 报告做二次视觉精修、去源码腔，或从中派生线性简报页时，配合调用 `codex-output-polish`（专项 2：`references/data-report-html.md`）执行构建链防呆与无头浏览器目视终检。

---

## 二、使用各模板

### 使用模板 1（仿真结果交互汇报模板）

制作仿真结果汇报时，打开 [交互结果报告模板](assets/html-report-template.html) 查看现成的章节导航、筛选器、主图、选点拆解、逐点表和统计附录。模板可离线打开，内置两组虚构数据演示交互。

- 复用时先复制模板到交付目录。保留适合本次汇报的图表区块，按实际任务调整标题、筛选项、指标和单位。逐页演示时，按每页的主要判断拆分这些区块，再接上翻页和锚点。
- 使用完整交互时，更新 `script#data` 里的 `points`、`layouts`、`pointDetails`、`workload` 和 `downloads`。图表、逐点表、统计和 CSV 都从同一批结果构建。单方案可省略 `alternateReport`。填入真实结果并核验后，将 `isExample` 设为 `false`。

### 使用模板 2（系统实测与拓扑联动简报）

制作面向工程评审的线性实测简报时，遵循 [系统实测与拓扑联动简报规范](references/system-benchmark-briefing.md) 与 [通用绘图与排版规范](references/chart-and-layout-guide.md) 组织页面：

- **从已有全量报告派生**：保留原 `index.html` 与原始归档，用独立构建脚本读取同一份 `data.json` 生成简报页（如 `关键结论.html`），两页互相提供跳转入口，确保数据同源。
- **从零新建**：按 `PART 00`（三栏首屏 + KPI + 分界条）→ `PART 01..N`（分阶段实验图与异常锚点跳转）→ 根因与高保真硬件拓扑联动板 → 最终工程标尺表的顺序搭建单页离线 HTML。

### 使用模板 3（多流调度时间轴与资源水位对比）

分析 NPU/GPU 多流并行调度与 HBM 显存水位（如推理 Chunked Prefill 拆块、PD 分离异步 KV 传输、训练激活卸载 D2H/H2D 掩盖与分配器记账）时，复制 [多流调度时间轴模板](assets/multistream-timeline-template.html) 并参考 [多流调度时间轴规范](references/multistream-timeline-briefing.md)：

- **替换数据驱动全页**：更新脚本内 `REPORT_DATA`（各场景的 `maxT`、`lanes`、`resource`、`schemes`、对照表与审校备忘），填入真实实测或结构推演数据后将 `isExample` 设为 `false`。
- **保持同轴与上下对齐**：所有对比方案共用同一 `maxT` 横轴，确保图 2 三流色块、跨流箭头与下方 HBM 阶梯曲线在像素级严格对齐。

---

## 三、组织内容

1. 先确认汇报给谁看、要支持什么判断、使用哪批数据。首页交代关键结论及范围，正文按听众需要理解的顺序展开。现有稿件优先做定点修改。
2. 每页/每节围绕一个工程判断。用一句结论式标题、一张主图或短表、必要的对比工况支撑它。读者需要逐步查阅的候选、明细、完整条件和来源放在附录或完整明细页，并从对应结论处链接过去。
3. 图表和读数来自同一批可追溯数据。比较时对齐工况、指标和单位，标明基线、分母、样本范围和缺失状态。用实际采样点构成曲线，避免把空档读成实测趋势。阶段结果明确写出覆盖进度。

---

## 四、页面与交付校验

1. 主图占据页面主要空间。统一标题、图例、单位和颜色的含义，用页内标注指出关键点（横向柱状图采用右侧独立标注列防撞字）。图表轴、标签和表格在 `1440px` 桌面演示尺寸下清晰可读。
2. 逐页幻灯片模式提供前后翻页和键盘方向键导航；线性简报模式提供吸顶阶段导航与异常现象锚点跳转。所有交互默认画面直接呈现该页核心结论（如默认开启 Bound 参考线、默认收紧至主线曲线集）。
3. 交付可直接离线打开的 HTML，按用户要求将数据、字体和运行资源内嵌或一并交付。需要打印或导出时检查分页和比例。
4. 在浏览器逐页/逐段检查标题、图表、页序、键盘操作、深链、窄屏、文字溢出与零控制台 JS 报错。抽查关键读数和比较条件。离线交付时断网打开首屏、任意正文页和附录，验证全部交互联动正常。
