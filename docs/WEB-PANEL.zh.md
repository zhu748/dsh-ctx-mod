# Web 压缩面板：验收与重跑

**入口**：Web 新建「CTX 编码」会话 → 左栏「插件 / Plugins」→「已安装 / Installed」中的 `dsh-ctx-mod` →「设置 / Settings」。需要切换时请先在会话页打开目标 CTX 会话，再回来选择它。不是 CTX 预设、会话未打开、没有访问权限或宿主读取失败时，显示明确错误，普通临时读取故障的陈旧值只作参考，写控件禁用；权限、关闭/非 CTX 宿主拒绝则立即清除缓存状态和日志。

面板注册到社区插件原生 `plugins.bundle.config` 插槽，用 DSH Typert 的专用 strict `ctxModPanel/read` Remote 读取状态和最新一页（最多 20 条）审计事件，并用独立的 strict `ctxModPanel/readLogs` 按稳定审计 ID 读取较早页；两个服务都额外验证 owner principal，仅访问已经活跃的 Session，不冷启动会话，不写入聊天命令节点。它可同步/恢复本会话的本地索引和审计，不发起额外的会话或摘要模型调用。保存设置及手动压缩仍走 DSH 的 `commands.execute` 权限路径，因此只有这些改变状态的操作会留普通命令事件。不要自行扩大 LiveShare 的权限。

比例由同一个数据目录共享；实际阈值、输出预留、当前 surface 估算、可能的压力比较估算和日志按模型/所选会话显示，均由宿主提供，并显示测量方式及当前/下一次请求的投影依据。所有 token 数为宿主估算，不是供应商的实际账单；当前 surface 的读数不包含未来排队输入。宿主未提供容量时不会假造数值。打开面板、切换 Session/模型及设置操作完成后立即回读；仅面板可见且空闲时每 15 秒读一次，不自动覆盖正在编辑或确认的输入。比例输入支持四位百分数小数；如 CLI 已保存更多精度，已生效比例仍会显示更高精度，未编辑的显示舍入不会触发无意保存或阻止回读。设置提交含预期旧值：另一个浏览器刚保存时返回冲突，再显示实际值，而不是覆盖别人的设定。写进程与读请求分离，切换模型或离开卡片不丢失同浏览器已发写操作的追踪；操作成功或失败都会读取最新状态与审计，失败文案保留。

模型摘要回退默认关闭且是**当前会话**的选择。由 v0.1.x 升级时旧版的全局授权不自动沿用，需为新版本的具体会话重新明确授权。开启前需要独立确认可能产生的模型调用与费用；关闭可直接操作，保存后回读；另一个会话不会被该开关启用。手动压缩需二次确认；若该会话已授权回退，面板提示可能产生模型调用。提交同时携带确认时的 fallback on/off 状态；另一个窗口改变配置时拒绝过期授权并回读。即使该配置在操作过程中改变，原先确认 OFF 的手动请求也不会被升级为可调用摘要模型的请求。

## 聊天里的交接预览

面板并非交接阅读器。在聊天中，自动检查点可能在该轮「已完成」下面的活动里；点「上下文已压缩」在**右侧栏**打开真实宿主 `compaction/summary` 的 Markdown。原生 `/compact` 会把按钮合在 `compact` 命令行。插件面板「立即压缩」和 `/ctx-mod` 的手动换窗走宿主事务，但使用独立标记，命令结果仍通过 `sourceEventSeq` 指向同一条摘要。正文与下一次模型请求中宿主检查点的摘要块一致；宿主另外加上的前言、包裹标签不在侧栏。早期自定义命令只有一般命令行，不追溯改写。单纯工具结果裁剪及未成功的尝试没有摘要可点。

## 审计日志和按会话维护

每页最多 20 条**审计事件**（不是 20 次完整压缩），按持久化 ID 倒序读取，而不是以容易漂移的时间/行号排序；使用「更早的记录」「上一页」「最新记录」查看完整历史。读取较早页期间有新压缩写入时，不会按 offset 错位；同时仍可看到更新的宿主状态。当前页显示触发原因、终态、压缩前后估算、执行时模型和阈值、原因；展开原始元数据可按 attempt 对照开始、宿主事务、终态，包括投影信息。完整性问题单独说明，日志不会把未校验的旧成功或旧恢复结论伪装为已核实。旧 after、预计 after、持久化结论、原因只保留为历史元数据；实际 SQLite 事件没有被改写。

