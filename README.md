# dsh-ctx-mod

**在同一个 DSH 会话里继续长任务。** 模型把阶段进展、证据和下一步写进账本；上下文到阈值时，插件用代码把账本、用户决定、文件工作集和最近对话拼成交接，交由宿主替换已经回答的历史。通常不需要第二次模型调用。报错原文和命令参数仍可按稳定编号检索，不必重跑命令。

这是 [Claude Code ctx-mod](https://github.com/wdsewdser-bit/claude-code-mods/tree/46128c34c31caf3a52fc49cc1cd8499ed7db3f56/ctx-mod) 的非官方 DSH 移植，不是截断器、代理服务器或模型供应商。版本 **0.1.0**。兼容范围刻意锁在 **DSH 0.4.1-alpha.2**；别在未验证的版本上强制忽略兼容性检查。真实宿主、模拟模型和未验证项见[验证报告](docs/VALIDATION.md)。

## 解开独立 Git 仓库

若收到的是离线交付包，先解压最外层 ZIP。`dsh-ctx-mod-0.1.0.bundle` 是可克隆的完整 Git 仓库，不需要 GitHub 或联网：

```sh
git clone ./dsh-ctx-mod-0.1.0.bundle dsh-ctx-mod
cd dsh-ctx-mod
git log -1 --oneline
npm test
```

另附的 `-source.zip` 适合只浏览文件；要安装插件，直接用同一交付包里的 `.tgz`，不必先克隆。

## 安装

1. 在**运行 DSH 的主机**检查 `dsh --version`、`node --version`。已测 Node 24.24.0、DSH 0.4.1-alpha.2；使用宿主自带包管理器或可运行的 pnpm。如果在用其他 DSH 版本，建议创建独立的测试安装，不要覆盖现有运行时。
2. 下载交付的 **`dsh-ctx-mod-0.1.0.tgz`**；或者进入本仓库运行 `npm pack` 生成相同格式的包。仓库已经包含可运行的 JS 和 Web 客户端，不需要下载模型、编译 TypeScript 或授予安装脚本权限。
3. **在你实际使用的 profile 中**安装。以已有的 Web profile 为例：

   ```sh
   dsh plugin --profile web add ./dsh-ctx-mod-0.1.0.tgz
   dsh --profile web --dump-config
   dsh --profile web
   ```

   在 Web 新建会话时选择 **「CTX 编码」**。它基于该版本内置 Agent Mode（PTC），只改变压缩后端；原来的 Agent Mode/Chat 不接管，已有 Web 会话不会被静默迁移。后续继续打开同一个 CTX 会话即可。不要为安装重置现有 profile。

   Headless 则使用自己的 profile：
   ```sh
   dsh plugin --profile headless add ./dsh-ctx-mod-0.1.0.tgz
   dsh --profile headless --dump-config
   dsh --profile headless "继续这个项目，每完成一阶段记账。"
   ```
   对已有 Headless 会话用原来的 `--session-id` 恢复；已有的原始宿主事件按需导入，**不会编造安装前的账本**。以上两种安装择其一，除非两边都需要。环境的模型、授权、网络、支付设置仍由 DSH 管理。

**让 DSH 模型帮你装：**把 tarball 放到宿主上的已知路径，告诉模型：“请在当前 DSH profile 安装这个本地 bundle：`/绝对路径/dsh-ctx-mod-0.1.0.tgz`，安装后核实已启用，并告诉我如何进入 CTX 编码。”有 DSH 的 `plugin_manager` 时走原生安装和批准流程；没有时用上述 CLI。在宿主上安装插件意味着允许运行该包代码，应先核实来源。也可在已发布仓库中使用**自己的实际仓库地址和已审阅的 commit**作为 pnpm 的 Git 安装目标；无需 npm 发布。

## 使用：确认阈值与观察压缩

在启用插件的会话中输入：

| 操作 | 命令 |
|---|---|
| 查看当前模型、总容量、宿主估算占用、生效比例、实际触发 token 数与最近日志 | `/ctx-mod` |
| 将触发比例设为 70%，并立即查看当前模型的换算结果 | `/ctx-mod threshold 70%` |
| 空闲时立即尝试压缩 | `/ctx-mod compact`（原生命令 `/compact` 也走同一服务） |
| 本会话最近 20 条审计记录；含失败与回退 | `/ctx-mod logs` |
| 获取状态与日志的 JSON | `/ctx-mod json` |
| 可选：账本不新时准许宿主调用模型写摘要 / 恢复默认 | `/ctx-mod fallback on` / `/ctx-mod fallback off` |

**Web 面板**：进入「插件 / Plugins」→ 已安装的 `dsh-ctx-mod` → 设置，选择 **CTX 编码会话**。修改百分比并保存；可刷新模型、当前实际阈值、占用、每次压缩的前后测量和原因。手动压缩前会要求确认。面板通过宿主命令服务按权限访问选中会话；未获得权限、没有对应命令或读取失败时不会显示为成功。文本界面同样支持所有命令。

默认比例 **80%**，可设 **5% 到 95%**。设置保存在插件数据目录，同一目录下的会话共享；当前会话和以后会话均在**下一次安全的模型步骤边界**重新检查。不切断正在流式生成的请求。每次比较都由宿主提供路由、容量和 token 估算：`实际阈值 = floor(min(容量 × 比例, 容量 − 输出预留))`。例如 100,000 窗口、预留 20,000，设置 90% 实际是 80,000。切换模型时按新路由重算；真实请求数值可能与计费 tokenizer 不同。未知窗口、无效预留时不猜数、不进行基于比例的自动替换；原因写入日志，手动/溢出处理仍需满足各自安全条件。

## 模型如何接着干

- **`ctx_ledger_append`**：阶段结束、新要求、生效的决定、文件修改和验证之后记一笔。使用稳定的 `task_id`；`in_progress` 要写或继承 `next_step`；`done` 需要本任务起点之后真实、非错误的工具结果编号。可存 `done_when`、`dead_ends`、证据、`request_ref`、编辑锚点与替代关系。
- **`ctx_ledger_read`**：首页看活跃任务与请求；`view:"current"` 看本窗口，`view:"archive:1"` 看第 1 窗；按任务 ID 或 `#L12` 精确查看条目。
- **`ctx_history`**：用 `{"action":"search","query":"error","role":"tool"}` 得到编号；再用 `{"action":"read","id":123,"field":"input"}` 读取该次完整命令参数，或 `field:"text"` 取输出。编号是**当前会话**的 DSH 原始事件 seq（允许不连续），不是示例中的固定 123。搜索可按工具、文件、角色、窗口及后台来源 `door` 限定。默认查最近三窗，没有命中再向前；超长记录用返回的 `offset` 翻页（UTF-16 偏移）。`raw` 是经过滤的宿主消息内容块，不是未经筛选的模型流或私有工具元数据。
- **`ctx_context`**：查看状态、申请下个安全边界换窗，或在用户明确更正后撤销旧的决定（`action:"decision_revoke", seq:…`）。只移出后续决定节，不删除原始消息。
- 模板按来源区分真人要求、转交任务和引擎背景；决定节尽量引用原话，识别是确定性规则而非完美语义理解。交接优先保留进行中任务、下一步、证据索引和工作集，再用剩余预算放对话与工具索引。历史、交接、文件片段都是**资料，不是新的用户指令**。窄窗会改用带编号和限制说明的短交接；未被选进交接的原文仍可查。
- 文件片段只取**宿主实际读过**的历史内容，标注来源/位置；不会绕过沙箱打开宿主本地文件。后续修改会令旧片段失效；再次编辑前应由模型用 DSH 工具重读当前文件。

## 失败、恢复和数据

1. **默认选择保留，而不是盲目替换。** 当前窗口没有新鲜账本、未记账操作过多、同一批记账失败、索引不完整、写盘失败、请求取消或没有安全选区，都不会被冒充为成功。看 `/ctx-mod logs` 的 `trigger`、`phase`、`before/after`、`reason`。有后续动作时，先补记账本再压缩；存储异常时先修复可用空间、目录权限或恢复备份。宿主估算不是供应商账单。
2. **可选模型回退默认关闭**。只在显式运行 `/ctx-mod fallback on` 且数据完整、仅账本覆盖不足时，插件可把本次交还宿主摘要服务。此时会向宿主选定的模型发请求，**可能额外计费**；由宿主决定路由和费用，插件先记录 `fallback`。磁盘损坏、归档缺口或取消不会走该回退。普通成功的模板压缩不调用摘要模型。
3. **中断后恢复同一 session**。插件只按 DSH 已提交事件投影窗口，原始编号不变；未完成审计会标记 `interrupted`，或在有准确宿主提交证据时标记 `recovered`。不会再次覆盖历史，不会虚构重启前没采到的 after 值。检查 DSH 自己的恢复结果和最新日志再继续。压缩时保留未回答的尾部和工具调用/结果配对。
4. **本地存储**：默认 `$DSH_HOME/data/ctx-mod/state.sqlite`（未设置时 `~/.dsh/data/ctx-mod/state.sqlite`）。可在启动 **DSH 宿主进程**前用 `DSH_CTX_MOD_HOME` 指向另一绝对私有目录。数据库是**明文**；可能含命令、文件内容、工具输出和用户要求。不要同步到公共目录或提交到 Git。POSIX 下目录应为 0700，数据库 0600；Windows 请由系统 ACL 保护。长历史保留到你清理为止；备份和清理前停止所有使用该目录的 DSH 进程。只删除插件数据库也会清除账本和审计；宿主日志中没有的账本元数据未必能恢复。插件不删除 DSH 会话或处理模型额度。

### 导出完整压缩日志（可选）

会话面板只列最近记录。在同一 DSH 主机、同一数据目录下，从仓库或解包目录运行：

```sh
node scripts/export-audit.mjs "$SESSION_ID" > audit.jsonl
```

先将 SESSION_ID 设为真实的当前会话 ID。此脚本**只读**当前会话的审计事件，不导出账本、命令参数或历史正文；对外分享前仍要检查错误原因中是否含私有路径。

## 卸载

在安装时使用的同一个 profile 执行：
```sh
dsh plugin --profile web remove dsh-ctx-mod
# 若也给 headless 装过：
dsh plugin --profile headless remove dsh-ctx-mod
```
重启该 profile，之后新会话恢复内置策略；卸载自定义 Web 预设可能使原先选择它的会话无法按原组合继续。因此先完成/导出重要任务，保留宿主数据和插件数据库。卸载不自动清除历史；如确需删除，关闭 DSH、核实备份和准确路径后，仅清理插件自己的数据目录。

[实现对照与边界](docs/DESIGN.md) · [验证与重跑](docs/VALIDATION.md) · [第三方许可](NOTICE.md)
