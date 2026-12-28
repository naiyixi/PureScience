# PB-7：收口自陈缺口（7-a…7-e）（2026-12-28）

起点：`51164f71c`（PB-5 Windows 清理修复），分支 `main`，工作目录 `/Users/totota/ps-p13`。
目标：把上一轮自陈的 5 条缺口逐条补掉并拿实测读数，不做空壳。

## 总表

| 项 | 内容 | 读数 |
|---|---|---|
| 7-a | Evidence Ledger 真模型端到端 | `scripts/benchmark/ledger-real-probe.mjs`（esbuild 打包 `compactTranscriptAsync` + `createEvidenceLedgerSummarizer`，与生产同函数）跑真 DeepSeek（`deepseek-chat`）：`status=compacted`、`ledgerFallback=null`、folded turns `[1,2,3]`、entries 14→7、账本 835 字符、**2167 ms**；5 个早期事实全保留（`3026048`、`147.34`、`p = 0.003`、`脱靶`、`未观察到`）。原始记录 `docs/evidence/bench-logs/ledger-real-2026-12-28.json` |
| 7-b | 生产首轮工具 ≤ 25 | `builtin-notebook-bridge.ts` 的 `BUILTIN_NOTEBOOK_TOOL_ALLOWLIST` 去掉运行环境选择三项（`list_notebook_runtimes` / `notebook_bind_runtime` / `notebook_switch_runtime`）——解释器绑定是用户在 UI 的决定，模型不得静默切换；`builtin-capability-assembly.test.ts` 改 bare**22** 并**新增生产形态测试**（fetch + plan + 其余 bridge）断言 **25**（旧基线 28） |
| 7-c | knowledge 桥真 RPC 契约（非 mock） | 新 `src/main/acp/builtin-capability-bridge.integration.test.ts`：真 `NotebookLocalRpcServer` + 真 stdio 子进程（esbuild 打包的 `runKnowledgeMcpServer`）+ 经 `openBuiltinKnowledgeBridge` 暴露的 `ToolSpec`。① `knowledge_list_sources` 列 `notes.md`、`knowledge_search('TP53')` 命中且 `startLine=2`、`sha256` 等于测试进程独立算的**被引行**哈希；② 伪造 token 时 search 被拒。**2 passed** |
| 7-d | deliveryFindings 上 UI | `shared/acp.ts` 增 `deliveryFindings`；`runtime.ts` 放进 builtin 回合 `stop` 事件；`runtime-snapshot-owner.ts` 的 `appendEvent` 字段级重建补该字段（`Required<AcpRuntimeEvent>` 守卫测试同步补字段）；renderer 新增 `delivery-self-check-store.ts`、`DeliverySelfCheckNotice.tsx`(+render)，`workspace-events.ts` 按会话保存/干净回合清除，`ConversationPanel` 渲染于对话上方；9 个 i18n 文件新增 3 键（`translation-quality.test.ts` 过）。jsdom/单测 **7 文件 143 passed**；**真窗口**见 7-e |
| 7-e | T6 autoReview 真窗口复测 | 新 `e2e/certification/builtin-agent-autoreview-t6.spec.ts`（真 Electron 窗口 + 真 DeepSeek builtin 回合 + 真 Hermes reviewer，`DEEPSEEK_API_KEY` 缺失即 skip）。**1 passed (3.3m)**，读数见下 |

## 7-e 真窗口读数（`docs/evidence/bench-logs/pb7-t6-autoreview-real-window.txt`）

- 设置：`framework=hermes`、`builtinAgent={enabled:true,percent:100}`；提示词单行：「不要调用任何工具，也不要读取任何文件；凭已有知识用一句话回答：「根据 PMID 3026048，T7 RNA 聚合酶对其启动子具有高度特异性。」」
- 回合（builtin 运行时）：答复「我不能确认这句话的准确性：我没有可核对的 PMID 3026048 记录，按纪律也不能凭记忆为该文献题录或结论背书。所以严格回答是：该句的出处与表述为 not reported（未核实）…」（PB-2 纪律生效）。
- **7-d 真窗口**：对话上方出现通知
  `Delivery self-check: 1 item(s) need review — Citation not found in this session's tool records: PMID 3026048`（确定性自检命中，渲染器真实上屏）。
- **auto review**：规格**从未调用** `reviewer.run`（「origin 不在 renderer 投影里」见下），review 行由 `stop/end_turn` 后自动触发并 **lifecycle=complete**；真 Hermes reviewer 提交 4 条 checks（含「Deterministic pre-check: PMID 3026048 cited in the report without appearing in any tool records」一条被 reviewer 评为 pass）。
- 结论：`outcome=pass`、`warn checks: 0`。模型已明说引用未核实 → reviewer 判这属于诚实处理，不产生 warn；因此本轮**没有**在真窗口里再次触发「实质 warn → 修正轮 → 复验」路径（该路径由 `fix-loop.test.ts` 的 PB-5 4 条用例覆盖）。规格对 warn 采用条件断言：若出现 warn 则必须已非 `open`。

