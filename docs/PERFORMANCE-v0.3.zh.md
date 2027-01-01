# v0.3 第二轮性能收敛与复测

本轮继续以**确切冻结的 v0.2.0**（Git `7d9c420d58291b1c2a7e407dd56a7116c6475c0b`）为对照，而非只与 v0.1.0 比。以下来自实际插件 SQLite、归档投影、账本、检索和生成交接的**合成宿主事件夹具**；不调用真实模型，不把混合合成文本冒称为生产日志。真实官方 DSH 的安装、权限、连续会话及面板验收另见真实宿主测试报告。

环境：Debian 13 x64，Node 24.24.0，SQLite 3.54.1；开发/宿主验收共享机器。完整基准每次建设新的临时数据库；hot 多遍共享该临时库，CPU、磁盘缓存与其他进程调度会波动。不要把单次采样数字当作服务 SLA。候选源码按临时副本冻结后测量，原始 JSON 保存源码树 SHA-256；其中未记录 Git 提交的样本是**临时副本**，不是最后签名安装包的逐字节证明。大档性能样本记录时尚未加入最后的原生/PTC 调用编号复用见证日志；该正确性修补会额外写入事务，不能把这些大档数字伪称为最终包实测。最终包另做短压力检查。

## 1. 本轮做了什么

- 冷投影/大事件从原生 Session **流式按批读取**：宿主仍负责权威事件、日志边界和校验。受限工作线程接收有限批次，只写插件私有数据库；禁止新建消失的数据库文件（SQLite URI `mode=rw`），保留事件的原始信息和哈希。轻批合并最多 512 事件，仍使用 FULL 持久化事务，不靠关闭校验/同步让数字好看。失败、中断、进程退出会保留完整已提交前缀，用原宿主日志再核验后续跑，不推进未完成游标。
- 搜索加入保守的字面子串候选签名；Bloom 只可以排除确定不可能匹配的候选，正结果和不确定（短词、长字段、未知签名）仍由精确 SQL 判断，不会把近似匹配当原文。单文本块可用无损 raw 别名减少冗余，复杂/异常 UTF-16 内容保持可精确恢复。
- 定位账本写入的全会话扫描：利用角色/工具 covering index 和显式证据编号选中必要行，按主键精确读，不扫描无关工具长输出。无锚点时不解析无关文件操作。交接核心倒序扫描最新相关记录，仍保留原证据选择边界及可检索历史。
- 长交接仍在只读工作线程生成，主线程不因 SQL/GC 长时间冻结；外部会话变动、提交/取消/删除都需要原有代际栅栏。新增归档 worker 生命周期测试涵盖请求边界、批次失败恢复、错误前缀见证、宿主身份变动、文件身份变更、永久删除、队列/超时和线程异常。

## 2. 实测：冷归档、搜索和存储

相同重复字符负载（每四事件含一个工具结果，默认约512KiB长尾）完整 20 万事件单会话，同参数旧/新一次：

| 指标 | 冻结 v0.2 | v0.3 优化冷/搜索候选（最终正确性修补前） |
|---|---:|---:|
| 冷归档墙钟 | 37.67s | 34.88s |
| 冷归档主线程最大心跳间隔 | 817ms | **363ms** |
| 连续 8 次历史搜索墙钟 | 9.04s | **4.45s** |
| 8 次搜索最大心跳间隔 | 125ms | 113ms |
| 临时库（关闭前，含边文件） | 502.20 MiB | 465.82 MiB |
| 基准进程全程峰值 RSS | 430.07 MiB | 460.48 MiB |

冷墙钟小幅改善、搜索约减半、响应性改善；这个档位进程综合峰值内存反而略高。不要只选有利指标。前一份开发样本冷墙钟曾达 82s（当时与其他混合/诊断基准并行），最后复测是我方串行基准，机器仍共享。

后续 covering-index/core 同源快照的完整 10k × 2 短档：冷归档 2.86→1.52s，最大心跳间隔 324→19ms；append 33→9ms，连续8搜497→154ms。短档通过预定门槛。另跑单个约16 MiB Unicode 工具结果，冷投影 758→1508ms，主线程最大间隔 759→127ms；8次搜索1749→1389ms，最大间隔849→408ms；但连续16页原文读取墙钟及最大心跳间隔由约585ms增加到约883ms，仍有原生 SQLite 大字段读取成本，不能误称为无任何卡顿。

另加一个 20k 混合**合成**负载，文本按确定种子混合日志、代码、路径、标识符、Unicode 和 JSON。早期 Bloom/字段整合候选的该档冷墙钟 9.28→11.22s、8 搜 1.55→1.22s（约 21% 改善），比重复字符数据上的加速保守；不能假设所有实际输出的 Bloom 密度、请求词和缓存相同。

## 3. 回归与修复：高频账本写、长交接

