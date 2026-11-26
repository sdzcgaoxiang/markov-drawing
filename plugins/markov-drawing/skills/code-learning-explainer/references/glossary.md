# 名词库

条目给出讲解时的首选词、适用范围和出处。补充条目时，记录用户明确指定的用词，或能在相关项目文档和源码里核对的用词。

| 首选词 | 含义和用法 | 出处 |
| --- | --- | --- |
| **计时** | 用模型估算这一步在设备上要花多久。例：“TileSim 给这个算子计时。” TileSim 和训练仿真的 README 也用“估时”描述这个动作，讲解里统一写“计时”。 | 用户约定。大芯片 README（`大芯片/README.md:5`）、TileSim Evaluation README（`tilesim-master/core/backend/evaluation/README.md:15`）、训练仿真 README（`open_training_sim/README.md:181`） |
| **计时模型** | 决定怎样估算设备耗时的模型。例如推理仿真里的 Roofline 和 Flow。 | 推理仿真 README（`open_infer_sim/README.md:3`） |
| **硬件实测** | 在真实设备上运行并测量。结果写“实测耗时”或“实测周期数”，注明硬件和工况。用秒表或程序计时器测整个仿真程序时，写“仿真程序运行耗时”。 | TileSim 硬件精度基线 README（`tilesim-master/tests/ut/core/backend/tile_op_costmodel/ascend_c_api_accuracy_baselines/README.md:3`） |
| **训练仿真程序** | TileSim 接入场景下指 Markov Training Sim。它接收训练配置并调用计算后端，讲解中直接用这个名字指代“宿主”。 | 训练仿真 README（`open_training_sim/README.md:3`） |
| **TileSim 适配器** | 指 `LocalTileSimBackend`。把训练仿真的算子参数和硬件信息转换成 TileSim 能接收的输入，再把计时结果交回训练仿真程序。 | 适配器实现（`open_training_sim/mk_training_sim/extensions/tilesim/backend.py:208`） |
| **工程可达模型（ENG）** | TileSim 中结合具体实现进行计时的模型，考虑数据分块、搬运、同步和流水重叠。 | TileSim README（`tilesim-master/README.md:39`）、算子目录 README（`tilesim-master/ops/README.md:54`） |
| **理论极限模型（THEO）** | TileSim 中根据总计算量、总搬运量等评估性能上限的模型。 | TileSim README（`tilesim-master/README.md:40`）、算子目录 README（`tilesim-master/ops/README.md:55`） |
| **回退** | 当前后端给不出结果时，改用已有的处理路径。以 TileSim 接入为例，训练仿真程序用算子自带或默认的公式继续计时。 | README 中的用词（`open_training_sim/README.md:166`）、已有公式的调用处（`open_training_sim/mk_training_sim/engines/cost/analytical.py:389`） |
| **候选配置** | 搜索时拿来比较的一组设置，例如一组训练并行策略。第一次出现可以解释成“一组拿来跑仿真的配置”。 | 训练仿真 README（`open_training_sim/README.md:9`） |
