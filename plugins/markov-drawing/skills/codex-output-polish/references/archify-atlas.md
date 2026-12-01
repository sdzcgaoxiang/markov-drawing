# 专项 1：Archify 架构 / 数据流多图套件精修规范

适用于优化 Codex 产出的 Archify 交互式 HTML 架构图、数据流图及多图对照套件（`before` / `after` / 内部展开图 / 总入口 `index.html`）。

---

## 一、专项检查清单（6 项硬标准）

1. **过程卡「1 句定位 + 接口契约列表」**
   - 顶部 `explanation` 只写 1 句定位（Why / What），不复述下方 `steps`。
   - `process.inputs` 与 `process.outputs` 凡涉及 ≥ 2 个数据对象，拆成多条数组元素（渲染为 `<ul><li>`），禁止用「以及」拧成单条长散文；每条注明数据结构形态、字段或单位（如 `recompute_op_ids: tuple[str]`、`dict[op_id → float 秒]`）。
   - `outputs` 清零「送往 / 汇入 / 送入 XXX」等与箭头重复的流向废话。
   - 画布小字 `sublabel` 统一口径：数据流图写具象算例值或数据形态（`1 套层模板 × 126 层`、`8 段 · 模板耗时 × 段内层数`）；架构图写核心机制。

2. **改造前后并排对照：锁定「零删减同位骨架」**
   - `before` ↔ `after` 成对图中，所有未删减的公共宿主模块必须锁死**完全相同的 `(stage, row)` 坐标与命名**。
   - 严禁左右两图切换抽象维度（例如 `before` 按前向/反向/重算拆块，`after` 改按后端机制拆块），导致旧模块“凭空消失”引起误解。
   - 新增插件/旁路只叠入预留空白槽；主路径与回退路径共用同一引擎时必须**同名**，仅用 `tag` / `sublabel` 标明角色变化（如 `回退接管：同图 02`）。

3. **归属配色、分区框与「透镜」三件套同步**
   - 借用 Archify 内置 `type` 色槽（`frontend / backend / database / cloud / security / external`）表达自定义业务归属时，**必须三处同步配置**：
     1. 节点 `type`、必要时的 `emphasis: true` 与架构图嵌套 `boundaries`；
     2. `meta.legend.entries` 业务图例说明；
     3. `meta.translations["viewer.kind.<type>"]` 覆写全部用到的类别名——**严禁点开右下角「透镜」后露出默认的“安全 / 云服务 / 前端 / 后端”**。
   - 跨图（架构图、数据流图、内部细节图）对同一业务归属保持同一套色槽映射。

4. **双向 `#focus=<id>` 钻取与同类引擎对称展开**
   - 主图与细节图在入口和出口成对配置 `drilldowns`，链接带 `#focus=<node_id>`（如 `tilesim-internals.html#focus=local` ↔ `after-dataflow.html#focus=eng` / `#focus=merge`）。
   - 若主路径与回退路径各有独立计算内核，对称提供内部展开图并在总入口 `index.html` 并列挂载。

5. **静态质检 + `finalize` + 1440×900 截图目视复核**
   - 运行本技能配套脚本扫描硬伤：
     ```bash
     python3 <this-skill-dir>/scripts/audit_atlas.py \
       --dir <archify-json-dir> \
       --pair before-dataflow.json after-dataflow.json
     ```
   - 跑 `archify.mjs finalize` + `visual-check`，并**肉眼打开 1440×900 截图**专查 4 类机器门禁常漏瑕疵：主标题折行、`stages[].label` 手写数字前缀导致双编号（`01 / 1 ·`）、图例撞右下角缩放条、跨列绕远交叉线。

6. **成品与构建物三分离**
   - `diagrams/<slug>/` 仅放干净可打开 HTML；`diagrams/<slug>-source/` 只读保留 Codex 原版并互链切换；`.archify/` 仅留 JSON、收据、`review-*` 与历史归档。

