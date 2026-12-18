# 已知限制复核台账（每版一次，逐条对到能力台账）

> 这份文件回答的是**这一版有没有逐条看过还没做完的能力**。范围由 `docs/capability-ledger.json` 决定：
> 里面状态为 ⚠️ 部分 / ❌ 未做的条目，在这里一条不多、一条不少。机器可读的同一份数据在
> `docs/known-limitations.json`，两者由 `scripts/ci/known-limitations.test.ts` 钉在一起；
> 发布前的门禁是 `node scripts/ci/known-limitations.mjs --version <版本>`（`release.yml` 的
> `Release preflight` 里跑）——没过就不发。
>
> 三种结论：**未变**（这一版没有改动它，说明里写这次看到了什么）、**收窄**（缺口变小了，写清小在哪）、
> **已修**（必须给出提交，并把能力台账同时改成 ✅ —— 修了却让台账继续写「部分」是矛盾，不是修）。
> 同一版 CHANGELOG 里的「已知限制复核」块必须逐条一致；发布页正文由 CHANGELOG 生成，所以这一条
> 同时保证页面与 CHANGELOG 说同一件事。
> 本轮复核：**v3.2.1 · 2026-12-16**，针对 v3.2.0 之后的 main。范围 = 能力台账里 10 条未验收项，
> 逐条见 `docs/known-limitations.json`。v3.1.1 的补记与 v3.2.0 的复核分别记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N6、N9、N13、N24、N31 已按规则移出，下表是 10 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N8 | 内置回合的计划审批只在 macOS 有真窗口读数（`PlanReviewBoard` 工具调用级计划板已退役，Session Plan 是唯一计划表面） | 收窄 | 本版：三档权限门在生产路径生效并有真窗口读数（ask 档 write 上卡、Deny 后文件不存在且模型收到具名理由、Approve 后 28 字节落盘、read 不问）；内置回合接上同一条 Session Plan（`generate_plan` / `update_step_status`，`builtin-agent-plan.spec.ts` 10 passed / 2.9 m：批准、拒绝、打字反馈提修订、修订被批准、修订再被拒绝、blocked/skipped 收尾、终态重复记账），并修掉「被拒绝的回合结束后发送键锁死」的快照竞态（`runtime.ts` 的 `emitState` 移到 `release` 之后；批准前先 `flushSessionPersistence`）；仍未覆盖：只有 macOS 读数。12-18：无生产调用方、无 UI 的工具调用级计划板 `PlanReviewBoard` 已退役（`src/main/agent-runtime/plan-review.ts` 与单测删除、`index.ts` 去掉导出，守卫 repro 0 命中），计划表面只有 Session Plan 一套。 |
| N10 | 内建运行时的灰度开关：只剩与 Claude Code 互切互不回归的一格矩阵读数 | 收窄 | 本版：`setBuiltinAgent(100%)` 后真窗口跑完一回合并读出用量的读数仍在（`builtin-agent-usage.spec.ts`）；12-18：外部后端互切矩阵补上 Codex 一格 —— 真窗口 `agent-backend-switching-codex.spec.ts` 1 passed (26.6s)：OpenCode 基线 → Settings→Agent `Re-detect` → `Use Codex` 确认 → Codex 回合 → 切回 OpenCode，三段会话 `agentFrameworkId` = `opencode` / `codex` / `opencode`（Codex 走应用托管的 codex-managed 一对，夹具替身，Windows 跳过，未调真 Codex CLI 或模型）；既有的 OpenCode ↔ CodeBuddy ↔ builtin 矩阵复跑 1 passed (29.1s)，无回归；仍缺：Claude Code 一格（`claude-agent-acp` 打包模块入口，需假启动链夹具）。 |
| N16 | 复现分级不落 Prisma 列（落版本旁衍生文件 `reproduction-grade.json`），R3 永不可达 | 收窄 | 本版：分级落盘在版本旁的衍生文件（未进 Prisma 列），重开面板读得回来并标明检查时刻；同一版本多次检查保留 history（最新在前，上限 20 条），真窗口重启后读到更早的级别/缺口/时刻；R3 仍被 `no-third-party-attestation` 挡死。 |
| N22 | 图像版本回退单次上限 8 MB（更大的版本以 too-large 具名拒绝） | 收窄 | 本版把图像版本的并排对比接进预览面板（`PreviewFileSurface` 对比门 = `editableText` 或 `comparableImage`，真窗口读数 `naturalWidth>0` + 两版并排 + `Different bytes`，2026-12-13）；显式出图入口已落（composer「+」→ Generate image 对话框 → POST /images/generations → finalized Version；假 provider 真窗口 1 passed 32.4s，同文件名再生成即 v2）；真实图像服务读数已取：Zhipu cogview-3-flash 真窗口 1 passed 40.5s（zhipu_probe.jpg 32,443 B / image/jpeg / 10.7 s）；仍缺：回退单次上限 8 MB（readVersionContent 对更大版本以 too-large 具名拒绝）；TIFF 不在可比集合（Chromium 不解码）、对比上限 12 MB。. |
| N25 | K8s 与 HF Jobs 后端不存在（Ray 已通并有真集群作业读数） | 未变 | 本版没有动它：Ray 已通（真集群作业 `raysubmit_PFsiArUzph2kFpcE` succeeded、调度读数 `status=success exit=0 artifact=yes`）；`ExternalComputeKind` 仍只有 modal/nvidia_nim/ray，K8s 与 HF Jobs 仍为零（HF Jobs 需 Pro/Team/Enterprise 套餐 + token）。 |
| N28 | 中文临床模板：伦理 / 统计分析计划 / 病例系列三份只验了前四章真模型成稿（全文未成稿）；整份 16 章用例负载高时偶发 300 秒不落文件 | 收窄 | 本版取到伦理 / 统计分析计划 / 病例系列三份模板各一次前四章真模型成稿（章标题各自逐条相等，前四章占位符 21/21、24/24、20/20，3 passed 1.4m，2026-12-15）；「方案」整份 16 章成稿读数仍在（9629 B、66/66 占位、`profile=full`）；仍缺：三份新模板全文（12/14/12 章）没有各自的真模型成稿；整份 16 章用例在高负载下偶发 300 秒内不落文件（未定性）。 |
| N30 | 离线安装包与内网升级：缺整机断网安装的证明与内网升级（更高版本签名包） | 收窄 | 本版读数：x64 与 arm64 各一条原地升级 3.1.1→3.2.0（`downloadedBytes` 与 `latest-mac.yml` 的 zip `size` 逐字节相等、`Gatekeeper accepted`、`data=userData:kept storage:kept`，2026-12-10）；坏包被拒（`state=error reason=integrity`，目标文件与 `.part` 都不存在）；篡改包应用层（codesign/spctl exit 1）与映像层（`hdiutil attach` exit 1）各被拒；仍缺：整机断网安装（无票据 `.app` 被判 accepted 属 syspolicyd 缓存，不能归因于票据）与内网升级。 |
| N32 | 全链路验收：缺整机真断网与内网升级（本机段已贯通） | 收窄 | 本机段一次贯通读数（2026-12-14/15，打包版 v3.2.0）：镜像包逐字节对 feed → 断网等效首启进首次设置 → 真课题 15m44s（km.png 72801 B、log-rank 10.3267、p=0.001311）→ 导出 83532 B → 仓库外 `env -i` 零依赖校验 ok → 导入后界面「运行重放」判「所有可比对的产物逐字节一致」且环境指纹相同；进程树 OS 级封网（sandbox-exec `(deny network*)`）下首启与界面重放各一段录像；仍缺：整机真断网（只做到进程树级封网）与内网升级。 |
| N35 | 化学工具：HTTP 传输只有 parity 级证据、开关粒度是整机（没有按项目/按会话关） | 收窄 | 本版界面开关已落（053fbb919，设置 → 工具，关掉即不给新会话挂服务器；真窗口 `tools-switch.spec.ts` 1 passed）；RDKit 描述符/子结构/相似度 MCP server 接进会话（929fe829a、472a405c0），HTTP 传输只有 parity 级证据；相似度三种度量（Tanimoto / Dice / 余弦）同出一对指纹，指纹可选 Morgan(r=2, 2048) 或 MACCS keys（真进程 roundtrip PASS：morgan 0.448276 / 0.619048 / 0.625463，maccs 0.73913 / 0.85 / 0.851064）；仍缺：开关粒度只有整机（没有按项目/按会话关）；ChemCrow 本体未接。 |
| N36 | 工具维度记账：只覆盖活动已进会话图的回合 | 收窄 | 本版：内置工具事件把 `providerToolName` 写成工具自己的名字（旧值 `purebio` 让内置工具在工具表里全塌成一行，741d7cd19），真窗口 `builtin-agent-tool-usage.spec.ts` 1 passed：持久会话图两条 `providerToolName` = `write` / `read`，Settings → Token usage 表每工具一行（`read` 1 / `write` 1）且无 `purebio` 行；「每日活动」热图加 Tool calls 维度（30 天逐日总调用数，取自同一份会话图 `kind === 'tool'` 活动，30 天合计 = 工具表 `totalCalls`；9 语下拉项 `settings.toolCalls`；单测 2 新例 + 渲染 1 新例）；工具表每工具一行加 30 天逐日调用柱（`recentLocalDayStarts` 同一日轴、period 过滤前累加，悬停 / `aria-label` 给出 30 天合计与峰值日，9 语列头与摘要，单测 1 新例 + 渲染 1 新例）；工具区加「导出 CSV」（当前表行：10 个固定英文列 + 30 列 `calls_<本地日>`，逗号/引号/换行转义，公式前缀加 `'`，缺失耗时留空，UTF-8 BOM，走既有 `saveBlobFile` 通道，文件名 `tool-usage-<period>-<本地日>.csv`，取消与无桥各有具名文案，9 语 4 键；单测 7 例 + 渲染 2 新例）；模型表导出 CSV（7 个固定英文列 model/provider/turns/input_tokens/cache_tokens/output_tokens/total_tokens，provider 缺失留空，文件名 model-usage-<period>-<本地日>.csv；单测 3 例 + 渲染 2 新例）；每日活动表导出 CSV（date + 9 个指标列共 10 列，30 行旧→新，daily-activity-<本地日>.csv；单测 4 例 + 渲染 2 新例）；三张表共用一层 CSV 转义 / BOM / saveBlobFile 驱动（csv-export.ts），4 个键改名 settings.usageExport*（9 语）；工具表导出写全部命中工具：表格是前 20 行（`limit`），导出用 `limit: Infinity` 重排序一次算齐（`matchedTools` = period + `minCalls` 过滤后的行数，在 `rows.slice` 之前取），命中 > 20 时表下明说「只显示前 N 个工具（共 M 个）—— 导出 CSV 写出全部 M 个」（`data-slot=tool-usage-truncated`，9 语 1 键 `settings.toolUsageTruncated`；单测 1 新例：25 工具 → 表 20 行 / `matchedTools` 25、`limit: Infinity` → 25 行 + 渲染 1 新例：22 工具 → 表 20 行 + 提示 + 导出 23 行含 `tool_21` / `tool_00`）；工具表趋势柱随所选期间联动（`trendWindowDays`：今天 1 天、本周周一到今天、最宽 30 天；`buildToolUsageAnalytics` 新增 `trendDays`，`dailyCalls` 只按该窗口累加，柱高之和与同行的调用数相等；列头与摘要改带 `{days}`（9 语 2 键改占位）；导出 CSV 的逐日列同窗（今天 1 列 / 周四的本周 4 列）；单测 2 新例 + 渲染 1 新例；真窗口 `e2e/certification/token-usage-exports.spec.ts` 1 passed (14.7s)：只 stub 原生保存对话框，趋势列头与柱数随期间变（`Last 30 days` 30 根 → `Today` 1 根 → `This week` 周五 5 根），三张表的导出按钮各写出一份真文件并从磁盘读回：工具表 40 列（10 固定 + 30 个 `calls_<本地日>`）、UTF-8 BOM、2 行 `write`/`read`（`Today` 再导 11 列）；模型表 `probe-model,builtin,1,36,0,9,45`（3 个模型步 × 12/3）；每日活动 31 行、今天 `tool_calls`=2）；每工具 token 归属已接（提案步所报总计 ÷ 该步提案的调用数，按行汇总后四舍五入一次；无步报告打 `—` 不写 0；9 语说明键 `settings.toolUsageTokenNote`；工具表新增 input/output 两列，导出 CSV 固定列 10→12；单测 2 新例 + 渲染 1 新例；真窗口 `token-usage-exports.spec.ts` 1 passed (13.5s)：只 stub 原生保存对话框，工具表 CSV 从磁盘读回 `write`/`read` 两行 token 列 = `12` / `3`（每步 12/3、stepCalls 1）；首跑红在 `appendEvent` 逐字段重建把 `toolStepTokens` 剪掉，已补）；模型表 CSV 末尾追加 `(unattributed)` 汇总行（未归属回合的整份拆分 turns/input/cache/output/total，模型列写哨兵、provider 列留空；无未归属回合时一行不加；单测 3 新例 + 渲染 1 改断言）；真窗口 `token-usage-exports.spec.ts` 1 passed (23.5s) 证明无未归属回合时模型表文件逐字节不变；仍缺：只覆盖活动已进入会话图的回合（老会话与不落活动的后端不进表）；`(unattributed)` 汇总行本身没有真窗口读数（需假 `claude-agent-acp` / `codex-acp` 启动链夹具，立案在 N10）。 |

合计：**10 条** —— 1 未变 · 9 收窄 · 0 已修。本表只列仍未验收的条目（N5、N6、N9、N13、N31 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
