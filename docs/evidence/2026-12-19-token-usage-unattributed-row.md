# N36 余项：`(unattributed)` 汇总行的真窗口读数（2026-12-19）

对应 `docs/evidence/2026-12-18-model-csv-unattributed-summary.md` §四① 具名立案的那一格：
「真窗口里造『后端报了用量但没报模型名』的回合只存在于 ACP 适配器 …… 需要假 `claude-agent-acp` /
`codex-acp` 启动链夹具，立案在 N10」。N10 的 Claude Code 一格（2026-12-19，计划档 §四百四十五）把假
`claude-agent-acp` 启动链接缝落地之后，这一格可以取真窗口读数了。取读数时顺带揪出一个真缺陷，同轮修掉。

## 一 缺口两处

1. **没有真窗口读数**：`(unattributed)` 汇总行只有单测 3 例 + 渲染 1 例。真窗口里唯一不报模型名的
   是 ACP 适配器（`claudeCodeTurnAdapter` → `toAcpTurnTokenUsage(response.usage)` 只取
   input/cache/output 三个数，不带 provider/model）；Claude Code 一格落地前真窗口造不出这种回合。
2. **导出按钮的门把唯一的行藏掉了（真缺陷）**：模型表 Export CSV 的按钮判据是
   `modelBreakdown.models.length > 0`。一个期间的回合**全部**未归属时（Claude Code 这类后端只有
   这种回合）表里没有模型行 ⇒ 按钮不渲染 ⇒ 文件里那条汇总行哪也去不了，界面下面写的
   「N turn(s) recorded tokens without a model name (X)」成了只能看不能导；渲染用例还把旧判定钉成了
   注释（「No rows means no export entry」）。

## 二 改动

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | 导出按钮判据改为 `models.length > 0 \|\| modelBreakdown.unattributed.turns > 0`（注释写明文件行与界面行同一口径） |
| `…/TokenUsagePanel.render.test.tsx` | 旧用例改判（只有未归属回合 ⇒ 空表提示 + 脚注 + 导出按钮在）+ 2 新例：导出只写表头 + `(unattributed),,1,10,0,5,15` 一行（`Saved 1 rows to …`）；整段无用量 ⇒ 仍无导出按钮 |
| `e2e/certification/token-usage-unattributed-row.spec.ts`（新） | 真窗口：切到 Claude Code（同 N10 夹具，`PURESCIENCE_E2E_FAKE_CLAUDE=1`）→ 一个假 `claude-agent-acp` 回合（`PURESCIENCE_E2E_PROMPT_USAGE="1200,340"`）→ 读回应用自己的会话文档 → Settings → Token usage → 导出模型表 + 每日活动表并从磁盘读回 |
| `docs/capability-ledger.{json,md}` | N36 evidence 增本档、repro 增 `window` 一条；gap 写明汇总行已有真窗口读数与按钮判据修正；§1/§3 同步（状态不变，合计 27/9/0） |
| `docs/known-limitations.{json,md}`、`CHANGELOG.md` | N36 备注去掉「汇总行本身没有真窗口读数」，换成本轮读数与按钮修正（合计仍 `1 未变 · 8 收窄 · 0 已修`） |

夹具替身不调真 Claude Code 或任何模型；Windows 跳过（假 `claude` 桩是 shell 脚本，与 N10 同一具名缺口）。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`，基 `origin/main = b57e580dd`）

| 环 | 读数 |
| --- | --- |
| 新 spec `npx playwright test e2e/certification/token-usage-unattributed-row.spec.ts --workers=1 --reporter=line` | **1 passed (39.0s)** |
| 应用自己的会话文档（`api.sessions.loadAll()`） | `persisted turnUsage=[{"inputTokens":1200,"cacheTokens":0,"outputTokens":340}]`（无 `model` 键） |
| 界面（`data-slot="token-usage-model-empty"` / `token-usage-model-unattributed`） | 模型表为空；脚注逐字 `1 turn(s) recorded tokens without a model name (1,540); those backends do not report one.` |
| 模型表导出（只 stub 原生保存对话框） | `Saved 1 rows to model-usage-today-2026-12-19.csv`；磁盘读回 `[["(unattributed)","","1","1200","0","340","1540"]]`，BOM=true，7 列表头 |
| 每日活动导出 | 今天行 `["2026-12-19","1200","0","340","1540","1","1","0","1","0"]` ⇒ 模型文件唯一行 total 1540 = 当日 `total_tokens` |
| 首跑红（定因，非产品缺陷） | `getByRole('button', { name: 'Settings', exact: true })` 在项目首页找不到 —— 首页那颗齿轮的可访问名是 `Model settings`（`home.modelSettings`），工作区头才是 `Settings`；helper 改两态匹配后 1 passed |
| 回归：`token-usage-exports.spec.ts --workers=1` | **1 passed (38.0s)**，模型表仍是 `[["probe-model","builtin","1","36","0","9","45"]]`（无未归属回合 ⇒ 一行不加、文件逐字节不变） |
| 回归：`agent-backend-switching-claude-code.spec.ts --workers=1` | **1 passed (1.3m)**，矩阵 `opencode / claude-code / opencode` 不变 |
| `npx vitest run src/renderer/src/pages/settings/` | **78 files / 812 passed / 1 skipped** |
| `npx eslint --no-cache` 三个改动文件 | 0 problem |
| 双 `tsc --noEmit --composite false`（8 GB 堆） | exit 0 / exit 0 |
| `npx electron-vite build` | EXIT=0（35.44s） |
| `node scripts/ci/known-limitations.mjs --version 3.2.1` | EXIT=0 |
| `npx vitest run scripts/ci/capability-ledger.test.ts scripts/ci/known-limitations.test.ts` | 2 files / 28 passed |
| `node scripts/ci/capability-ledger-repros.mjs --id N36` | EXIT=0 |
| `bash scripts/pre-push-checks.sh` | EXIT=0 |

## 四 边界

1. **假 ACP 夹具 ≠ 真 Claude Code**：本格证明的是「ACP 适配器报用量但不带模型名 → 会话文档 `turnUsage`
   无 `model` → 模型表空 + 脚注 + 导出 `(unattributed)` 行 → 与每日活动对账」这条链在真窗口连通
   （夹具只把 `usage` 帧按 `PURESCIENCE_E2E_PROMPT_USAGE` 报给应用；适配器、落盘、统计、CSV 全是应用自己的代码），
   没调真 `claude` 或任何模型。
2. **只报了 input/output 的用量**：夹具发不出 `cachedReadTokens/cachedWriteTokens` ⇒ `cache_tokens=0`；
   缓存列非零的汇总行仍只有单测覆盖。
3. **N36 仍是 ⚠️ 部分**：缺口（只覆盖已进会话图的回合；token 列是步级归属值）没变。
4. Windows 跳过（假 `claude` 桩是 shell 脚本，与 N10 Claude Code 一格同一具名缺口）。
