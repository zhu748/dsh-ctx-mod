# DSH 宿主接入设计

> 本文保留 v0.1.0 原始设计与宿主源码定位，部分行为已在 v0.2.0 改进（包括 PTC、压力、回退、阈值与面板、持久化和预设派生）。**新版行为参见 [CHANGELOG.zh.md](CHANGELOG.zh.md)、[README](../README.md) 和回归证据。**


针对上游 [0.4.1-alpha.2，commit `361c7c0`](https://github.com/deepseek-ai/deepseek-harness/tree/361c7c02f1cdfd9afb63042cbbdf7f909d127754)。这是开发预览 API，不是对全部版本的兼容承诺。所有改动均在本独立插件；不改 DSH、不修改上游的包文件。实际运行结果另见项目验证报告。

| 宿主证据 | 本插件的处理 |
|---|---|
| [CompactionEngine 接口和 checkpoint 来源](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/compaction/compaction/src/index.ts) | Cordis 注册 `ctx.compaction`，不劫持模型请求。原生 `/compact` 与本插件的 `/ctx-mod compact` 调用同一服务。 |
| [BasicCompactionEngine：构造、钩子、模型元数据、手动入口](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/compaction/compaction-basic/src/index.ts) | 继承官方引擎，关闭其固定配置的自动监听；插件在 `agent/pre-step` 与 `agent/request-finish` 读取实际设置。正常路径的 `summarize` 是纯代码交接而非模型请求。 |
| [原生 range 选择、维护锁、写入事务、失败/崩溃识别](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/compaction/compaction-basic/src/region.ts) | 不自己改消息数组。自动压缩仅选已回答的、工具调用与结果成对的前缀；手动压缩使用宿主自己的空闲维护。交易依次写 `compaction/start`、`compaction/summary`、替换 surface 的 `user/message`、`compaction/end`；原消息仍在追加式日志。窗口序号按 checkpoint 生效而推进。 |
| [会话 API，含 readEvents、请求头、surface](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/core/session/src/session.ts) | 只依靠当前会话 ID 和 DSH 已接受的事件，使用 `readEvents()` 形成可重建索引。不使用宿主调试日志或捕获私有推理流。跨窗口保持同一个 Session。 |
| [官方手动压缩与真实宿主服务的测试](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/packages/compaction/compaction-basic/tests/manual-compaction.spec.ts) | 保留其空闲/忙碌、abort、非缩小的检查点拒绝、读写失败以及落盘后释放新输入等行为。 |
| [Web 原生设置页面及客户端模块规范](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/cookbook/adding-a-settings-card.md) | Web 客户端包与宿主服务分离。页面调用经过 DSH 授权的当前会话命令；跨端文字控制面板不依赖 Web。 |

### 阈值的精确定义

比例取值 5% 至 95%。令 `W` 为目标路由通过 `llm.resolveModelInfo()` 声明的上下文窗口，`R` 为当前有效请求的显式输出上限或该路由的 `defaultMaxTokens`（缺失时 0）。触发数为 `max(1, min(floor(W × ratio), W − R))`，比较量是宿主 `tokenMeter.measure(session, header).totalTokens`。它是**估算**，不是收费 token 或推测的精确 tokenizer 统计。触发点是 DSH 的安全步骤边界，不是在输出生成到一半时中断。大而尚未提交的用户输入仍可能触发模型的 context-overflow。

切换模型时按目标提供方/模型重算，不把原适配器的默认输出限制带过去；若新适配器未报告可用容量，显示具体原因，不拿旧窗口冒充。即使配额/用量相同，也不会代用户接入其他提供方、收集 API 密钥或处理缓存。日志中可能看到「已缩小，但仍在阈值以上」：不可消掉的工具 schema、system prompt 或未回答的新输入可能大于用户选的阈值，成功压缩并不等于一定已低于该自定义软阈值。

### 作用域

阈值与回退开关作用于同一插件数据目录，历史与日志按会话隔离。原生 DSH 命令授权针对该会话；请只向可信任的协作者授予命令执行权限。互不信任的用户应运行相互独立的 DSH_HOME 和插件数据目录，避免一方更改另一方的全局设置。

### 换窗与回退

- 模型通过 `ctx_context(action="new")` 请求，下个安全步骤才执行。需先记录有效账本，没有新账目不得重复索取。同一会话按持久 checkpoint 追踪每小时最多 4 次；一般需距上个 checkpoint 有 30 次已结算的模型请求（`assistant/message` 或 `assistant/attempt`，不是 30 次工具调用）。达到此模型的实际阈值时才跳过请求数冷却。手动强制、正常自动压力和提供方溢出恢复与模型主动申请互相区分。
- 默认不调用备用摘要模型。若确需允许**宿主额外模型请求与可能的费用**，用户显式执行 `/ctx-mod fallback on`。仅在已确认原日志完整、而账本覆盖不足时回退到 DSH 原生摘要，输出上限 2048 tokens，若不能提供至少 128 tokens 则拒绝该模型请求；仍使用宿主适配器、取消信号和完整提交检查。关闭：`/ctx-mod fallback off`。模型主动申请换窗不因开启降级而豁免账本新鲜度。写盘失败、权限错误、原始记录缺失及取消均不会通过该路径绕过。发起回退和最终结果是两条不同的审计事实。
- 检查点不复制完整字节级附件或思考过程。检索模式针对本会话已接受的用户文本、工具参数与可见工具结果；`raw` 为索引的原始可见结构块。文件锚点基于宿主实际成功 read 的片段，而不是擅自读取运行 DSH 服务的机器；当工作区和服务器不同或文件已变更，模型应按所附路径重读。

