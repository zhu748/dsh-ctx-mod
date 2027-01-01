# dsh-ctx-mod

**在同一个 DSH 会话里继续长任务。** 模型把阶段进展、证据和下一步写进账本；上下文到阈值时，插件用代码把账本、用户决定、文件工作集和最近对话拼成交接，交由宿主替换已经回答的历史。通常不需要第二次模型调用。报错原文和命令参数仍可按稳定编号检索，不必重跑命令。已经压缩的图片可按原消息编号与图序号重新送到支持视觉的模型。

这是 [Claude Code ctx-mod](https://github.com/wdsewdser-bit/claude-code-mods/tree/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod) 的非官方 DSH 移植，不是截断器、代理服务器或模型供应商。版本 **0.0.2**（历史图片索引、原生回看及独立全面复审版，继承 GitHub v0.0.1 全部核心压缩功能）。兼容范围刻意锁在 **DSH 0.4.1-alpha.2**；别在未验证的版本上强制忽略兼容性检查。真实宿主、模拟模型和未验证项见[验证报告](docs/VALIDATION.md)；[变更日志](docs/CHANGELOG.zh.md)、[原版功能对照](docs/PORT-PARITY-0.0.2.zh.md)与[新增故障回归](docs/REGRESSION-VALIDATION.zh.md)。

## 获取源码和安装包

发布页：[GitHub Releases](https://github.com/zhu748/dsh-ctx-mod/releases)。本版如作为离线包交付，直接使用其中的 `dsh-ctx-mod-0.0.2.tgz`；发布后也可在该页面下载同名包与校验文件，或从对应 tag 构建：

```sh
git clone --branch v0.0.2 https://github.com/zhu748/dsh-ctx-mod.git
cd dsh-ctx-mod
npm test
npm pack
```

历史文档中 v0.1.0–v0.4.0 指公开前的离线开发快照，并非 GitHub 已发布版本。若之前用过离线包，见下文备份升级说明。

## 安装

1. 在**运行 DSH 的主机**检查 `dsh --version`、`node --version`。已测 Node 24.24.0、DSH 0.4.1-alpha.2；使用宿主自带包管理器或可运行的 pnpm。如果在用其他 DSH 版本，建议创建独立的测试安装，不要覆盖现有运行时。
2. 下载交付的 **`dsh-ctx-mod-0.0.2.tgz`**；或者进入本仓库运行 `npm pack` 生成相同格式的包。仓库已经包含可运行的 JS 和 Web 客户端，不需要下载模型、编译 TypeScript 或授予安装脚本权限。
3. **在你实际使用的 profile 中**安装。以已有的 Web profile 为例：

   ```sh
   dsh plugin --profile web add ./dsh-ctx-mod-0.0.2.tgz
   dsh --profile web --dump-config
   dsh --profile web
   ```

   在 Web 新建会话时选择 **「CTX 编码」**。它从当前有效的 Agent Mode（PTC）定义派生，仅替换受支持的压缩后端并继承工具和禁用项。若源预设缺失、隐藏、禁用或压缩组被自定义而无法确认兼容，插件拒绝创建新的 CTX 预设，不猜测或重启被禁用的工具。原来的 Agent Mode/Chat 不接管，已有 Web 会话不会被静默迁移。后续继续打开同一个 CTX 会话即可。不要为安装重置现有 profile。

   Headless 则使用自己的 profile：
   ```sh
   dsh plugin --profile headless add ./dsh-ctx-mod-0.0.2.tgz
   dsh --profile headless --dump-config
   dsh --profile headless "继续这个项目，每完成一阶段记账。"
   ```
   对已有 Headless 会话用原来的 `--session-id` 恢复；已有的原始宿主事件按需导入，**不会编造安装前的账本**。以上两种安装择其一，除非两边都需要。环境的模型、授权、网络、支付设置仍由 DSH 管理。

### 让 DSH 模型自己安装（直接复制给模型）

> 请在当前 DeepSeek Harness 实际使用的 profile 中安装 dsh-ctx-mod v0.0.2。项目地址：https://github.com/zhu748/dsh-ctx-mod ，GitHub 发行包：https://github.com/zhu748/dsh-ctx-mod/releases/download/v0.0.2/dsh-ctx-mod-0.0.2.tgz ，校验文件：https://github.com/zhu748/dsh-ctx-mod/releases/download/v0.0.2/SHA256SUMS 。确认发行包可下载并核对 SHA-256；早期离线 v0.0.2 同版本号但不同载荷，不要误用旧包。若用户给了已验明来源的新版离线包，也可直接安装该文件。先检查 DSH 版本为 0.4.1-alpha.2、Node 版本符合 README 要求；取得该安装包并核对随包或 Release 提供的 SHA-256，再通过原生 plugin_manager 或 `dsh plugin --profile <当前profile> add <本地安装包路径>` 安装。不要重置现有 profile，不要擅自安装到其他 profile。完成后核实插件已启用。若安装前已有同号离线版，请比较校验过的 tgz 内 package/src 与实际 profile 安装 src 的文件内容，而不要只报告相同版本号；Web 告诉我如何选择「CTX 编码」会话，Headless 告诉我如何用下方一次性控制入口检查 `/ctx-mod`（不要把斜杠命令当作普通模型提示发送）。如果安装或兼容性检查失败，请报告原始错误而不是强行绕过。

也可手动执行（以 Web profile 为例，只有 v0.0.2 已发布时才使用以下下载地址；离线包直接从校验步骤开始）：

```sh
curl -fL -O https://github.com/zhu748/dsh-ctx-mod/releases/download/v0.0.2/dsh-ctx-mod-0.0.2.tgz
curl -fL -O https://github.com/zhu748/dsh-ctx-mod/releases/download/v0.0.2/SHA256SUMS
sha256sum -c SHA256SUMS
dsh plugin --profile web add ./dsh-ctx-mod-0.0.2.tgz
dsh --profile web --dump-config
```

如果无法下载 Release，可按上面的源码获取方法从 GitHub 已存在的 v0.0.2 tag 克隆、审查并 `npm pack`，再安装生成的本地 tarball。安装插件意味着允许运行包代码，应先核实来源。无需配置 GitHub token 或 npm 发布账户。


## 从 GitHub v0.0.1、早期离线 v0.0.2 或其他离线开发版升级（请先备份）

1. 暂停/退出所有使用该数据目录的 DSH 进程，保留原始 DSH 会话数据、宿主附件存储（包含图片）与插件 `state.sqlite` 所在的**整个私有目录**的备份（包括 SQLite 辅助文件），不要放进公共 Git 仓。
2. 在原 profile 安装新版 tarball（`dsh plugin --profile web add ./dsh-ctx-mod-0.0.2.tgz`，Headless 相应替换 profile）。如宿主提示旧版本已安装，先在关闭旧会话后用其原生升级/移除再安装流程，不手动改 profile 数据。早期离线 v0.0.2 与此次复审 GitHub 发行版同号但内容与 SHA-256 不同；请核对新下载的 SHA-256，并按原生流程移除旧包后从新文件安装，避免包管理器复用旧载荷。版本相同时，可把已通过 SHA-256 核对的 tgz 解到新的临时目录，用 `diff -qr <解包目录>/package/src <DSH_HOME>/profiles/<profile>/node_modules/dsh-ctx-mod/src` 检查实际安装内容（Windows 可对照文件 SHA-256）；仅看 package.json 版本不足以区分两次构建。
3. 0.0.2 将旧数据库升级至 schema v4，保留旧账本与文本历史，新增图片索引。原图由 DSH 原始会话事件及宿主附件服务保管；根据已验证的原始事件回填旧图片编号与元数据，不从占位符或文件名猜测。如果原图被删除或原始会话数据缺失，无法保证恢复。首次打开极长旧会话可能耗时。冲突时停止并报告。
4. 旧全局回退授权不会自动转成新会话的付费摘要授权；新版默认关闭、按会话显式开启。阈值设置仍共享。
5. 若要退回任一旧发行版，停掉新版，先保留新数据，再恢复相应升级前的备份与旧插件包；**不要让 GitHub v0.0.1 或更早离线版直接打开已迁移的 v4 数据库**，应使用升级前备份还原，避免混用不同版本的派生索引。新版产生的账本变更不会凭空合并到旧备份；宿主原文仍由 DSH 保管。

见[历史图片与升级](docs/IMAGE-RECALL.zh.md)以及[旧存储边界](docs/STORAGE-v04.zh.md)。备份应包括宿主附件存储，不只 SQLite。

本轮 40% 默认值及独立复审的具体缺陷、验收方式和原版边界见 [40% 复审报告](docs/AUDIT-40.zh.md)。

## 使用：确认阈值与观察压缩

在启用插件的会话中输入：

| 操作 | 命令 |
|---|---|
| 查看当前模型、总容量、宿主估算占用、生效比例、实际触发 token 数、窗口/模型请求计数、活跃任务与最近日志 | `/ctx-mod` |
| 将触发比例设为 70%，并立即查看当前模型的换算结果 | `/ctx-mod threshold 70%` |
| 空闲时立即尝试压缩 | `/ctx-mod compact`（原生命令 `/compact` 也走同一服务） |
| 强制只尝试确定性模板，不调用摘要模型（兼容原版） | `/ctx-mod switch` |
| 本会话最近 20 条审计记录；含失败与回退 | `/ctx-mod logs` |
| 获取状态与日志的 JSON | `/ctx-mod json` |
| 可选：仅当前会话中账本不足时准许宿主调用摘要模型 / 恢复默认 | `/ctx-mod fallback on` / `/ctx-mod fallback off` |
| 紧急零摘要保底：明确知晓账本不全、愿意按索引核对历史 | 先输入 `/ctx-mod emergency` 看提示，确认后亲自执行 `/ctx-mod emergency confirm` |
| 撤销已被用户明确更正的单条决定 | `/ctx-mod revoke <decision-id> <correction-seq>` |

**Web 面板**：进入「插件 / Plugins」→ 已安装的 `dsh-ctx-mod` → 设置，选择 **CTX 编码会话**。修改百分比并保存；可查看模型、当前实际阈值、surface 占用、预计下一请求与压缩审计。界面的读取通过宿主授权的只读入口，不应在聊天中写入完整状态。多客户端保存发生冲突时先刷新再重试。日志支持分页和明确确认后本地下载；手动压缩需确认当时的回退状态，不能悄悄继承另一客户端后来开启的摘要授权。面板通过宿主命令服务按权限访问选中会话；未获得权限、没有对应命令或读取失败时不会显示为成功。支持原生 slash-command 的文本界面同样支持这些命令；官方一次性 Headless 对位置参数的处理不同，见下文。

默认比例 **40%**，可设 **5% 到 95%**。新安装和从未保存过比例的旧数据目录都使用 40%；已经保存的自定义比例（包括 80%）不变。设置保存在插件数据目录，同一目录下的会话共享；当前会话和以后会话均在**下一次安全的模型步骤边界**重新检查。不切断正在流式生成的请求。每次比较都由宿主提供路由、容量和 token 估算，并计入已接收尚未入账输入、实际可见系统/工具的估算增量：`实际阈值 = floor(min(容量 × 比例, 容量 − 输出预留))`。例如 100,000 窗口、预留 20,000，设置 90% 实际是 80,000。40% 是开始尝试压缩的软阈值，不是硬上限：在小窗口上，仅系统提示和工具说明就可能超过它。没有已回答的历史可安全缩减时，会保留完整的新输入，不为达标而丢弃消息。 如果检查点本身、系统重建和运行时信息重放会抵销预计节省，或固定开销使软阈值本来就无法达到，插件会在确实能缩减下一请求时再自动换窗；接近真实容量上限时仍积极尝试，日志明确说明保持原样的原因。用户配置的 40% 比例与生效 token 阈值并不会被悄悄改高。切换模型或重启宿主时按当前宿主实际配置重算，而不是默认继承旧进程的输出上限；面板区分已有 surface 用量、预计请求占用和实际阈值；后两者不是外部供应商计费 tokenizer。考虑宿主组成请求时晚期输出上限变更，并在安全条件下处理已确认的连续溢出。未知窗口、无效预留时不猜数、不进行基于比例的自动替换；原因写入日志，手动/溢出处理仍需满足各自安全条件。

### 在 Web 中看模型收到的交接正文

成功换窗后，回到**同一个会话的聊天记录**。自动换窗可能折叠在该轮的「已完成」及其活动记录内；展开后点 **「上下文已压缩」**。面板「立即压缩」成功后也回到聊天看这条记录；原生 `/compact` 对应的行标题是 `compact`。右侧栏以 Markdown 显示那一次的交接正文，包括当时实际保留的任务与下一步；它不是另一次模型总结。DSH 发给模型时还会加上宿主的检查点说明和边界标记，侧栏只展示里面的正文。

设置面板用于核对触发原因、方法、压缩前后占用与失败原因，不把会话正文复制进日志或下载。只有真正写入的检查点才有对应正文；「仅裁剪工具输出」、跳过、未变更、失败不等于生成交接。旧版本经 `/ctx-mod compact` 等自定义命令创建的检查点可能没有可点的聊天标记；升级不会重写过去的会话事件。

### 一次性 Headless 的无模型控制入口（原生命令）

官方 `dsh headless` 的普通位置参数是**模型提示**，例如直接执行 `dsh headless "/ctx-mod threshold 70%"` 并不是宿主命令。对于已创建、空闲、已停止其他 DSH 进程的同一个普通 Headless 会话，可以使用随插件安装的一次性 overlay。它仅替换本次一次性 prompt 驱动为宿主命令驱动，并在本次运行中抑制原生目标轮次及可选调度驱动，不更改 profile、不发送额外模型提示，不接管 Web 或其他 preset。仅验证官方 profile，任意第三方启动钩子不在此保证内。

从原会话的工作目录运行（macOS/Linux）：

```sh
control="${DSH_HOME:-$HOME/.dsh}/profiles/headless/node_modules/dsh-ctx-mod/src/panel/headless-control.patch.yml"
dsh --profile headless --patch "$control" --session-id "$SESSION_ID" '/ctx-mod json'
dsh --profile headless --patch "$control" --session-id "$SESSION_ID" '/ctx-mod threshold 70%'
dsh --profile headless --patch "$control" --session-id "$SESSION_ID" '/ctx-mod switch'
```

PowerShell 对应路径写法如下（仅作 Windows 命令示例，宿主实测以报告为准）：

```powershell
$dh = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$control = Join-Path $dh "profiles/headless/node_modules/dsh-ctx-mod/src/panel/headless-control.patch.yml"
dsh --profile headless --patch $control --session-id $sessionId '/ctx-mod json'
```

官方 Headless 没有可选 schedule 模块时，组合日志可能显示 `patch: entry "schedule" not found`，这是该调度驱动不存在的提示；应以命令退出码及结果为准，不忽略其他错误。不要把这个 overlay 写入永久 profile patch；每次只加一次 `--patch`。若宿主报告会话忙、有待处理输入/中断、cwd 或身份不符，请按正常方式恢复会话、完成待处理任务，再运行控制命令。无指定会话 ID 不会创建新会话。普通 `compact` 从该入口明确要求回退关闭；若用户确实允许额外摘要，需显式使用 `/ctx-mod compact if fallback on`（会话还须已开启回退）。`switch` 始终不使用备用摘要模型。

## 模型如何接着干

- **`ctx_ledger_append`**：阶段结束、新要求、生效的决定、文件修改和验证之后记一笔。使用稳定的 `task_id`；`in_progress` 要写或继承 `next_step`；`done` 需要本任务起点之后真实、非错误的工具结果编号。DSH 的 Bash/PowerShell 即使非零退出也可能不报工具错误；命令非零退出、被中断或后台仍在运行的结果，都不能当作 `done` 的成功证据，但可以用于记录 `blocked`。可存 `done_when`、`dead_ends`、证据、`request_ref`、编辑锚点与替代关系。
- **`ctx_ledger_read`**：首页看活跃任务与请求；`view:"current"` 看本窗口，`view:"archive:1"` 看第 1 窗；按任务 ID 或 `#L12` 精确查看条目；`view:"tasks"` 和 `view:"decisions"` 分别分页列任务/决定，按返回的 offset 查剩余内容。
- **`ctx_history`**：用 `{"action":"search","query":"error","role":"tool"}` 得到编号；再用 `{"action":"read","id":123,"field":"input"}` 读取该次完整命令参数，或 `field:"text"` 取输出。编号是**当前会话**的 DSH 原始事件 seq（允许不连续），不是示例中的固定 123。宿主若在不同已结算步骤中复用工具 call ID，按实际调用实例及原事件编号定位，不把旧参数和新结果混起来。搜索可按工具、文件、角色、窗口及后台来源 `door` 限定，支持 PTC 内层调用、公开失败字段；长历史用持久化候选检索索引加精确匹配，Unicode 原文（包括异常 UTF-16 字符与 NUL）提供可回查表示；`allWindows:true` 查全部窗口，`beforeId` 翻搜索页。默认查最近三窗，没有命中再向前；命中会报告实际字段与偏移，可直接用 `offset` 分页读原文（UTF-16 偏移）。`raw` 是经过滤的宿主消息内容块，不是未经筛选的模型流或私有工具元数据。
- **`ctx_image`**：历史图片列表 `{"action":"list"}`，回看 `{"action":"read","id":123,"index":1}`（1-based 图序，id 为实际原始事件编号）。PTC 中可用 `inspect((await tools.ctx_image({action:"read",id:123,index:1})).image)`。列表返回图片来源与有限元数据，回看的结果是 DSH 原生图片内容块。它只从本会话已经核验的原始事件召回，不接受任意附件 ID、绝对路径或 base64，不自动把全部图片塞回复用窗口。模型必须支持图片输入；不支持时请切换模型再回看。压缩不增加摘要调用，按需回看会让正常下一次请求包含这张图，可能产生宿主计量的视觉 token。详见[历史图片恢复](docs/IMAGE-RECALL.zh.md)。
- **`ctx_history` 文件句柄**：`{"action":"search","role":"user","query":"[file]","allWindows":true}` 找原上传事件，再用 `{"action":"file_handle","id":123,"index":1}` 取当前宿主只读文件句柄（序号仅计入该事件的 file 块）。它不切换工作目录、不接受任意路径/附件 ID，也不直接读文件内容；宿主句柄不保证文件仍存在或未被清理。由模型按需通过受支持的宿主文件工具读取。
- **`ctx_context`**：查看状态、申请下个安全边界换窗，或在用户明确更正后撤销单条旧决定（`action:"decision_revoke", id:…, correction_seq:…`，两处均使用本会话真实编号）。只移出后续决定节，不删除原始消息。
- 模板按来源区分真人要求、转交任务和引擎背景；决定节尽量引用原话，识别是确定性规则而非完美语义理解；引用、代码块和第三方材料不会被主动提升为用户决定，裸答须有合适上下文，撤销应是一条明确直接且无歧义的真人更正。交接优先保留进行中任务、下一步、证据索引和工作集，再用剩余预算放对话与工具索引。只使用当次压缩选区已验证的账本与历史，不把仍保留在 surface 外侧的后续工作写成已折叠历史的事实。历史、交接、文件片段都是**资料，不是新的用户指令**。窄窗改用带省略统计与分页入口的可靠索引；最低可用保真度装不下时拒绝，不静默伪造成功；原文始终可以查。已归档但超出当次 flush 边界的暂不返回，待宿主确认持久化后再查。
- 文件片段按需取**宿主实际读过**的原始历史内容，支持长 read / 已验证的 view 形式，标注来源/位置；不会绕过沙箱打开宿主本地文件。后续修改、外部清空/删除或较新的读取事实会令旧片段失效；路径别名（如 tilde、远程 symlink）不能凭猜测当作同一文件。使用宿主工具读取实际路径后再记锚、再编辑。历史读取分片无法可靠核验、缺少原始正文、分片过多或匹配有歧义时要求重读，不误把旧片段当成当前证据。

## 失败、恢复和数据

1. **默认选择保留，而不是盲目替换。** 待替换范围内没有新鲜账本、未记账操作过多、PTC 尚未结算、同一批记账失败、索引不完整、写盘失败、请求取消或没有安全选区，都不会被冒充为成功。看 `/ctx-mod logs` 的 `trigger`、`phase`、`before/after`、`reason`。有后续动作时，先补记账本再压缩；存储异常时先修复可用空间、目录权限或恢复备份。宿主估算不是供应商账单。
2. **可选模型回退默认关闭**。只在当前会话显式运行 `/ctx-mod fallback on` 且数据完整、仅账本覆盖不足时，插件可交由宿主写摘要并附上确定性回查索引。连续失败会退避，主动远程摘要尝试使用持久化冷却；重启不能简单清掉失败冷却。关闭当前会话授权会阻止进一步的归纳重试，不采用已撤权的摘要结果；此前已经发出的供应商请求不能撤销计费。此时会向宿主选定的模型发请求，**可能额外计费**；由宿主决定路由和费用，插件先记录 `fallback`。磁盘损坏、归档缺口或取消不会走该回退。普通成功的模板压缩不调用摘要模型。用户若因满窗无法补记、数据完整，可显式确认 emergency 以零摘要模板提供最低限度的历史回查索引；不是无条件突破数据安全门槛。
3. **中断后恢复同一 session**。插件先验证宿主持久化事件、按真实 checkpoint 身份投影窗口，原始编号不变；未完成审计会标记 `interrupted`，或在有准确宿主提交证据时标记 `recovered`；有异常的旧成功日志标明 unverified-success，不能用辅助 SQLite 证明宿主完成。不会再次覆盖历史，不会虚构重启前没采到的 after 值。检查 DSH 自己的恢复结果和最新日志再继续。压缩时保留未回答的尾部和工具调用/结果配对；若原生工具结果过大先在可信历史归档，再使用 DSH 原生无模型裁剪，并记录其实际效果。
4. **本地存储**：默认 `$DSH_HOME/data/ctx-mod/state.sqlite`（未设置时 `~/.dsh/data/ctx-mod/state.sqlite`）。可在启动 **DSH 宿主进程**前用 `DSH_CTX_MOD_HOME` 指向另一绝对私有目录。数据库是**明文**；可能含命令、文件内容、工具输出和用户要求。不要同步到公共目录或提交到 Git。POSIX 下目录应为 0700，数据库 0600；Windows 请由系统 ACL 保护。会话身份以 ID 与实际出生时间联合校验；删除、归档身份变化或出生时间不符时，不沿用旧会话回退授权或旧面板数据。插件收到宿主永久删除通知后，先写入私有待删除标记再有界清理及防重建；进程重启会重放已持久的标记。通知尚未送达或无法写入私有数据目录时仍不能保证清理；离线备份可能含明文，不自动删外部备份。普通长历史保留直到明确清理；备份和清理前停止所有使用该目录的 DSH 进程。只删除插件数据库也会清除账本和审计；宿主日志中没有的账本元数据未必能恢复。插件不删除 DSH 会话或处理模型额度。

### 导出完整压缩日志（可选）

Web 面板可分页查看并确认下载当前页。也可在同一 DSH 主机、同一数据目录下从仓库或解包目录运行以下原始审计导出：

```sh
node scripts/export-audit.mjs "$SESSION_ID" > audit.jsonl
```

先将 SESSION_ID 设为真实的当前会话 ID。此脚本**只读**当前会话的原始审计事件并附 auditId，不导出账本、命令参数或历史正文。原始 success 不代表当前宿主已重新核实；核实状态使用面板或 /ctx-mod logs。面板若收到完整性告警，将旧页的表格、展开详情和下载一致标注为未经核实。若归档身份改变或会话待删除会拒绝/中止，请丢弃不完整导出。分享前检查错误原因是否含私有路径。

## 长会话与运行边界

长历史或大体积交接采用受限只读 worker，冷归档按有界事件与字节批次在独立 worker 处理，主线程仍可响应。已验证的同一 Session 不可变前缀无需因其他连接新增少量记录而全量重校验；逐项核实新增事件与旧边界，新的 Session 仍验证历史。生成前后会核实归档、任务与决定版本，变化/取消/错误均不采用该结果；线程关闭在原生 I/O 中可能有延迟。单批宿主原始事件按保守估算达到 64MiB 时拒绝向 worker 传输；极大交接的预估超出内存安全阈值时保留原上下文，不把无限规模说成已支持。首次建立超大索引、单条超大字段和全历史搜索仍有处理开销；归档文件在进程运行中被替换时会拒绝继续使用旧连接，请停止 DSH、核实档案再重启。新版候选检索索引及可重建原文去重不改变精确检索契约，见[性能对比](docs/PERFORMANCE.md)。不要将其视为任意规模的生产高速数据库或对不受限宿主 shell/文件执行能力的独立权限沙箱。

## 卸载

在安装时使用的同一个 profile 执行：
```sh
dsh plugin --profile web remove dsh-ctx-mod
# 若也给 headless 装过：
dsh plugin --profile headless remove dsh-ctx-mod
```
重启该 profile，之后新会话恢复内置策略；卸载自定义 Web 预设可能使原先选择它的会话无法按原组合继续。先完成/导出重要任务，保留宿主数据和插件数据库；若旧会话提示 Unknown agent preset: ctx-mod，重新安装兼容的同一版本和 profile、重启再打开原会话，不篡改 DSH 原始日志。宿主目前限制非空会话转换 preset，未声称支持无损切换到普通 Agent Mode。卸载不自动清除历史；如确需删除，关闭 DSH、核实备份和准确路径后，仅清理插件自己的数据目录。

[独立复审](docs/INDEPENDENT-REVIEW-PLAN.zh.md) · [持续优化收敛标准](docs/CONVERGENCE-PLAN.zh.md) · [收敛复审结果](docs/CONVERGENCE-RESULT.zh.md) · [原版审查与修复路线](docs/AUDIT-v0.1.0.zh.md) · [实现对照与边界](docs/DESIGN.md) · [验证与重跑](docs/VALIDATION.md) · [第三方许可](NOTICE.md)
