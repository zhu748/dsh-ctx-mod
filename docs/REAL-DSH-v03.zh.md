# v0.3 真实 DSH 扩展验收

本轮使用未经修改的官方 DSH npm `0.4.1-alpha.2`、真实原生命令、工具、模型适配器和持久 Session。所有模型回答、拒绝、max-tokens 信号均由**本地确定性测试适配器**产生，没有请求公网模型或产生模型费用。新版正式安装包验收记录与实际 SHA-256 单独附带，不能将旧包失败或开发快照通过混作新版最终结论。

## 针对已交付 v0.2.0 的独立对照

旧包 SHA-256：`3c8e9e90c65c85d32e4d4dfed7f1e273d7f1c2f573e2382bca9477ee451fd5a6`。实测 [旧版对照 JSON](v03-real-baseline.json)：

| 新用例 | 旧包实际结果、可复现问题 |
|---|---|
| 换路由时撤回摘要授权 | 老 large 真实摘要请求过程中由 owner 命令关闭回退，旧包仍通过官方父引擎自动尝试 small 路由，合计 2 次模型调用，之后才拒绝提交。 |
| 单次裁剪后仍过载 | 同一 turn 已记账旧历史，实际 read 巨量结果后 provider 报溢出；31,388→19,084 的宿主裁剪仍超过测试供应商实际 18,500 上限，第二次溢出旧版直接结束 turn。真实 provider 规格声明故意较宽，验证主动估算之外的回退。 |
| 晚期输出上限 | 官方 agent/request middleware 将配置输出上限改为 25,000、窗口 40,000；旧包未重新预压历史，官方输出拟合后适配器实际收到 14,995。 |
| 输出截断审计顺序 | 真实 request-finish 处理合成 provider max-tokens+cap 信号，旧包持久 seq33=compaction/start、seq36=compaction/end、seq37=assistant/attempt，违背宿主应先结算非失败尝试再 beforeResend 的契约。 |
| 重启退避 | 同一 Session、未记账、相同路由与设置，永久摘要拒绝后 5.8 秒内重启独立进程，又产生一次额外摘要请求。 |
| 第一次大输入日志 | 第一次未答用户输入越过自动阈值但仍能正常送给模型，旧包正确不丢输入，却不记录安全 no-op 决策。 |
| 动态 system/tool | **旧版通过**：真实新增系统提示约 22,822 估算 tokens 与新工具声明，正确提前压缩；预计 43,868→30,450，实际送出 30,695。 |
| 同一路由默认输出调整 | **旧版通过**：实际官方适配器默认 cap 1,000→25,000（同 route），宿主请求配置刷新，压缩后实际输出拟合上限 24,886；与配置差额来自宿主自身余量算法。 |
| provider call ID 跨已结算调用复用 | 官方 DSH 允许不同已结算 step/重启后再次使用同一个不透明 tool-call ID。旧包实际两次不同文件 read 均成功、原始工具结果均写入宿主日志，但第二次 history 投影报宿主工具调用冲突；真实 PTC 同 root ID 与同派生 subCallId 的两次已结算 read 也复现第二次原文不可查。按 invocation/startseq 归档以保持独立原文。 |
| 精确 Unicode 别名 | 实际 PTC #21 原事件包含 astral emoji、孤立 high/low surrogate、NUL、双空格。旧版 raw JSON 精确，但 text 两处孤立 surrogate 变 U+FFFD，与原 DSH 字段不同。 |
| 大历史跨进程并发 | **旧版通过**：真实 8455 事件、实际 handoff Worker、两个独立 Session 与官方CLI进程共享SQLite，实际压缩事务重叠 11ms，各自原文、回退权限隔离，无额外摘要。 |
| PTC 写操作崩溃后恢复 | **旧版通过**：真实 nested write 已落盘、官方 PTC dispatch-log 即将记 settle 时先 flush 后仅 SIGKILL 测试子进程。#34 start存在但 settle 不存在；重启标[错误/未确认]，输入原样可检索，真实 reread+ledger后可压缩，小预算交接内索引可进一步读取完整锚点。 |

## 新版复跑

在 repo 根目录设置官方 CLI 与包路径。POSIX shell 示例：

```sh
export DSH_CLI_BIN=/absolute/path/to/@deepseek-ai/dsh/lib/bin.js
export DSH_TEST_TARBALL=/absolute/path/dsh-ctx-mod-0.3.0.tgz
export DSH_TEST_OLD_TARBALL=/absolute/path/dsh-ctx-mod-0.1.0.tgz
node test/real-dsh/run.mjs
E2E_CODING_ONLY=1 node test/real-dsh/run.mjs
node test/real-dsh/regressions.mjs
CASES=worker node test/real-dsh/regressions.mjs
# 额外：真实 v0.2 大历史升级和并发两 Session
DSH_TEST_PREVIOUS_TARBALL=/absolute/path/dsh-ctx-mod-0.2.0.tgz CASES=parallelLarge node test/real-dsh/regressions.mjs
```

默认 regressions 包含旧版所有 7 项、新增 12 项；独立大历史 worker 与跨进程/大历史迁移另行启用。所有测试使用各自隔离 DSH_HOME、workspace、测试 State；实际 SIGKILL 仅针对测试子进程。旧包 v0.1/v0.2 升级在相应独立测试状态目录创建真实旧格式数据，避免将新版数据库交给旧软件。并发大历史用例以两个不同 Session 身份共享本地 SQLite，通过真实 agent 初始化阶段的测试屏障对齐并发原生命令；测试各自授权状态、真实 checkpoint 和原文检索隔离。

输出会记录实际安装包版本、SHA-256、每个用例是否通过、宿主事件证据及隔离实验目录。Worker 验收使用真实 PTC 4200 子调用、超过 8192 持久事件，从 Node async_hooks 观察实际插件 handoff worker 创建，而非直接调用插件私有渲染函数。

不能据此推出远程供应商自然语言自主记账、真实费用、Windows/macOS/Desktop、多模态完整性、全部断电边界或生产机器上的时延保证。
