# v0.1.0 历史验证边界与复现

> **历史存档：** 本文及链接的 `real-dsh-evidence.json`、`real-coding-evidence.json` 来自 v0.1.0 冻结包（SHA-256 `b791d9fb96eb37f5b905bb1fbfed59338ba9327ec7ec4b518d37ff6b18f46e0b`）；下表数值不能当作 v0.2.0 的实测结果。新版本增加的回归及新版验收见 [v0.2 回归验收](REGRESSION-VALIDATION.zh.md)。

真实运行的是发行版 DSH、Cordis 插件加载器、持久 Session、Agent Loop、原生工具、模型路由、命令注册表和上下文压缩事务。**模型是本地脚本化的两条适配器路由，不是 DeepSeek 或其他远程模型**。脚本控制一次真实文件读取、正常记账和历史检索，而不是直接调用插件的 handoff 生成函数。模型看到的下一次请求含交接文本和原样保留的新输入。测试验证的是可观察的请求内容及继续工作所需的证据；它不能证明任意真实模型都一定会记账或作出正确下一步决策。

## 已运行的版本与用例

- 测试宿主：npm `@deepseek-ai/dsh@0.4.1-alpha.2`，上游标签 [dsh-v0.4.1-alpha.2](https://github.com/deepseek-ai/deepseek-harness/tree/361c7c02f1cdfd9afb63042cbbdf7f909d127754)。Node v24.24.0，pnpm 11.25.0，Debian GNU/Linux 13，x86_64。
- 用 `npm pack` 打包；在全新的隔离目录用 **`dsh plugin --profile headless add <tgz>`** 安装，验证 profile 包含该 bundle。通过 `dsh --profile headless --json` 建立会话，之后每次以同一个 `--session-id` 恢复。最终由 `dsh plugin --profile headless remove dsh-ctx-mod` 卸载并检查清单。没有修改官方 DSH 源码或宿主包。
- 下表为[实际运行 JSON 证据](real-dsh-evidence.json)中这次运行的数值，单位是宿主估算 token，而非账单或外部 tokenizer 报告。运行路径长度、工具说明、宿主版本都会使数值略有变化；断言不绑死这些观测数。

| 用例 | 观察到的结果 |
|---|---|
| 实时修改阈值 | 在同一进程、同一轮模型的相邻步骤间调用真实 DSH 的人类命令入口，未写数据库、未重启。200,000 窗口、20,000 输出预留，95% 的实际阈值为 **180,000**。占用 **19,792** 时将比例设为 7.5%，实际阈值变成 **15,000**。下一安全步骤即从 **19,910 降到 6,406**。|
| 正常连续压缩 | 同一会话继续读第二个日志；未补记时先安全拒绝（**20,272→20,272**），补记后 **20,401→6,567**。两次成功的前后值均由独立观察器在对应宿主 `compaction/start`/`compaction/end` 读取 tokenMeter，并与插件日志的同一 compactionId 对账。|
| 模型切换与继续任务 | 恢复同一会话换至 100,000 路由时，7.5% 实际为 **7,500**。另测同一轮中用宿主 `agent.model.select()` 从 200k 切到 100k（12%），占用 **21,693** 低于旧阈值 24,000、高于新阈值 12,000，触发 `model-switch` 压到 **6,838**。下一个模型请求的检查点同时含已确认的 UTC 要求和记账的下一步。|
| 原文检索 | 重启后经真实模型工具调用 `ctx_history(search)` 找到被原生 checkpoint 覆盖的首轮工具结果 **#18**，`ctx_history(read, field=raw)` 从该序号读回含 Unicode 路径、退出码和连续双空格的原文，并核对宿主 append-only 日志。|
| 手动压缩 | 在空闲边界走宿主命令注册表的 `/compact`，**20,919→6,698**，随后同一会话继续回答。不是将斜杠命令作为普通 prompt 喂给模型。|
| 实际编码修改 | 独立 [编码用例](real-coding-evidence.json)使用原生 `write` 新建 parser-fixture.js，`read` 校验 UTC 常量行，记下含该行的锚点及后续任务。恢复同一会话执行 `/compact` 后，送给下一次模型的交接包含文件名、精确锚点和下一步。随后通过原生 `read/edit` 添加 `export const logVersion = 2;`，在磁盘核对两行完整内容。无辅助模型请求。|
| 中断与恢复 | 另一次实际 `/compact` 在宿主发出 `compaction/start` 时对**本测试子进程**发送 SIGKILL。新进程恢复同一会话，日志显示 `interrupted`，没有把未确认的事务标为成功、没有虚构 after 值；再次从 #18 找回原文。|
| 摘要调用边界 | 默认路径（包括缺少新账本时的失败）观察到 **0** 次辅助模型请求。在单独步骤中显式执行 `/ctx-mod fallback on` 并制造缺账，观察到 **1** 次由 DSH 标记 `purpose=compaction` 的脚本化模型请求，宿主保存 `llmStreamCall=true` 的摘要且插件成功日志标明 `host-llm`，然后关闭回退。|

## 复现

在独立目录安装官方 CLI（需可用的 Node、npm、pnpm 与网络，测试模型本身不访问外部 API）。POSIX shell：

```sh
# 当前目录为该 Git 仓库
testhost="$(mktemp -d)"
npm install --prefix "$testhost" @deepseek-ai/dsh@0.4.1-alpha.2
DSH_CLI_BIN="$testhost/node_modules/@deepseek-ai/dsh/lib/bin.js" node test/real-dsh/run.mjs
```

同一条命令另加 `E2E_CODING_ONLY=1` 会运行独立的真实文件修改与继续编辑用例（而不是长流程）。若要验指定发行包，额外设置 `DSH_TEST_TARBALL=/绝对路径/dsh-ctx-mod-0.1.0.tgz`。脚本建立新的临时目录，不使用已有个人 DSH profile；其中保留安装输出、每阶段 stdout/stderr、请求/事件观察记录和 evidence.json，结束时输出位置。夹具产生的日志、文件和模型回复均是合成测试数据。故障注入仅对创建的 DSH 测试子进程生效。实际用户不要对运行中的工作会话做此操作。

## 未覆盖／不能由该测试推出

这里的端到端用例通过 headless 入口和真实人类命令服务，不代表在 Web 浏览器里手工点击过所有控件。已独立实际操作的 Web 控件详见[Web 验收](WEB-PANEL.zh.md)和[浏览器验收证据](web-evidence.json)。没有调用真实外部供应商、验证输出质量、访问/计费、Windows/macOS/Desktop 或保证其他 DSH 预发布版本兼容。这里没有模拟所有磁盘/断电边界或并发写入，不应将单个 SIGKILL 用例解读为任意 I/O 故障下的耐久性保证。
