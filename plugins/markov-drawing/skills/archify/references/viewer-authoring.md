# Optional viewer capabilities

Architecture, Workflow, Sequence, Dataflow and Lifecycle nodes may carry optional plain-text `explanation` (1–1200 characters). The focused Semantic Passport offers Explain; prose stays outside canonical SVG and visual exports. Omit the field when the existing label, sublabel and sources are sufficient.

Omit `meta.animation`. The Viewer’s Live/Still button controls playback, and the Viewer starts in Still when the reader has no saved preference.

### 用节点讲代码的处理过程

讲解仓库代码时，在 Architecture、Workflow、Sequence、Dataflow 和 Lifecycle 中，给需要展开的节点填写可选的 `process`。单击节点即可看到处理过程和现有源码引用。按实际代码填写输入、步骤、分支和输出去向。沿用节点的 `sources` 指向入口和关键判断。旧图可继续使用 `explanation`。

```json
{
  "process": {
    "signature": "estimate_phase(ctx)",
    "inputs": ["当前阶段的算子、局部形状、精度和目标硬件"],
    "steps": ["将训练配置中的硬件映射到 TileSim 目标。", "翻译算子参数并查缓存。"],
    "branches": ["命中缓存时复用计时结果。", "未命中时调用工程可达模型（ENG）计时。", "找不到目标时返回回退原因。"],
    "outputs": ["训练仿真程序收到设备耗时，或根据回退原因使用已有公式继续计时。"]
  }
}
```

- `steps` 和 `outputs` 写成非空字符串列表。按需填写函数签名、输入和分支。分发、过滤和排名也可按同一格式说明判断依据和处理结果。
- 有对应运行记录时可附 `observation`，填写 `run`（运行或候选标识）、`result`（记录到的分支或数值，含单位）、`source`（日志、结果文件及定位信息）。教学算例在步骤中标明“假设”，源码推导在分支中写出条件。
- 绘制接入前后对照图时，共有模块沿用稳定 ID、名称和位置，数据流沿用同一组输入。通过 `href` 或 `drilldowns` 从主图节点进入同目录子图，让读者沿同一路径返回。

### Cross-diagram navigation (overview → module → detail across HTML artifacts)

- Targets are same-directory `filename.html` only (optional `?` / `#`). No `../`, `/`, or schemes.
- Node `href` is sugar for a one-entry list (label defaults to the node label). `drilldowns` wins if both are present.
- For one or more children, a single click opens the Passport without moving the diagram. The Passport lists child diagrams and offers Locate node when the reader wants to zoom in.
- Ctrl/Cmd+click or double-click opens the first child. Returning in the same tab restores the selected node, zoom, pan and scroll position captured on departure.
- Child diagrams may set `meta.parentHref`. The header Back control appears when `parentHref` or URL `?from=` is present.
- Examples: sibling pair `examples/drilldown-platform.architecture.json` ↔ `examples/drilldown-integrations.architecture.json`; multi-child `examples/drilldown-overview.architecture.json`.

Read `references/viewer-runtime.md` only when the user explicitly asks for Share Cards, Route/Reach cards, motion, deep links, presentation, search/focus, or another Viewer Runtime feature.
