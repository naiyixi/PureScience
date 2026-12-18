# N36 余项：模型表 CSV 追加 `(unattributed)` 汇总行（2026-12-18）

对应能力台账 N36 的最后一格具名缺口：已知限制 N36 的 note 尾巴逐字写着
「模型表 CSV 不含未归属回合的汇总（界面单独一行，不进文件）」。
界面表下那行 `settings.usageWithoutModel` 只说明「N 个回合没有模型名，合计 X tokens」，
而模型表 CSV 只写「有模型名」的行 ⇒ **导出文件的 token 合计与期间合计对不上**。

## 一 缺口与判定

1. **口径冲突**：不能把未归属回合塞成一行「模型叫 unknown」——界面刻意不这么做
   （`selectTokenUsageByModel` 的注释：编造一个 `unknown` 行会被读成用户真能选的模型，
   借会话当前模型又会把早先模型的用量记到今天选中那个头上）。文件里也不能开这个口子。
2. **判定**：文件追加**最后一行汇总行**，模型列写哨兵 `(unattributed)` —— 一个模型 id 不可能是的字符串，
   与「表内模型行」在形状上可分（模型列有值、provider 列留空）；只带整份拆分
   （turns / input / cache / output / total），让表格 `SUM(total_tokens)` 回到期间合计。
   **无未归属回合时一行不加**（也不写全零行，那会被读成「花了 0 的模型」）。
3. **判定属低风险路径**：只加一条 HTML 表下的脚注已经在说的信息；不改界面行的位置、不改表内行数、不改已有导出列。

## 二 改动

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/token-usage-analytics.ts` | 新增 `TokenUsageUnattributedTurns{turns,inputTokens,cacheTokens,outputTokens,totalTokens}`；`TokenUsageModelBreakdown` 的两枚标量（`unattributedTurns` / `unattributedTokens`）换成整份拆分 `unattributed`；`selectTokenUsageByModel` 逐字段累加 |
| `src/renderer/src/pages/settings/token-usage-csv.ts` | 新 `UNATTRIBUTED_MODEL_LABEL = '(unattributed)'` 与 `unattributedRows()`（仅 `turns > 0` 出一行）；`renderModelUsageCsv(models, unattributed?)` 与 `exportModelUsageCsv({…, unattributed})` 追加该行；`rows` 计数含它 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | `handleExportModelUsage` 传 `unattributed: modelBreakdown.unattributed`；表下脚注改读 `unattributed.turns` / `unattributed.totalTokens` |
| `…/token-usage-analytics.test.ts` | 断言改整份拆分（含 input/cache/output 逐字段） |
| `…/token-usage-csv.test.ts` | 新增 3 例：汇总行 + 合计对账（行数 3、末行 `(unattributed),,2,1200,0,340,1540`、token 列求和 = 1660+1540）；零回合不追加（逐字节等于不传参的输出）；导出行数计入（`rows: 2`） |
| `…/TokenUsagePanel.render.test.tsx` | 模型表导出断言：3 行、末行 `(unattributed),,1,11,0,2,13`、`Saved 3 rows to …` |

沿用界面既有的 `settings.usageWithoutModel` 语键，**无新语键**（哨兵与 CSV 列头同为固定英文，不随语言变）。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`，已 rebase 到 `origin/main = 355280df4`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/renderer/src/pages/settings/` | **77 files / 803 passed / 1 skipped**（23.36s） |
| 台账 N36 两条 manual repro | `tool-usage-analytics.test.ts` ⇒ **Tests 12 passed**；`TokenUsagePanel.tools.render.test.tsx` ⇒ **Tests 9 passed**（逐字命中台账 `expect`） |
| `npx eslint --no-cache` 六个改动文件 | 0 problem |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json --composite false`（8 GB 堆） | exit 0 / exit 0 |
| `npx electron-vite build` | EXIT=0（32.45s） |
| 真窗口 `npx playwright test e2e/certification/token-usage-exports.spec.ts --workers=1 --reporter=line` | **1 passed (23.5s)**：模型表仍是 `Saved 1 rows` / `model csv=[["probe-model","builtin","1","36","0","9","45"]]`（该期间无未归属回合 ⇒ 文件逐字节不变，无回归）；工具表 42 列 / 2 行、每日活动 31 行同跑 |
| `node scripts/ci/known-limitations.mjs --version 3.2.1` | EXIT=0 |
| `bash scripts/pre-push-checks.sh` | EXIT=0 |

## 四 边界

1. **`(unattributed)` 汇总行没有真窗口读数**：真窗口里造「后端报了用量但没报模型名」的回合只存在于 ACP 适配器
   （`claude-code` 走 `claudeCodeTurnAdapter`，启动链是 `nodeRequire.resolve('@agentclientprotocol/claude-agent-acp/dist/index.js')`
   的打包模块入口，不是 PATH 二进制；`opencode` 伪造件走自己的 storage 快照，报不出用量）⇒ 需要假
   `claude-agent-acp` / `codex-acp` 启动链夹具。**具名立案**在 N10（claude-code/codex 互切，需各自 ACP 适配器夹具，非一轮量）；
   本档不写 0、不编读数。
2. **哨兵不是模型名，但也不是机器可判的类型**：它靠 `(unattributed)` 这个不可能成为模型 id 的字符串与模型行区分；
   模型表导出没有加「行来源」列（加了会改既有 7 列固定列契约）。
3. **真窗口读数覆盖的是「不回归」**：`token-usage-exports.spec.ts` 断言无未归属回合时导出的模型表文件逐字节不变；
   汇总行本身的形状由 3 条单测 + 1 条渲染断言钉住。
4. **界面脚注文字未改**（仍是 `settings.usageWithoutModel` 的占位替换）；本单元只把同一份数字带进文件。
