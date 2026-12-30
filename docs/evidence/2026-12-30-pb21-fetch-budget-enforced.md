# PB-21：`fetch` 的每问 12 次上限从提示变成运行时强制（2026-12-30）

起点 `490e65502`（PB-20 之后）。

## 一、现象

`assemble.ts` 的系统提示从 PB-10 起就写着「同一问题 `fetch` 不超过 12 次」，但只有文字。`pb18-full-2026-12-30` 的 T6 三次复测（`pb18-t6-r1/r2/r3`）分别是 **39 / 27 / 18** 次 `fetch` 调用——都超，说明提示不是约束。PB-18 证据档 §四 已把这条记为未做项。

## 二、改动

1. **`ToolSpec.maxCallsPerRun?: number`**（`tool-registry.ts`）：工具自己声明「一次 run 最多被 dispatch 多少次」，默认不限；`ToolRegistry.maxCallsPerRun(name)` 读它。与 PB-4 的 `reobtainable`、`concurrencySafe` 同一个模式：能力边界由工具声明，不由循环按名字硬编码。
2. **`fetch` 声明 `maxCallsPerRun: 12`**（`tools.ts`）——与提示里的数字同源。
3. **循环侧（`turn-loop.ts`）**：每批调用在 dispatch 之前先算 `budgetRefusals`（整批一起算，同批两次不会一起挤进最后一个名额）；超额的调用**不 dispatch**，回一条 `ok: false` 的结果（`failure.name = 'BudgetSpent'`，`retryable: false`），正文是 `BUDGET_SPENT_NOTICE` +「`fetch`: 12 call(s) allowed per question」。计数按「已 dispatch 的次数」算（失败的也算），每次 `run()` 开头清空——预算按「一次提问」算，不是按进程。
4. **提示同步**（`assemble.ts`）：改成「…不超过 12 次（第 12 次之后的 `fetch` 调用运行时会直接拒绝执行，再调也是拒绝，别重试）」，让模型知道拒绝是终局。

## 三、验证

**单测**（`turn-loop-concurrency.test.ts` 新增 3 条，文件 16 → **19 passed**）：
- 声明 `maxCallsPerRun: 2` 的工具被调 4 次 → 只 dispatch **2 次**；第 3、4 条结果 `ok=false`、含 `BUDGET_SPENT_NOTICE` / `web_get: 2 call(s) allowed per question` / `failure.name === 'BudgetSpent'`；
- **同一批**并列 4 次（限 3）→ dispatch **3 次**，第 4 条被拒（证明批内不会一起挤进同一名额）；
- 未声明预算的工具连跑 4 次不受影响；**预算按 run 清空**（第二次 `run()` 的第一条 `web_get` 仍然 `ok`，且各自只有 1 条拒绝）。

**撤掉修复**（`budgetRefusals` 里直接 `return undefined`）→ 3 条全红，恢复即 19 passed。

**真模型 A/B 探针**（`pb21-probe.cjs`：真 DeepSeek `deepseek-chat` + 构建包 + `maxCallsPerRun: 3` 的假 `web_get`，提示要求调五次）：

| 包 | dispatch | 结果 | 模型回答 |
|---|---|---|---|
| before（HEAD `490e65502` 构建，119,202 B） | **5** | 5 条 `ok=true` 各 32 字符 | 「五次调用均已完成」 |
| after（当前工作树，121,599 B / `277590eb…`） | **3** | 3 条 `ok=true` + **2 条 `ok=false`、`refused=true`**（各 251 字符） | 「成功取回 3 页，被拒绝 2 次」并列出哪两条被拒 |

**真实 T6 两跑**（`pb21-t6-r1/r2`，真模型、真网页抓取、经代理）：
- **10 分 / 10 分**，35 s / 44 s，163,751 / 131,774 input tokens，16 次工具调用、9~10 步；
- 两次都是 **13 次 `fetch` 调用、恰好第 13 次被运行时拒绝**（`refused` 结果 250 字符），实际外抓 **12 次**——改前同题三跑是 39 / 27 / 18 次。分数没掉。

**门禁**：`npx eslint src/main/agent-runtime` → 0 errors（1 条 `checkpoints.test.ts` 的 prettier 警告，本轮未动该文件，属既有）；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`npx vitest run src/main/agent-runtime src/main/acp` → **135 files / 1,910 passed / 3 skipped**；运行时包 **121,599 B · 14 modules · sha256 `277590eb015c6ce2a69ee44134469125d332f1a3bd7ba14be2d84ae91581c361`**。

## 四、边界 / 没做的

1. 只给 `fetch` 声明了预算；连接器类工具（PubMed/OpenAlex 等）**没有**上限——它们的重复调用由 PB-20 的指针处理，限流风险仍靠各自的 429/退避逻辑。
2. 预算按 `run()`（一次提问）计数，不含跨回合/跨会话累计。
3. 被拒的调用仍作为一条 `tool` 消息写进 transcript 并计数在 `toolCalls` 里（`ok: false`），模型能看见拒绝原因——这是有意的（不给会变成「空结果」让人猜）。
4. 被拒的调用是 `ok:false` 且文本非空，因此会计入 `applyRepeatFailureNotice` 的「同签名连续失败」窗口——若模型在被拒后原样重调同一条，是否在第 3 次叠加 `REPEAT_FAILURE_NOTICE` **没有单测覆盖、未验证**，记在此。
5. **仍未做**：把判分从字面正则换成结构化判据（待拍板）。
