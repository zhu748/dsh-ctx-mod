# Web 压缩面板：验收与重跑

**入口**：Web 新建「CTX 编码」会话 → 左栏「插件 / Plugins」→「已安装 / Installed」中的 `dsh-ctx-mod` →「设置 / Settings」。需要切换时请先在会话页打开目标 CTX 会话，再回来选择它。不是 CTX 预设、会话未打开、没有访问权限或宿主读取失败时，显示明确错误，陈旧值只作参考，写控件禁用。

面板注册到社区插件原生 `plugins.bundle.config` 插槽，用 DSH Typert 的专用 strict `ctxModPanel/read` Remote 读取状态和最近 20 条审计事件；服务额外验证 owner principal，仅访问已经活跃的 Session，不冷启动会话，不写入聊天命令节点。它可同步/恢复本会话的本地索引和审计，不发起额外的会话或摘要模型调用。保存设置及手动压缩仍走 DSH 的 `commands.execute` 权限路径，因此只有这些改变状态的操作会留普通命令事件。不要自行扩大 LiveShare 的权限。

比例由同一个数据目录共享；实际阈值、输出预留、当前 surface 估算、可能的压力比较估算和日志按模型/所选会话显示，均由宿主提供。宿主未提供容量时不会假造数值。打开面板、切换 Session/模型及设置操作完成后立即回读；仅面板可见且空闲时每 15 秒读一次，不自动覆盖正在编辑或确认的输入。设置提交含预期旧值：另一个浏览器刚保存时返回冲突，再显示实际值，而不是覆盖别人的设定。写进程与读请求分离，切换模型或离开卡片不丢失同浏览器已发写操作的追踪；操作成功或失败都会读取最新状态与审计，失败文案保留。

模型摘要回退默认关闭且是**当前会话**的选择。由 v0.1.x 升级时旧版的全局授权不自动沿用，需为新版本的具体会话重新明确授权。开启前需要独立确认可能产生的模型调用与费用；关闭可直接操作，保存后回读；另一个会话不会被该开关启用。手动压缩需二次确认；若该会话已授权回退，面板提示可能产生模型调用。最近 20 条是事件，不是 20 次完整压缩；展开原始元数据可按 attempt 对照同次操作的开始与终态。

## 验收范围

- `test/panel/client.test.js`：原生插槽、严格描述符、读取与写入边界、错误契约、从有效 PTC 配置派生/拒绝不安全配置。
- `test/panel/react-race.cjs`：真实 React 19 + 可控模拟 RPC，复现延迟写期间切换模型，写完成后确实刷新最新值；失败后立即回读审计；异常日志结构不崩溃且禁用旧控件；回退按钮确认、会话隔离。
- `test/panel/web-e2e.cjs`：真实的官方 DSH Web、真实 Chromium，脚本化本地模型。检测非法比例、保存 80%→63% 并读回 160,000→126,000、空会话手动压缩 no-change 0→0 与宿主 SQLite 审计一致，以及界面回退开关；故意创建无账本的非空会话，手动压缩失败后，面板自动回读 failure；第二独立真实浏览器编辑旧 63% 时第一个浏览器改为 64%，旧客户端的 CAS 写入被宿主拒绝并回读 64%；检查专用读 RPC 不生成 `/ctx-mod json` 聊天节点。这个验收不是实际外部模型推理测试。见 [web-evidence-v0.2.json](web-evidence-v0.2.json)。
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
REACT_DEPS="$DEPS/node_modules" node test/panel/react-race.cjs
DSH_CLI_BIN="$DEPS/node_modules/@deepseek-ai/dsh/lib/bin.js" node test/panel/profile-e2e.cjs
```

若已有 Chromium，可设 `CHROMIUM_BIN=/绝对路径/chromium`。设置 `DSH_TEST_TARBALL=/绝对路径/安装包.tgz` 可验证冻结安装包，默认打包当前 checkout。成功输出不含令牌的结果，Web 测试在临时目录保存 `web-evidence.json` 和仅含合成会话的面板截图。自行对外分享前应检查内容；真实宿主中的自动压缩、原文恢复和编码续作另见总验收报告。