「下载当前页审计记录」需确认，仅生成本机浏览器下载 JSON，不发送任何数据到服务、聊天或第三方；它包括所显示的事件及完整性提示，不读额外聊天原文/任务账本。注意错误文本可能含路径或其他敏感信息，分享前请检查。完整会话的**原始**审计元数据可使用包内 `scripts/export-audit.mjs` 本机只读导出；原始记录不是当前归档完整性证明，应以实时面板校验状态为准。

不提供破坏恢复证据的“清空活动会话日志”按钮。审计与恢复事务相互关联，任意清空可能让中断后无法核验宿主真实提交。若确实要永久删除一个会话，请关闭其任务、使用 DSH 原生会话菜单「删除」并确认；插件接收宿主确认删除的 ID 后，按该会话清理归档、账本、日志，写入防复活标记，不改其他会话或全局比例。此为逻辑删除而非物理安全擦除；卸载或离线时未收到宿主通知、此前另行导出的文件及备份需独立处理。

## 验收范围

- `test/panel/client.test.js`：原生插槽、严格描述符、读取与写入边界、错误契约、稳定分页游标和跨页校验、从有效 PTC 配置派生/拒绝不安全配置。
- `test/panel/remote-host.cjs`：真实官方 Typert Gateway、RemoteAccess 与合成 Peer，验证 owner 可读两个接口、非 owner 默认被拒且即使人工构造临时授权也拒绝、非法游标/会话 ID 拒绝及不会自动激活冷会话。独立临时 Context，不改任何真实账户权限。
- `test/panel/react-race.cjs`：真实 React 19 + 可控模拟 RPC，复现延迟写期间切换模型，写完成后确实刷新最新值；失败后立即回读审计；异常日志结构不崩溃且禁用旧控件；回退按钮确认、会话隔离。
- `test/panel/web-e2e.cjs`：真实的官方 DSH Web、真实 Chromium，脚本化本地模型。检测非法比例、保存 40%→63% 并读回 80,000→126,000、空会话手动压缩 no-change 0→0 与宿主 SQLite 审计一致，以及界面回退开关；故意创建无账本的非空会话，手动压缩失败后，面板自动回读 failure；第二独立真实浏览器编辑旧 63% 时第一个浏览器改为 64%，旧客户端的 CAS 写入被宿主拒绝并回读 64%；检查专用读 RPC 不生成 `/ctx-mod json` 聊天节点。v0.3 新增真实原生模型选择器跨客户端 large → small → large、过期手动回退许可拒绝（无摘要调用）、20 条以上稳定分页与浏览器本地 JSON 下载对照 SQLite、原生确认删除独立会话且另一会话仍在。这个验收不是实际外部模型推理测试。v0.2 历史证据见 [web-evidence-v0.2.json](web-evidence-v0.2.json)。
- `test/panel/handoff-e2e.cjs`：在真实 Web 里进行 PTC 读取、记账，跨过 40% 阈值自动换窗，随后在不同任务步骤分别点设置面板「立即压缩」和输入原生 `/compact`。三次分别点击原生标记，在实际右侧栏核对可读正文，把 Markdown 输入逐字与对应的宿主摘要、检查点内容块对照，并与下一次本地模型的实际输入核对。任何额外摘要调用都会失败。
- `test/panel/profile-e2e.cjs`：见[Profile 和恢复边界](PROFILE-SAFETY.zh.md)。

## 重跑（Linux / macOS 示例）

依赖安装置于独立临时目录，插件安装包无需加入浏览器运行时依赖。需要 Node、pnpm、npm 和能够运行的 Chromium；使用临时 DSH profile，不读取或改动用户的会话。

```sh
DEPS="$(mktemp -d)"
npm install --prefix "$DEPS" @deepseek-ai/dsh@0.4.1-alpha.2 playwright@1.62.1 react@19.2.0 react-test-renderer@19.2.0
"$DEPS/node_modules/.bin/playwright" install chromium
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" \
PLAYWRIGHT_MODULE="$DEPS/node_modules/playwright" \
node test/panel/web-e2e.cjs
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" \
PLAYWRIGHT_MODULE="$DEPS/node_modules/playwright" \
node test/panel/handoff-e2e.cjs
REACT_DEPS="$DEPS/node_modules" node test/panel/react-race.cjs
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" node test/panel/profile-e2e.cjs
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" node test/panel/remote-host.cjs
```

若已有 Chromium，可设 `CHROMIUM_BIN=/绝对路径/chromium`。设置 `DSH_TEST_TARBALL=/绝对路径/安装包.tgz` 可验证冻结安装包，默认打包当前 checkout。成功输出不含令牌的结果，Web 测试在临时目录保存 `web-evidence.json` 和仅含合成会话的面板截图。自行对外分享前应检查内容；真实宿主中的自动压缩、原文恢复和编码续作另见总验收报告。
