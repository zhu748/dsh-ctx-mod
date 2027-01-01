# 设计与上游对照

> 本文保留 v0.1.0 原始设计与宿主源码定位，部分行为已在 v0.2.0 改进（包括 PTC、压力、回退、阈值与面板、持久化和预设派生）。**新版行为参见 [CHANGELOG.zh.md](CHANGELOG.zh.md)、[README](../README.md) 和回归证据。**


源基线：[ctx-mod 0.2.0](https://github.com/wdsewdser-bit/claude-code-mods/tree/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod)；[DSH 0.4.1-alpha.2](https://github.com/deepseek-ai/deepseek-harness/tree/361c7c02f1cdfd9afb63042cbbdf7f909d127754)。两个项目都是 MIT。可执行 JS 形式保留原版的 ledger、decisions、history helper、flow、handoff、workset 和 types 等纯逻辑；其余按宿主约束重写。没有打补丁到 DSH 源码。

| 能力 | 此移植的处理 |
|---|---|
| 压缩接入点 | `src/host/index.js` 继承 [BasicCompactionEngine](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/compaction/compaction-basic/src/index.ts)；用覆盖的 summarize 钩子返回模板文本，未标记 llmStreamCall。保留宿主原生事务、非增长检查、surface 稳定性检查、shadowedSeqs、手动空闲锁与 checkpoint 记录；不伪造助手消息、不开新 Session。 |
| 显式选择安全范围 | 自动选择按 surface **位置**而非 seq 数值选已回答的前缀。保留系统头、未回答的最新提示和未消费的工具尾部，不拆 tool call/result。状态在 await 期间变化则拒绝替换。 |
| 任务状态 | `src/core/ported/ledger.js` 直接移植验证、继承、首页与查询逻辑。不允许把本插件读账工具当成完成证据。不把自动提取的规则当作对代码修改的证明。 |
| 原文与编号 | `src/store.js` 增量读取 `session.readEvents(begin,end)`，存语义角色、公示文本、连接同一 tool call 的原参数、路径/窗口/来源。当前索引和游标同一 SQLite 事务；跨调用可继续补建。文本不因交接预算而删除，分页取出；原版使用分段 JSONL+大字段侧文件，本版用 SQLite。只收集已经进入 DSH 日志的数据；不复制模型隐藏推理、私有工具 meta、图像字节或对话之外的文件。若宿主自己的 tool/spill 已在入日志前截断/外存，插件不会虚构缺失原文。 |
| 请求、决定与交接 | 使用原版 [decisions](https://github.com/wdsewdser-bit/claude-code-mods/blob/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod/hooks/lib/decisions.ts) 及中英文规则、[handoff](https://github.com/wdsewdser-bit/claude-code-mods/blob/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod/hooks/lib/handoff.ts)、[flow](https://github.com/wdsewdser-bit/claude-code-mods/blob/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod/hooks/lib/flow.ts)、[workset](https://github.com/wdsewdser-bit/claude-code-mods/blob/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod/hooks/lib/workset.ts)。工具索引、超长文本残余、用户原句与任务分区、子代理/转交历史跟随证据；不把历史派发宣传为“当前在线子代理”。 |
| 门槛与恢复 | 当前窗口记账须覆盖最新真人请求，手动/模型申请最多 5 个后续业务工具结果且无未记账写操作，自动最多 25 个。失败记账禁止同批再换；跨进程事务+乐观检查防账本覆盖。费用/可用性取舍：默认拒绝而非调用宿主摘要，显式允许时只有过期账本可回退。 |
| 阈值与频率 | 原版按 400k 窗口和绝对三级门槛；DSH 按当前模型窗口比例、有效输出预留与步骤边界计算。接近触发线会提醒记账；不照搬 200k/300k/350k。模型自申请有新鲜度、30 次请求/压力例外与每小时 4 次保护；手动/压力/溢出路径与模型自申请不同。 |
| 原文证据边界 | 工具结果不会在返回前假定它的最终事件编号；模型通过 ctx_history 搜索实际已提交的 #seq。默认跳过合成背景和插件内部调用；按 door 或 tool 可精确筛选。账本 archive:N 以窗口而非原版字节翻页。文件锚点来自可靠的宿主历史 read 片段而非直接打开当前磁盘，路径/片段不一致时省略，先重读再改。 |
| 窗口与模型 | 小窗口按安全预算生成简交接，不能安全缩小时保留原内容；没有硬编码供应商窗口。模型接入、权限、账单、配额、认证由 DSH 负责。 |
| 刻意不移植 | cache-keeper 耦合、前缀缓存/保活、冷缓存扣留与附件重发、供应商配额猜测、缓存重建成本、Claude Desktop 专属启动优化。不实现另一个小模型作为后台笔记员/补账器；用户可用正常主模型主动记账。未承诺跨会话全局搜索、自动 30 日清理或同一 Web 会话动态换 preset。 |

## 数据一致性

1. 在账本/历史工具、生成交接或查日志时，从上次持久化游标分批读取宿主日志，按会话及不可变 seq 投影。宿主记录号有缺口或日志变短时不继续盲写；同会话 id 与不同创建时间视作不安全。
2. 先写审计 start 并核实数据与最新记账。获取的证据只是输入材料；允许替换不是提交成功。
3. 仅 DSH 可以追加一组 compaction/start、compaction/summary、替换 checkpoint、compaction/end 及实施配对检查。插件重启按实际 checkpoint 而非 start 计算窗口。
4. 宿主返回后重新用 tokenMeter 测量实际上下文，记录成功、未改变或错误并关联真实 compactionId。中断时不伪造数字。底层数据根完全不可写时也可能无法持久记录错误，此时以宿主可见命令错误、控制台和宿主日志为准。

## 为什么 Web 需要选择预设

Headless 的原版压缩器是根容器中的 compaction-basic，而 Web 内置 Agent Mode 将其包在每个 preset 的独立 compaction 服务域。给 Web 全局另挂一个 engine 会形成两套策略；覆盖整个内置 preset 却会影响用户既有模式。因此组合包按该版本官方 PTC 模板新增「CTX 编码」，保留原预设和正在运行的会话，仅在新预设内替换压缩服务。自定义 SDK/preset 若要使用，须在其自己的 compaction 隔离组内把对应服务行换为 dsh-ctx-mod/engine；自定义组合不属已验证的默认入口。
