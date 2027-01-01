# Web 压缩面板：验收与重跑

**入口**：Web 新建「CTX 编码」会话 → 左栏「插件 / Plugins」→「已安装 / Installed」中的 `dsh-ctx-mod` →「设置 / Settings」。选择要检查的会话；不是 CTX 预设、没有命令权限或宿主读取失败时，会显示错误，不用浏览器里的猜测填字段。

面板直接注册到社区插件自己的 `plugins.bundle.config` 插槽；不是仿造的网页，也没有私建 HTTP 端点。它调用 DSH 的 `commands.execute`，与会话里的 `/ctx-mod` 使用同一条执行路径。「保存比例」写入插件设置后再向宿主回读。比例由同一个插件数据目录共享；实际阈值、预留、模型和日志按所选会话显示。打开面板、切换会话、观察到活跃会话模型改变或点「刷新宿主数据」时读取，不做定时轮询。模型概要来自宿主，token 是宿主估算而不是账单。最近 20 条是**事件**，不是 20 次压缩；展开原始元数据可按 attempt 对照同次操作的开始与结果。

## 测了什么

在 Linux x64、Node 24.24.0、官方 DSH 0.4.1-alpha.2、Chromium 158 和 Playwright 1.62.1 上，用隔离的 `DSH_HOME`、真实 Web 宿主和真实浏览器控件验收。模型是测试专用的进程内适配器，仅为此测试提供 200,000 token 容量；没有输入真实 API 密钥，也没有向供应商发送请求。

| 浏览器操作 | 观察及断言 |
| --- | --- |
| 在官方 Plugins 页打开 CTX 会话的面板 | 页面显示宿主模型、200,000 容量、80% 当前比例和 160,000 实际阈值。 |
| 输入 3%，再改为 63% 保存 | 3% 禁用保存；保存 63% 并刷新后，宿主返回 126,000，而非只更改输入框。 |
| 点击「立即压缩」，二次确认 | 空白会话记录 `manual/start` 和 `manual/no-change`（0 → 0），显示“没有可安全替换的已回答历史；保留当前上下文”。不是一次成功压缩。 |
| 核对审计 | 测试另行只读打开隔离数据库，比较真实事件的阈值、触发原因、开始/结束状态、前后用量及未变更标记。 |

这组 Web 测试关注控件、权限路径和真实回读；不以空会话证明实际压缩、文本召回或模型推理能力。真实宿主中多轮自动压缩、模型切换和恢复另见[会话验收](VERIFICATION.zh.md)。

## 重跑（Linux / macOS 示例）

使用临时依赖目录，不必给插件本身添加运行时浏览器依赖。需要 Node、pnpm、npm 和能够运行的 Chromium。测试只会使用它自己创建的临时 DSH profile。

```sh
DEPS="$(mktemp -d)"
npm install --prefix "$DEPS" @deepseek-ai/dsh@0.4.1-alpha.2 playwright@1.62.1
"$DEPS/node_modules/.bin/playwright" install chromium
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" \
PLAYWRIGHT_MODULE="$DEPS/node_modules/playwright" \
node test/panel/web-e2e.cjs
```

如已安装 Chromium，可设 `CHROMIUM_BIN=/绝对路径/chromium`。设 `DSH_TEST_TARBALL=/绝对路径/dsh-ctx-mod-0.1.0.tgz` 可验证指定包；默认先打包当前 checkout，再通过 `dsh plugin --profile web add` 安装。成功时显示不含令牌的 JSON 结果，并在提示的临时目录生成 `web-evidence.json` 与仅包含模拟会话面板的截图。测试不读取或改动用户的 DSH 会话。浏览器的 `/ctx-mod json` 查询走宿主命令通道，因而会留下普通命令执行事件。
