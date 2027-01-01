# v0.0.2 验证清单（同版本号独立复审）

本版相对于早期离线 v0.0.2 增加独立修复与负向回归。见 [同版本复审报告](AUDIT-0.0.2.zh.md) 和 [原版功能对照](PORT-PARITY-0.0.2.zh.md)。

正式交付的验收记录与校验值随离线包附带（避免在 tarball 内写入其自身 SHA-256 造成循环）。检查时区分 **真实宿主**、**合成模型/事件** 和 **实际公网模型**。

| 层次 | 入口 | 核验范围 |
|---|---|---|
| 代码回归 | `npm test` | 原版核心、决定来源、任务/历史分页、紧急索引/硬预算、PTC/SQLite v2、归档冲突、路径、阈值/原生压缩策略、设置并发。 |
| 历史图片回看 | `node test/real-dsh/image-recall.mjs` | 真正 DSH SDK/PTC 图片上传、压缩、回看 typed image、旧库升级及拒绝边界；见 [IMAGE-RECALL.zh.md](IMAGE-RECALL.zh.md)。 |
| 真实 DSH CLI 既有流程 | `node test/real-dsh/run.mjs` | 安装、热阈值、多次压缩、原文恢复、模型切换、/compact、正常和中断恢复、卸载。 |
| 真实 DSH 编码续作 | `E2E_CODING_ONLY=1 node test/real-dsh/run.mjs` | 原生 write/read，压缩后继续 edit 并核对磁盘。 |
| 新增故障回归 | `node test/real-dsh/regressions.mjs` | PTC 内部证据及写门槛、长输入、同回合双溢出与无模型裁剪、压缩提交后 SIGKILL、计费回退退避、明确应急索引、v1/v2→v3 归档回填与旧会话延续、已结算 call ID 复用、特殊 Unicode 原文、动态请求压力、重启退避。 |
| 真实 Web 浏览器 | `node test/panel/web-e2e.cjs` | 用户安装包、Web 预设、只读状态、阈值控制、无变化/错误审计。React 竞态/跨客户端等额外行为见 Web 文档及复跑脚本。 |
| 性能 | `node test/performance/run.mjs`（参数/分级见性能文档） | 合成海量历史、查找、交接和并发锁压力、心跳与 RSS，不把基准当生产通量。 |

上表脚本使用隔离配置与本地脚本化模型，真实运行 DSH 的 Cordis、Session、模型路由、CLI/Web、原生工具和事务。v0.2 后的详细真实宿主新缺陷/复现见 [REAL-DSH-v03.zh.md](REAL-DSH-v03.zh.md)；新一轮见 [REAL-DSH-v04.zh.md](REAL-DSH-v04.zh.md)，性能见 [PERFORMANCE-v0.3.zh.md](PERFORMANCE-v0.3.zh.md)。详细复跑指令见 [REGRESSION-VALIDATION.zh.md](REGRESSION-VALIDATION.zh.md)、[WEB-PANEL.zh.md](WEB-PANEL.zh.md)、[PERFORMANCE.md](PERFORMANCE.md)。可通过 `DSH_TEST_TARBALL` 指向正式安装包，并使用官方固定版 CLI。

v0.1.0 原始 201 项通过、旧真实宿主数字和编码证据是**历史归档**（[VERIFICATION.zh.md](VERIFICATION.zh.md)、real-dsh-evidence.json、real-coding-evidence.json）；新增负向测试在该旧安装包真实复现失败，不能混作新版数据。正式 v0.2.0 验收由离线包中的独立记录说明。

未验证：真实外部模型的自主记账、理解交接和在线编码质量、全量生产历史规模、所有 API 供应商与多模态、所有机器/文件系统断电边界、其他 DSH 预发布版本。CI 工作流供仓库后续运行，本机验证不能冒称已在 GitHub Actions 执行。
