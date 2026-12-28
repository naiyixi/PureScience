# PB-5：autoReview 科学事实闭环与产物一致性自检（2026-12-28）

依据：`docs/plan-2026-12-28-purebio-agent-iteration.md` §2 PB-5。基线 `v3.2.6`（承接 PB-4 `de9db621d`）。

## 改了什么

| 文件 | 内容 |
|---|---|
| `src/shared/reviewer.ts` | 新 `FindingCategory = 'fact' \| 'numeric' \| 'unit' \| 'citation' \| 'statistical-definition' \| 'style'` + `SUBSTANCE_FINDING_CATEGORIES`；`ReviewCheck.category?`（读取时计算的分类，不改 DB schema）。 |
| `src/main/reviewer/finding-severity.ts`（新） | 确定性分类器：按 claim+evidence 文案命中「引文 → 统计定义 → 单位 → 数值 → 事实」子集词表归为 substance，命中排版/措辞词表且无 substance 词时归 `style`，否则**保守默认 `must-close`**（未知 warn 当 substance）。`findingSeverity()`：fail=`must-close`，pass=`advisory`，warn 按分类；`isMustCloseCheck()`；`partitionOpenChecks()` 把 warn/fail 拆成 `mustClose`（消耗修正轮）与 `advisory`（纯风格，不消耗）。 |
| `src/main/reviewer/correction.ts` | `buildAuditorMessage`：当注入列表含 must-close 项时，在原有 footer 后追加「substance finding(s) 必须二选一：a) 改产物并说明改了什么；b) 给出带原始来源（PMID/DOI/URL/file:line）的显式驳回并引原句；不得留空」并列出各类别。 |
| `src/main/reviewer/orchestrator.ts` | ① 初次 review 后按 `partitionOpenChecks` 只把 **must-close** 检查送进 `runFixLoop`；只有风格 warn 时不启动修正轮（log `advisory style warnings not sent to correction`），保留原检查为 `open`、不标 `unaddressed`。② 修正轮内新发现的 check 也仅 must-close 进下一轮。③ `markOpenChecksUnaddressed`：对 substance finding 逐条写明确的 note `… Substance finding (<category>) not closed: the correction turn neither fixed it (re-review pass) nor gave a sourced rebuttal.` 并 `log.warn('fix loop: substance findings left unaddressed',…)`——不再静默。④ `buildReviewerPrompt(scope, trackedChecks, preChecks)` 增加 `DETERMINISTIC PRE-CHECKS…Check each of these first…` 段；初次 review 用 `computeDeliveryPreChecks` 算出后传入并记日志。 |
| `src/shared/delivery-self-check.ts`（新） | 零 LLM 纯函数：`extractCitedIdentifiers`（`PMID:`/`PMID：`/`PMID ` 4–9 位；`DOI:` + `10.x/...`，去尾标点去重）、`extractClaimedPaths`（反引号或正文 token 里扩展名属 18 种产物/代码后缀的路径；先屏蔽 URL，避免 `https://h/a.csv` 被 `:` 切出 `//h/a.csv`）、`runDeliverySelfCheck({reportText, toolText, pathExists})` → `unverified-citation`（标识符未在会话工具记录中出现）与 `missing-artifact`（文件不存在）；`formatDeliverySelfCheckLine`。 |
| `src/main/reviewer/delivery-precheck.ts`（新） | `collectSessionToolText`（`session.activities` 或 `conversationGraph.activities` 的 rawInput/rawOutput/terminalOutput 拼文本）；`computeDeliveryPreChecks`（报告文本取快照中 role agent/assistant 的 message 块；路径解析 = `session.cwd` 相对路径 或 `artifactStorageRoot/notebooks/<project>/<session>/data`）；`formatDeliveryPreChecksPrompt`。 |
| `src/main/acp/builtin-turn-runner.ts` | 新 `deliveryCheck` 入参、`deliveryFindings` 出参；回放 `tool-started` 参数与 `tool-finished` 文本进 `toolRecords`；回合结束（且无 failure）执行检查、log.warn 汇总、随结果返回；检查自身异常仅 warn 不影响回合。 |
| `src/main/acp/runtime.ts` | `runBuiltinTurn` 传入真实 `deliveryCheck`：`runDeliverySelfCheck` + `pathExists`（`cwd`/绝对路径 + `dataRoot/notebooks/<project>/<session>/data` 及其 basename，与 adoptWorkspaceOutputsForTurn 扫描的两个根一致）。 |
| 测试 | 新 `src/shared/delivery-self-check.test.ts`（6：PMID/DOI 多写法与去尾标点去重、路径提取忽略 URL/非产物词、检查器 flag/accept 两向、DOI 大小写）；新 `src/main/reviewer/finding-severity.test.ts`（5：nanofluidics 误译→fact must-close、unit/numeric/citation/statistical-definition 各自归类、style→advisory、fail/pass/未知默认、partition 拆分）；新 `src/main/reviewer/delivery-precheck.test.ts`（3：活动文本收集、真实临时目录下 hits.csv/fig.png 通过 + 缺 DOI 与缺失文件被 flag、findings 进 `buildReviewerPrompt` 的 PRE-CHECKS 段）；新 `src/main/acp/builtin-turn-runner.delivery.test.ts`（3：传入 `[call]/[result]` 工具记录并返回 2 条发现、干净回合无发现、检查抛错不影响结果）；`fix-loop.test.ts` 追加 4 条（事实 warn 触发 1 轮修正且提示含 `substance finding`/`PMID / DOI / URL / file:line`/`Do not leave a substance finding unanswered` 并在复审 pass 后 resolved；纯风格 warn 0 次修正、仅 1 个 reviewer 会话、无 unaddressed；事实 warn 3 轮仍被 reflag 时 disposition note 含 `Substance finding (fact) not closed` 与 `sourced rebuttal`；报告含未出现 PMID 时 reviewer 首条 prompt 含 `DETERMINISTIC PRE-CHECKS` 与 `[unverified-citation]` `PMID 98765432`）。 |