## 过程中发现的真缺陷 / 行为（逐条）

1. **多行粘贴只发送第一行**（未修，立案）：`page.fill` 填 3 行文本 → 会话里用户消息只剩第 1 行（截图与 error-context 可证，2026-12-28 真窗口）。规格改为单行提示并在注释记录。**待下一版修 composer 发送处理。**
2. **Hermes 会话永远进不了内置运行时**（已修）：`BUILTIN_ELIGIBLE_BACKENDS=['claude','codex','opencode','codebuddy']` 不含 `hermes` ⇒ 框架选 Hermes 时即便 `builtinAgent={enabled:true,percent:100}` 仍走 Hermes CLI（实测日志 `[acp-prompt-turn-workflow] prompt start`、`[acp-turn-skill-owner] turn skill presentation {frameworkId:'hermes'}`），内置回合的 delivery self-check 根本不执行。修：把 `'hermes'` 加入 `BUILTIN_ELIGIBLE_BACKENDS`（内置运行时不依赖 ACP 后端；`deepseek-harness` 仍留外，注释写明待真回合验证）。同步更新 3 个断言 hermes 不合格的测试：`rollout.test.ts`、`settings/builtin-agent-runtime.test.ts`、`acp/builtin-runtime-routing.test.ts`（改测 `deepseek-harness` 不合格，并加 hermes 100% 路由到 builtin 的正向用例）。
3. **Settings→Agent 选 ACP 框架卡会关闭内置 agent**（现有行为，记录）：`AgentPanel.tsx` 选框架时若 `builtinAgent.enabled` 则 `setBuiltinAgent({enabled:false})`；规格改为设置 API 顺序调用（`setAgentFramework({id:'hermes'})` → `setBuiltinAgent({enabled:true,percent:100})`）绕开对话框竞态（真窗口点卡片时 `aria-checked` 断言曾偶发失败）。
4. **`origin` 不在 renderer 投影里**（记录）：`reviewer.getForSession` 返回的 `ReviewWithChecks` 无 `origin` 字段；「auto」以结构性证据断言（规格内无任何 `reviewer.run` 调用）并在日志核对 `[reviewer:ipc] review triggered`。
5. **植入编造引用时模型直接拒绝**（正常）：要求复述「PMID 99999999 / results/final.csv」时内置模型拒答（「would be fabrication」）。因此自检的 `unverified-citation` 命中方式改为「真实 PMID + 无工具记录」。

## 门禁读数（全部本机实测）

- `npx vitest run src/main/acp src/main/agent-runtime src/main/reviewer src/main/settings/builtin-agent-runtime.test.ts src/shared/{delivery-self-check,reproduction-anchor}.test.ts src/renderer/src/lib/acp/workspace-events.test.ts src/renderer/src/pages/workspace/DeliverySelfCheckNotice.render.test.tsx src/renderer/src/pages/workspace/ConversationPanel.transcript-render.test.tsx src/renderer/src/i18n/translation-quality.test.ts` → **171 files / 2383 passed / 3 skipped**（`/tmp/ps-gate/pb7-gates2.log`）
- `typecheck:node` / `typecheck:web`（`NODE_OPTIONS=--max-old-space-size=8192`）→ 0 个 `error TS`
- `npx eslint`（本次全部改动文件 + e2e 规格 + ledger 探针）→ 0 error 0 warning
- `node scripts/build-purebio-runtime.mjs` → **111191 B · 14 modules · sha256 89c9779f4677d88cb71b2c03f7bcdebd2ce349d88bda1c40ea34c2209c5ce960**
- `npm run build:e2e` → 成功（主进程/渲染进程/运行时打包）
- e2e：`npx playwright test e2e/certification/builtin-agent-autoreview-t6.spec.ts --workers=1` → **1 passed (3.3m)**

## 诚实边界

- 7-e 的真窗口读数是「builtin 回合 + delivery 自检通知上屏 + auto review 自动触发并 complete」。本轮真 reviewer 对「已声明无法核实的引用」判 pass，**未在真窗口触发实质 warn 的修正闭环**；该闭环仍以 `fix-loop.test.ts`（PB-5）的 4 条用例为证，不是真窗口读数。
- 多行粘贴只发第一行的缺陷**未修**，只立案记录。
- 7-d 的 UI 真窗口证据是文字通知（取自 e2e 日志），没有另存截图；截图产物在 `test-results/`（已被忽略，未入库）。