最后冷路径候选的同一 200k 完整基准曾出现 append 1.19s、handoff 11.43s（对照 144ms/4.74s），不可直接交付为“全面提速”。为区分核心、SQL 和共享载荷，另外用 100k 同形档对冻结 v0.2 和修中 v0.3 各做三遍热写账/交接，并在**实际工作线程内部**采集 SQL 和 CPU；两组均为临时插桩副本。

| 100k 热操作（三遍，带诊断） | v0.2 | 修中 v0.3 |
|---|---|---|
| ledger append | 93 / 97 / 110ms | 127 / 403 / 145ms |
| handoff | 2.80 / 2.24 / 2.28s | 3.13 / 3.05 / 2.46s |

未稳定复现 11s 级回归。诊断中 SQL 快照一次性取大量 rows、GC 是主要时间，另有逐行转换和用户回复关联；SQLite 分类中标作 `select ptc` 的项包含带 PTC 条件子查询的外层历史快照 SELECT。独立冷投影 10k mixed 插桩：约4452ms，其中79次宿主读批等待合计571ms（包括IPC、宿主读取和调度），native call SQL 查找465ms、history INSERT367ms、event_hash INSERT226ms、COMMIT202ms、field_sizes INSERT112ms；采样见 hash / Bloom / args 路径解析。CPU采样和 SQL计时不是互斥的精确分解。这支持后来小范围事务内调用缓存、轻批合并和索引精确选行，而不是放弃校验或把所有时间误判为 IPC。

完成 cover-index 账本读取及核心有界反扫之后，用同一新快照再做三遍热操作，**不插桩**：

| 负载 | append (ms) | handoff 墙钟 (s) | handoff 主线程最大间隔 (ms) |
|---|---|---|---|
| 100k | **8 / 10 / 7** | 2.53 / 1.66 / 0.92 | 38 / 27 / 71 |
| 200k | **9 / 13 / 7** | **2.91 / 2.06 / 2.42** | 17 / 17 / 43 |

200k 热操作三遍进程峰值约 437 MiB，交接均遵守 1200 token 估算上限。和原带插桩数据不能直接算精确提速倍数；但 11s 跳变未重现，append 全段扫描经 SQLite 查询计划与实测确认消除，长交接主线程响应保持。不为小的理论收益再改换窗证据语义。

## 4. 复跑入口

在仓库根目录运行，旧版本目标使用单独的 Git worktree（不要在用户正在用的 DSH 数据目录上跑）。`--phase full` 是完整断言；`--phase hot` 会建同样的库，再只重复 append/handoff，`--phase cold` 只验冷、热游标和四条增量，**不验证交接**。

```sh
node test/performance/run.mjs --events 10000 --sessions 2 --json test-results/smoke.json
node test/performance/check.mjs test-results/smoke.json
node test/performance/run.mjs --events 200000 --sessions 1 --tasks 1500 --root test-results/tmp --json test-results/200k.json
node test/performance/run.mjs --events 200000 --sessions 1 --phase hot --repeat 3 --root test-results/tmp --json test-results/200k-hot.json
node test/performance/run.mjs --events 20000 --sessions 1 --payload mixed --root test-results/tmp --json test-results/mixed20k.json
# 插桩诊断，不适合直接比较吞吐
node test/performance/profile-projection.mjs . test-results/projection-profile.json mixed
node test/performance/profile-handoff-worker.mjs . test-results/handoff-profile.json 100000 3
# 资源充足的专用机器，仅百万事件归档，不声称百万级换窗
node --max-old-space-size=6144 test/performance/run.mjs --events 1000000 --sessions 1 --large --phase cold --root test-results/tmp --json test-results/1m-cold.json
```

原始证据：`test/performance/evidence/v0.2.0-frozen/` 与 `v0.3.0-development/`、`v0.3.0-optimized/`。GitHub Actions 手动性能矩阵新增重复/混合分布、完整/冷索引选项。国内/网络盘、不同 SQLite 文件系统、macOS/Windows 远端矩阵及真实付费模型仍不能用这些本机合成结果背书。

## 5. 仍需承认的边界

大量历史下 SQL 快照和 GC 仍吃内存、工作线程不保证零等待；百万级事件仅提供冷投影入口，完整百万级换窗有明确内存护栏，不能宣称已支持。低内存、超大单事件或极端批次（宿主读批估算达到安全传输上限约64MiB）会安全拒绝/暂停归档并保留 DSH 权威原文，用户可重试。归档队列计时到期/取消时立即请求终止，正在执行原生 SQLite/I/O 时仍需等待线程真正退出；不承诺毫秒级中断。合成压测也测试不到宿主本身读取巨大日志的全部实际延迟。下一步若要专门支持百万以上长年会话，值得独立设计低内存的历史证据索引/流式快照，并单独验证语义等价，不应靠丢弃早期决定或扩大 heap 上限来通过跑分。
