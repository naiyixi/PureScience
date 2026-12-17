# 工具表趋势柱随所选期间联动（2026-12-17）

## 一 缺口

工具表每工具一行的逐日调用柱自落地起固定走 30 天日轴（`recentLocalDayStarts(now, 30)`，period 过滤前累加），
而同行左侧的调用数（`calls`）是按所选期间过滤的：期间选「今天」时，调用数写 3，旁边 30 根柱的合计却是 60，
一块表里两个数互相矛盾；列头还固定写「30 天趋势」，导出 CSV 也一律给 30 列 `calls_<本地日>`。
读者无从判断哪个数才是「今天」的。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/token-usage-analytics.ts` | 新增 `trendWindowDays(now, period)`：`today` → 1；`week` → 本周周一…今天（周一 1、周日 7）；`30-days` / `all` → 30（`all` 仍受面板保留的 30 天轴约束） |
| `src/renderer/src/pages/settings/tool-usage-analytics.ts` | `ToolUsageOptions` 新增 `trendDays`（默认 30，夹在 1..30）；`buildToolUsageAnalytics` 按它生成日槽（`recentLocalDayStarts(now, trendDays)`）、`dailyCalls` 按该窗口累加、空行用等长零数组，返回值带 `trendDays`；删除固定 30 长的 `EMPTY_DAILY_CALLS` |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | `trendDays = trendWindowDays(now, period)`、`trendDayStarts = analytics.last30Days.slice(-trendDays)`；工具表构建与导出重算都传 `trendDays`；柱 `key` / 峰值日取自 `trendDayStarts`；列头与摘要文案 `{days}` 占位；导出 CSV 的逐日列用 `trendDayStarts.map(dateKey)`（今天 1 列 / 周四的本周 4 列） |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 9 语 2 键改占位：`settings.toolUsageColumnTrend` 由 `30-day trend` 改 `{days}-day trend`、`settings.toolUsageTrendSummary` 由 `in the last 30 days` 改 `in this {days}-day range`（zh：`{days} 天趋势` / `近 {days} 天 {total} 次调用 · 峰值 {peak}（{date}）`） |
| `src/renderer/src/pages/settings/token-usage-analytics.test.ts` | 新 1 例：周四 `today` 1、`week` 4；周六 6、周日 7、周一 1；`30-days`/`all` 30 |
| `src/renderer/src/pages/settings/tool-usage-analytics.test.ts` | 新 2 例：① `trendDays: 1` → `dailyCalls [2]` 且和 = `calls`；`trendDays: 4` → `[1,0,1,2]` 和 = `calls=4`（周日的调用两边都不算）；② `trendDays: 0` 夹到 1、`90` 夹到 30 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | 新 1 例：默认 30 天 → 30 根柱 + 表头 `30-day trend`；点 This week → 4 根柱 `[1,0,1,2]` + `4-day trend` + `aria-label` 带 `4 calls in this 4-day range` + 行内计数 4 + 导出文件名 `tool-usage-week-…csv` 表头 14 列（10 固定 + 4 天 `calls_2026-12-14`…`calls_2026-12-17`，不含 `calls_2026-12-13`）；点 Today → 1 根柱 count 2 + `1-day trend` + `2 calls in this 1-day range` |
| `docs/capability-ledger.{json,md}` / `docs/known-limitations.{json,md}` / `CHANGELOG.md` | N36 台账与复核块同步：repro 期望计数 8→10 / 7→8，evidence 增本档，note 追加本次联动；§1 汇总行追加 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run tool-usage-analytics.test.ts` / `token-usage-analytics.test.ts` / `TokenUsagePanel.tools.render.test.tsx` | **10 passed / 8 passed / 8 passed** |
| `npx vitest run src/renderer/src/i18n` | **6 files / 62 passed**（9 语占位与 zh≠en 门） |
| 全量 `settings + i18n` | 本轮**未重跑**：上一轮跑到 `857 passed / 1 skipped`、唯一失败是同一新例 60 s 超时（高并行负载）；本机单独跑 8.38 s 全绿，属负载抖动，不是断言失败 |
| 双 tsc（`--composite false`，8 GB 堆） | **exit 0 / exit 0**（日志 0 行） |
| `npx eslint --no-cache` 改动 15 文件 | **0 errors / 9 warnings**（9 条为 HEAD 既有 `ws.contextCompacted` prettier 警告；新代码 3 条 prettier 已折行修掉） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 边界

1. **`all` 仍是 30 天**：面板保留的日轴长度只有 30 天（`analytics.last30Days`），`all` 与 `30-days` 同窗；更长的窗口不在本单元内。
2. **「本周」定义 = 周一…今天**（与 `periodStart(now,'week')` 的周一起点一致），不是滚动 7 天；周四看到的是 4 根基。
3. **导出 CSV 的逐日列跟着窗口变窄**（今天 1 列、周四本周 4 列），总列数不再恒为 40 —— 之前靠列数判期间的下游若存在需按 `calls_<date>` 表头判。
4. **没有重跑真窗口 e2e**：读数是 jsdom 渲染测试（真点期间按钮、读柱数与导出字节）加纯函数单测。
5. **N36 的两条 gap 不变**：每工具 token 归属未做；只覆盖活动已进入会话图的回合。