---

## 二、三方文案对照（正反例）

| 场景 | 反例 A：Codex 源码腔 + 自造词 | 反例 B：过度小白比喻 | 正例：标准工程口径 |
| :--- | :--- | :--- | :--- |
| **折叠模型层** | `CompactModelIR`：模型方言与局部绑定、唯一模板层 + 重复数 | 把一百多层写成“一份菜谱加份数” | **折叠模板模型** · `1 套层模板 × 126 层` |
| **LRU 缓存** | 查询键由运行时源码目录、目标指纹、算子类型及稳定序列化参数组成 | 查算子计时**备忘录** · 先翻记事本 | **查询 LRU 缓存** · `4096 项 · 重算常直接命中` |
| **片上缓冲** | `load_data` 将 A 搬入 L0A、B 搬入 L0B | ② 装进**矩阵口粮盒** | **② L1 载入 L0A/L0B** · `MTE1 · 按基础 K 块切分` |
| **重计算入参** | 输入：`重计算计划指定的待重放算子集合，以及对应前向设备/通信耗时。`<br>输出：`该段重计算总耗时，送往单层合账。` | 输入：重算清单和前向时间 | 输入（多条 `<li>`）：<br>- `recompute_op_ids: tuple[str]`<br>- `fwd_costs: dict[op_id → (device_s, comm_s)]`<br>输出：<br>- `recompute_time_s: float` |

---

## 三、关键 JSON 片段模板

### `meta.translations` + `legend` 三件套
```json
{
  "meta": {
    "locale": "zh-CN",
    "translations": {
      "viewer.kind.frontend": "宿主入口",
      "viewer.kind.backend": "宿主流程",
      "viewer.kind.cloud": "外部适配层",
      "viewer.kind.security": "外部引擎内核",
      "viewer.kind.database": "结果与诊断输出",
      "viewer.kind.external": "硬报错终止"
    },
    "legend": {
      "entries": {
        "emphasis": { "label": "宿主 / 适配主线" },
        "security": { "label": "调用外部引擎内核" },
        "dashed":   { "label": "回退或硬报错" },
        "database": { "label": "结果与诊断输出" },
        "default":  { "label": "辅助数据流" }
      }
    }
  }
}
```

### `process` 接口契约卡 + 双向 `drilldowns`
```json
{
  "id": "eng",
  "type": "security",
  "tag": "外部内核",
  "emphasis": true,
  "label": "ENG 内核仿真",
  "sublabel": "仿真 + μs→s + 写缓存 · 钻图 05",
  "stage": 2,
  "row": 2,
  "explanation": "调用外部 ENG 核执行芯片流水模拟并结算启动开销，换算为秒、写回 LRU 缓存并交回宿主。",
  "drilldowns": [
    { "href": "tilesim-internals.html#focus=local", "label": "钻取图 05：矩阵乘内部全链路", "diagram_type": "dataflow" },
    { "href": "after-architecture.html#focus=eng",  "label": "查看图 03：外部内核架构位置", "diagram_type": "architecture" }
  ],
  "process": {
    "inputs": [
      "未命中缓存的标准 ENG 查询字典（dict: op_type, shapes, dtype, phase）",
      "目标芯片配置对象与只读外部运行时句柄"
    ],
    "steps": [
      "调用对应芯片家族的 ENG 算子模型跑硬件时间轴模拟，并叠加一次 Kernel 启动开销（μs）。",
      "校验全部耗时有限非负，乘以 10⁻⁶ 换算为秒，回填 4096 项 LRU 缓存。"
    ],
    "branches": [
      "MemoryError / 参数异常 / 非法数值 → 回退至 Roofline",
      "缺核心运行依赖 → 硬报错终止"
    ],
    "outputs": [
      "标准秒级设备成本对象（total_s, kernel_body_s, launch_overhead_s, unit_times_s）"
    ]
  }
}
```
