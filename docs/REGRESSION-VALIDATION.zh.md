# v0.2 回归验收

这些用例针对 v0.1.0 已经实际复现的缺陷；主机是未经修改的官方 DeepSeek Harness `@deepseek-ai/dsh@0.4.1-alpha.2`，使用真实的 CLI、模型路由、命令入口、工具注册表、会话日志、压缩事务和持久化。**模型是确定性本地脚本适配器，不是远程 DeepSeek 或其他供应商模型。** 没有外部模型 API 调用或计费。运行测试会创建相互隔离的临时 DSH_HOME、workspace、数据目录及测试模型路由，不接触用户现有会话。

## 复现

Linux，Node 24.x，npm 和 pnpm。在本仓库目录：

```sh
host="$(mktemp -d)"
npm install --prefix "$host" @deepseek-ai/dsh@0.4.1-alpha.2
export DSH_CLI_BIN="$host/node_modules/@deepseek-ai/dsh/lib/bin.js"
export DSH_TEST_TARBALL=/absolute/path/dsh-ctx-mod-0.2.0.tgz
node test/real-dsh/regressions.mjs
node test/real-dsh/run.mjs
E2E_CODING_ONLY=1 node test/real-dsh/run.mjs
# 可选: >8192 真实宿主事件的 worker 交接验收
CASES=worker node test/real-dsh/regressions.mjs
```

额外设置 `DSH_TEST_OLD_TARBALL=/absolute/path/dsh-ctx-mod-0.1.0.tgz` 启用真实旧包迁移用例。先安装旧版建立真实 v1 数据，再通过官方 `dsh plugin --profile headless add <tgz>` 升级到目标版，在同一会话验证迁移。旧版不能打开新版数据库，测试为迁移专门开一个新数据目录。未提供旧包时，迁移项明确跳过。

`CASES=ptc,input,overflow,crash,backoff,emergency,migration` 可选择单项或子集，`worker` 大历史用例须单独显式启用。安装包未指定时，脚本在临时目录自动打包当前仓库。所有测试结果保留在终端打印的临时目录；其中有 CLI stdout/stderr、宿主观察记录及 `regression-evidence.json`。本地 PTC 运行使用官方 npm 包内未经修改的 worker（复制至隔离 workspace），为确保它位于宿主沙箱执行世界可见路径而显式配置官方 `launch.bootstrapPath`；文件工具仍执行 workspace-write 沙箱策略。

## 验收项

| 回归项 | 实际验证要求 |
|---|---|
| PTC | 只暴露官方 run_code；实际 write/read，检索嵌套结果及错误的原文，凭文件读结果写账本锚点；记账之后的嵌套 write 阻止常规手动压缩；补记后原生 /compact 成功，跨进程恢复并找回原始 PTC 结果。 |
| 长新输入 | 40k 模型，旧历史低于 95% 阈值，实际新输入会把请求推至上限以上；在向模型发送请求前考虑新输入并压缩，保留输入末尾标记和原用户要求，日志分别展示已有上下文和预计占用。 |
| 原生工具裁剪 | 脚本适配器对外声明 100k，但故意在实际输入超过 12k 时返回供应商溢出错误，验证宿主估算不足时的真实恢复路径。在同一 turn 中连续读取两个超大日志；两次被拒绝后复用宿主裁剪、恢复后可再次恢复，同一工具对保留且被裁掉的中部诊断原文可以凭事件编号取回，无额外摘要。 |
| 提交后的 SIGKILL | 自动压缩完成后、紧接下一请求开始前，仅终止本测试子进程；重启后逐条核对插件 success 的 hostCompactionId 是否确实存在于故障发生时的持久日志。测试不对正在工作的人类会话做故障注入。 |
| 回退退避 | 显式开启可选回退；本地模拟永久摘要拒绝；连续五个小工具步骤不会为同一故障无限重复调用摘要；另在摘要正在执行时通过真实用户命令撤回回退授权，验证返回的旧摘要不再提交。 |
| 应急 | 账本空白时普通 /compact 不允许、模型工具不能绕过；只接受用户显式确认的独立应急命令；生成标明应急来源的本地交接并检索原文。 |
| v1 升级 | 旧包建立真实 native 历史/账本/成功压缩及 PTC 会话。安装新包后旧全局阈值、账本、已确认日志、原文件输出保留，旧 PTC 嵌套事件能够回填原文；旧版全局摘要回退开启不自动继承到新版每个会话（需重新按会话明确授权）。 |
| 大历史 worker（额外） | 真实官方 PTC 执行 4 批共 4200 个合成只读子工具，产生超过 8192 条真实持久宿主事件。实际读文件和记账后重启同会话，走原生 /compact；用 Node async_hooks 观察插件只读交接 worker 的真实创建调用栈，并凭原子事件编号重新读取 Unicode/空格原文。 |
| 原有用例 | 保留既有长会话压缩、热修改阈值、模型变更、明确回退、重启、事件序号原文和实际源码 write/read/edit 续作测试。 |

## v0.2.0 与旧版证据的区别

旧版正向测试的数值、Web 验收与 v0.1.0 安装包历史存档不能代替新版验收。新版工作树快照测试也不能代替最终冻结安装包。对最终包运行上述三套 CLI 测试后，独立生成一份带 SHA-256 的验收记录，并一同交付；这样不会因将结果写回 tarball 而改变已验证的包本身。

## v0.1.0 负向基线

冻结 v0.1.0 安装包 SHA-256：`b791d9fb96eb37f5b905bb1fbfed59338ba9327ec7ec4b518d37ff6b18f46e0b`。在 Debian GNU/Linux 13、x86_64、Node v24.24.0 上已实跑旧版，真实安装/卸载成功；下列回归断言均如预期失败：PTC 原文与写入检查，长输入，工具溢出，提交持久化一致性，同样的永久摘要错误重复 6 次，以及 PTC 历史回填。该基线只用于证明用例能检出缺陷，不能作为新版验收结果。见 [v0.1.0 负向基线证据](regression-baseline-v0.1.0.json)。另外在旧包中重跑更严格的「供应商声明容量与实际拒绝不一致」双溢出、以及新版新增应急命令，也分别如预期失败，见 [补充基线](regression-baseline-v0.1.0-extra.json)。

新版结论将以冻结安装包的独立验收证据为准，不以正在开发的工作树或单元模拟代替真实宿主结果。远程模型遵循记账指令的质量、真实供应商计费、所有操作系统及任意断电时机尚不能由这些本地测试推出。
