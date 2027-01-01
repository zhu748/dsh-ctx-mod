# 验证清单

**结论：插件在发行版 DSH 中可安装、运行、续接并卸载；本项目没有向付费或公网模型发送测试请求。** 模拟的是供应商的响应，不是宿主的压缩、持久化、工具与命令系统。

| 层次 | 入口 | 能证明什么 |
|---|---|---|
| 代码回归 | `npm test`（Node 自带 test runner，无需安装第三方测试框架） | 原版移植用例、DSH 适配、账本证据、跨窗用户决定、近期对话/工作集、SQLite 读写与异常、阈值/路由、Web 插槽与命令契约。纯测试中的 Session/权限/浏览器对象不是实际外部模型。 |
| 真实 DSH CLI + 确定性本地模型 | [运行记录、数值与重现步骤](VERIFICATION.zh.md)；[JSON 证据](real-dsh-evidence.json) | 正式 tarball 安装入口、运行中改变阈值、同一个会话跨两次压缩、切到不同容量模型、原文检索与继续、手动压缩、中断恢复、附加模型请求计数、卸载。独立 tokenMeter 和宿主事件与插件日志核对。 |
| 真实 DSH 编码续作 | [文件内容核验](real-coding-evidence.json) | 在合成工作区用真实 write/read 工具写文件、按源码行记锚点，走原生 /compact，断言新请求中的锚点与下一步，再经 read/edit 继续修改文件并逐字核对。模型响应是本地夹具。 |
| 真实 DSH Web + Chromium | [Web 验收与重跑](WEB-PANEL.zh.md)、[Web JSON 证据](web-evidence.json) | 使用真实 Web 会话的「CTX 编码」预设与设置卡；在浏览器改比例并读回宿主实际阈值，发出需确认的手动压缩，查看日志。此处只验证 UI 和宿主交互，不验证自然语言模型的决策质量。 |

复现命令与依赖：CLI 详见上方运行记录。Web 用例另外需要可运行的 Chromium 和 Playwright；从仓库执行 `DSH_CLI_BIN=/绝对路径/到/dsh/lib/bin.js node test/panel/web-e2e.cjs`。两者均支持 `DSH_TEST_TARBALL` 指向要验证的安装包。Web 可用 `PLAYWRIGHT_MODULE` / `CHROMIUM_BIN` 指定本机安装。夹具使用临时根目录和本地脚本化路由，不需要在线模型密钥。npm 或 DSH 的依赖安装本身可能访问 npm 注册表。

发行前独立运行 `npm test`：**201 个通过，0 个失败，0 个跳过**（其中 168 个移植自上游测试）。

未验证：真实外部模型理解账本和主动记账的成功率、长期生产工作负载、所有工具/多媒体变体、多机协同、Windows、macOS、Desktop 发布版和其他 DSH 版本；本地单次 SIGKILL 测试也不是对所有文件系统每个断电边界的保证。没有测试缓存成本或额度优化。CI 工作流供新仓库运行，此离线交付不假称 GitHub Actions 已在远端执行。
