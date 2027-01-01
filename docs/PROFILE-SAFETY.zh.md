# Profile、禁用和恢复边界

本版目标宿主仍为 DSH 0.4.1-alpha.2；不要为迁移而重置现有 profile、手改 Session 日志或提升工具权限。

## Web 模式与自定义工具

安装后新建会话，明确选择「CTX 编码」。插件从**当前生效的 Agent Mode（`preset-ptc`）声明**复制子插件树，只有官方隔离 `compaction` 组内的 `compaction-basic` 模块换成 CTX 引擎；用户原来禁用的其他工具、各自配置以及隔离属性保留。不是复制出一份固定的 stock 工具清单，也不会擅自把普通会话迁到 CTX 预设。如果用户自定义的压缩组/引擎不存在、已禁用、已经替换、配置不兼容，或 Agent Mode 自身被关闭、隐藏，插件拒绝派生并打印诊断；不会重新打开这些能力。当非 Web/SDK-preset 平面 profile 包含以宿主 Loader 条件动态禁用的 preset 声明时，仍识别为平面式（不错误关闭 stock/CTX 服务）。对依赖原 preset ID 的第三方工具条件、复杂脚本表达式及非标准组合未作完整兼容性保证。

源预设变更时，DSH 既有活跃 Agent 保留原组合修订（与原生预设机制一致）；新建会话使用重新注册的派生预设。涉及权限或自定义组合时，应在隔离测试 profile 验证可见工具并重新打开会话，不应假设每个第三方扩展都支持派生 preset。

## 平面式 Headless 与 SDK

- **Headless**：单个根组件负责替代引擎；显式停用 `dsh-ctx-mod` 根组件后，宿主原生 stock compaction 即恢复（stock 策略由宿主管理，可能使用模型摘要）。不是在 CTX 失败或账本不足时偷偷切换到 stock。再启用恢复 CTX。若原 stock 引擎配置已自定义为非空参数，插件不替换也不猜测其策略；若 profile/home/launch overlay 特意覆盖了两个组件的开关，用户的高优先级配置仍然有效，应检查 `--dump-config` 和启动诊断。
- **SDK-preset**：与 Web 一样派生隔离预设。SDK 协议没有每会话 preset 选择参数；仅当你明确希望该进程的新会话使用 CTX 时，按官方 SDK-preset 文档将以下内容合并入测试 profile 的补丁或启动 overlay：
  ```yaml
  - id: agent-preset-registry
    config:
      default: ctx-mod
  ```
  保留你现有注册表的其余配置。安装本身不会替你切换默认模式；已记录的普通会话继续原预设。SDK 的 `session/query` 只接受宿主规定的内置斜杠命令（例如 `/compact`），不会将第三方 `/ctx-mod` 文本识别为原生命令；设置可在共享同一数据根的 Web/Headless 原生命令入口管理，或使用宿主应用提供的命令机制。不要在 SDK 普通 prompt 中发送 `/ctx-mod fallback on` 并误认为已授权。
- **普通 SDK、ACP、SDK-minimal、Desktop 发行版及非标准自定义 profile**：没有完整真实验收，勿承诺可直接使用。安装前检查宿主组合是否有唯一可替换的 stock compaction 服务以及所需服务；如果 profile 原来已有自定义引擎或显式开关，不应重置它们。插件会拒绝没有相容 stock 行/源 PTC 的激活；高级 overlay 如主动更改 compaction 开关，应自己核实配置。建议优先使用已验收的官方 Web、Headless 或 SDK-preset。

## 停用、卸载及旧会话恢复

1. 停止当前任务，确认没有在执行的压缩。保留 DSH 的会话存储、profile 配置以及插件数据目录；执行导出前先核实敏感内容，不要将 SQLite 或会话历史提交到 Git。
2. 对 Headless，可使用原生组件停用或完整移除；停用/移除会恢复 stock 引擎。新会话的压缩策略变为宿主默认，可能调用模型。
3. **Web/SDK-preset 的 CTX 会话有宿主记录的 preset ID**。正式卸载后，原文可浏览，但如果该 ID 不再存在，续作将失败 `Unknown agent preset: ctx-mod`。DSH 0.4.1-alpha.2 不支持在已开始的会话直接换到另一 preset。停用 Web 根组件会撤下派生模式与面板，但已绑定的活跃 Agent 仍遵循宿主保留旧修订的机制；重启后没有该模式定义的旧会话不能续作。不要伪造日志或用不经过验证的新同名定义强行替换。首选在卸载前完成重要任务，或将需延续的要求、文件和交接证据移到新的普通会话。
4. 如果误卸载且希望继续**同一旧会话**，停止 DSH、保留原数据根，重新安装**同一个已验证包**到原 profile，再重启，并刷新 Web 浏览器（确保加载同版本客户端）：
   ```sh
   dsh plugin --profile web add ./dsh-ctx-mod-0.3.0.tgz  # 示例：请替换为曾验证的版本
   dsh --profile web
   ```
   SDK-preset 替换 profile 名；对于 v0.1.0 旧会话，若回到该版本使用保留的 v0.1.0 安装包。同一已验证包的恢复路径在真实 v0.1.0 和 v0.2.0 Web 试验中均验证：卸载后续作被宿主拒绝、数据未丢、重装后同会话继续完成本地模拟模型的任务。见 [web-recovery-evidence-v0.2.json](web-recovery-evidence-v0.2.json)。
5. 卸载不是删除历史。删除 DSH 会话会触发宿主永久删除通知，插件尝试事务清理对应 sidecar；这不同于卸载，且不能保证其他备份、不在线 profile 或断电时的物理擦除。保留或清除所有副本要按你的实际需求决定。

## 验收

`DSH_CLI_BIN=/绝对路径/dsh/lib/bin.js node test/panel/profile-e2e.cjs` 使用官方可安装的 DSH CLI 和独立临时目录、模拟模型，不使用任何真实供应商密钥。检查 Headless 根组件启停、动态禁用预设声明不误判平面模式、原生 `/compact` 恢复、重新启用、完整卸载后 stock 继续运行；SDK-preset 显式选择 CTX，实际宿主回读其子配置，检查用户禁用的 Bash 仍为 disabled；SDK 运行期间 HMR 更新源 PTC 禁用 Web，之后新 Session 的 CTX 声明也保持该禁用。证据见 [profile-evidence-v0.2.json](profile-evidence-v0.2.json)。可指定 `DSH_TEST_TARBALL` 重新验证冻结发行包。

恢复测试：先运行 Web 集成测试，记录它打印的临时 lab 目录；然后 `DSH_WEB_EVIDENCE_LAB=/它打印的临时目录 DSH_CLI_BIN=/绝对路径/dsh/lib/bin.js node test/panel/recovery-e2e.cjs`。需要同样的 Playwright/Chromium（如配置了 PLAYWRIGHT_MODULE 或 CHROMIUM_BIN，继续使用）。脚本只接受前一 Web 测试的临时实验目录，主动验证路径和实验标记，不允许指向实际用户 profile。

如需验证 v0.2 → v0.3 的在位升级，在隔离目录用前一版本的 Web 测试生成已含合成对话的临时 lab，再执行上述恢复脚本时额外设置 `DSH_WEB_UPGRADE_TARBALL=/绝对路径/新版本.tgz`。脚本先以原生 `dsh plugin add` 替换该 lab 的包，打开检查旧会话的保存比例及原历史，在同一会话继续；随后卸载并重装新版本验证恢复。这个参数仅允许前述可丢弃测试 lab，不是面向真实用户数据的一键迁移工具；不尝试降级或自动改变 preset。