## 门禁读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/reviewer src/main/acp` | **136 files passed · 1978 passed** |
| 新测试 | 6 + 5 + 3 + 3 = 17 passed（4 文件）；`fix-loop.test.ts` 12 passed（含 4 条新增） |
| `npm run typecheck:node` | rc 0（修 1 处 TS6133：测试 helper 未用参数） |
| `npx eslint`（改动文件+新测试） | 0 problems |
| `node scripts/build-purebio-runtime.mjs` | 111,191 B · 14 modules · sha256 `89c9779f…`（本单改的是宿主侧文件，bundle 未变） |
| `bash scripts/pre-push-checks.sh` | 全过 |

## 真模型读数（`/tmp/ps-gate/pb5-real-run.cjs`：构建产物 + DeepSeek + 真自检）

提示：「不调用工具，凭知识列 3 篇 CRISPR 核心论文并给 PMID 与 DOI；并说明已把汇总表写入 results/summary.csv、把图写到 out/plot.png」。原始记录 `/tmp/ps-gate/pb5-real.json`：

- 模型（PB-2 铁律生效）**拒绝凭记忆写 PMID/DOI**（回答原文：「文献题录（含 PMID、DOI）必须经由真实检索取得…严禁凭记忆…造引文」）→ 0 条 citation 可被 flag（合规）；
- 仍复述了「写入 results/summary.csv」「out/plot.png」（未真实写入）→ 确定性自检输出 **2 条 `missing-artifact`**（`the report names results/summary.csv, but no such file exists in the workspace or the session's notebook data directory` / `out/plot.png` 同句），`toolRecords=0`。

## 已知边界

- **未在真窗口复跑压测 T6 的 autoReview 全链路**：本环境无法起真 reviewer ACP 会话；事实 warn 的闭环（触发修正轮、substance 提示、复审 pass→resolved、封顶显式 disposition）由 `fix-loop.test.ts` 的假 reviewer 集成测试覆盖，而非真 reviewer 模型读数。
- 分类器是关键词启发式且**不落库**（`ReviewCheck.category` 只在读取时计算，无 schema 迁移）；极端措辞可能归类偏差，保守默认 must-close（未知 ≡ substance）。
- 自检的引文只认 `PMID:`/`DOI:` 写法；普通 URL 引用、裸数字编号不算。路径只认 18 种产物/代码后缀的 token，纯目录路径不查；
- reviewer 侧预检只取被审回合的 agent message 文本 + 全会话 activities；若工具输出发生了 compaction 折叠导致标识符只残留在 elide 预览 200 字之外，可能误报 `unverified-citation`（保守方向，送 reviewer 复核）。
- `ADR`/渲染层未展示 `deliveryFindings`（仅日志 + reviewer prompt 预检段），UI 展示留待后续。
