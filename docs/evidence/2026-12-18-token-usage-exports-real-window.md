# Token 用量三张表的导出与趋势柱：真窗口读数（2026-12-18）

日期：2026-12-18 · 对应台账 N36 · 代码在 `src/renderer/src/pages/settings/TokenUsagePanel.tsx`、`token-usage-csv.ts`、`tool-usage-csv.ts`、`csv-export.ts`；新 spec `e2e/certification/token-usage-exports.spec.ts`

## 一 缺口

12-17 的三笔 N36 界面改动（趋势柱随所选期间联动、工具表导出写全部命中工具、三张表共用一层 CSV 导出）
只有 **jsdom 渲染测试** 读数；真窗口里读过的只有「工具名不塌成 `purebio`、表格每工具一行」
（`builtin-agent-tool-usage.spec.ts`）。也就是说，「按期间变窄的柱与列」「点导出真的写出文件」
在真窗口里一次都没有被按过 —— 三张表的导出按钮、CSV 字节与状态文案全部只在内存容器里验过。

## 二 交付

新 spec `e2e/certification/token-usage-exports.spec.ts`（进 `e2e/certification/` ⇒ P0 认证车道会跑它）。
真窗口、真打包态应用；**只 stub 原生保存对话框**（fixture 既有的 `app.stubSaveDialog` 唯一 seam），
其余全走应用自己的代码：按钮点击 → 导出计算 → CSV 渲染 → IPC `file:save-blob` → 写盘；测试从磁盘读回文件字节。

夹具：内置运行时 + 回环 `/chat/completions` 假 provider，固定两工具序列 `write` → `read`，
每个带工具的请求回一帧 usage（`prompt_tokens: 12, completion_tokens: 3`；标题/摘要请求不带工具也不报 usage）。
期望的总量因此从探针自己数到的步数乘出来，不抄日志里的数字。

| 段 | 断言 |
| --- | --- |
| 1 默认期间 `Last 30 days` | 列头 `30-day trend`；`write` 行 30 根柱、合计 1、今天那根为 1；`aria-label` = `1 calls in this 30-day range · peak 1 on Dec 18` |
| 2 工具表导出 | 状态文案 `Saved 2 rows to tool-usage-30-days-2026-12-18.csv`；文件首字节是 UTF-8 BOM；表头 10 固定列 + 30 个 `calls_YYYY-MM-DD` 共 40 列，最后一列 `calls_2026-12-18`；2 行 `write` / `read`，`calls`=1，30 天合计=1，今天的列=1 |
| 3 切到 `Today` | 列头 `1-day trend`；`write` 行柱 `[1]`；`aria-label` = `1 calls in this 1-day range · peak 1 on Dec 18`；再次导出表头 11 列，唯一逐日列 `calls_2026-12-18`，状态 `Saved 2 rows to tool-usage-today-2026-12-18.csv` |
| 4 切到 `This week`（周五 ⇒ 5 天） | 列头 `5-day trend`；`write` 行 5 根柱 `[0,0,0,0,1]`（周一→周五） |
| 5 模型表导出（`Today`） | 状态 `Saved 1 rows to model-usage-today-2026-12-18.csv`；表头 7 列；唯一行 `probe-model,builtin,1,36,0,9,45` — 探针数到 3 步，输入 12×3=36、输出 3×3=9、总计 45（原始计数，不是本地化串） |
| 6 每日活动导出 | 状态 `Saved 30 rows to daily-activity-2026-12-18.csv`；31 行（表头 + 30 天）；今天行 `2026-12-18,36,0,9,45,1,1,1,1,2` — 今天 `tool_calls`=2（`write` 与 `read`），token 数与模型表一致 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

```
$ npx playwright test e2e/certification/token-usage-exports.spec.ts --workers=1 --reporter=line
 1 passed (14.7s)

[token-usage-export] model steps answered=3
[token-usage-export] 30-days write bars=30 sum=1
[token-usage-export] 30-days aria-label="1 calls in this 30-day range · peak 1 on Dec 18"
[token-usage-export] tool status="Saved 2 rows to tool-usage-30-days-2026-12-18.csv"
[token-usage-export] tool csv: bom=true columns=40 rows=2
[token-usage-export] today write bars=[1]
[token-usage-export] today csv columns=11 header=["calls_2026-12-18"]
[token-usage-export] week (5 days) write bars=[0,0,0,0,1]
[token-usage-export] model status="Saved 1 rows to model-usage-today-2026-12-18.csv"
[token-usage-export] model csv=[["probe-model","builtin","1","36","0","9","45"]]
[token-usage-export] daily status="Saved 30 rows to daily-activity-2026-12-18.csv"
[token-usage-export] daily csv lines=31 today=["2026-12-18","36","0","9","45","1","1","1","1","2"]
```

变异（各改一处 → 重建渲染包 → 同一 spec）：

| 变异 | 读数 | 恢复后 |
| --- | --- | --- |
| `trendWindowDays` 的 `today` 改回 30（柱不随期间变窄） | **1 failed**：`Expected: "1-day trend" / Received: "30-day trend"` | 1 passed |
| `csv-export.ts` 去掉 UTF-8 BOM 前缀 | **1 failed**：`expect(toolMonth.bom).toBe(true)` 收 `false` | 1 passed |

门禁（隔离树实取）：`npx vitest run scripts/ci/e2e-portable-writes.test.ts scripts/ci/e2e-launch-budget.test.ts test/spec-environment-scope.test.ts` ⇒ **3 files / 13 passed**；
`npx eslint --no-cache e2e/certification/token-usage-exports.spec.ts` ⇒ **0 errors**（4 条 prettier 已 `--fix`）；
双 tsc（`--composite false`，8 GB 堆）⇒ **exit 0 / exit 0**（日志 0 行）；`npx electron-vite build` ⇒ **BUILD_EXIT=0**。

## 四 边界

1. **这条 spec 进 P0 认证车道**（`test:e2e:p0` = `playwright test e2e/certification`），macOS-arm64 与
   Windows-x64 都会跑它；本轮只在本机 macOS 取了读数，CI 双车道读数按推送后的新 SHA 读。
2. **原生保存对话框是 stub**：文件名是 stub 目标路径（应用自己提的 `defaultPath` 由状态文案里的
   `tool-usage-30-days-2026-12-18.csv` 读出），「用户在对话框里改了文件名」这条路未覆盖。
3. **「命中 > 20 个工具 ⇒ 表下提示 + 导出全部」只在 jsdom 里读过**：真窗口里造 22 个工具需要 20+ 次
   往返，不在本条内；`matchedTools` 与提示文案的真窗口读数仍缺（具名）。
4. **只覆盖内置运行时一个 provider / 一个回合**；未归属模型名的回合（界面表下方单独一行）不进 CSV，未变。
5. **N36 的两条 gap 不变**：每工具 token 归属未做（provider 只按回合报总量）；只覆盖活动已进入会话图的回合。
6. 主检出 `/Users/totota/purescience` 一字节未碰（会话在制）。
