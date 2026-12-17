# 工具表导出写出全部命中工具，不再被 20 行上限截断（2026-12-17）

## 一 缺口

工具区「导出 CSV」上一轮落的是 `toolUsage.rows`，而屏幕上的工具表是 `buildToolUsageAnalytics` 的默认
`limit = 20` 切出来的（按调用数、最近使用、名字排序后的前 20 行）。于是一个期间里命中 25 个工具时，
导出的文件只有 20 行且**看不出少了 5 个**：20 行的截断与「这个期间只有 20 个工具」在界面上同形。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/tool-usage-analytics.ts` | `ToolUsageAnalytics` 新增 `matchedTools`：通过 period 与 `minCalls` 过滤后的行数，在 `limit` 切割（`rows.slice(0, limit)`）之前取，注释写明没有它 20 行截断与只有 20 个工具无法区分 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | `handleExportToolUsage` 以 `limit: Number.POSITIVE_INFINITY` 对同一 period 重算一次，导出 `complete.rows`（全部命中工具）；表格下方在 `totalCalls > 0 && matchedTools > rows.length` 时渲染 `[data-slot="tool-usage-truncated"]`：「只显示前 {shown} 个工具（共 {total} 个）—— 导出 CSV 写出全部 {total} 个」（`replaceAll` 填两个占位） |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 9 语新增 `settings.toolUsageTruncated`（en/zh 值不同；zh 为「只显示前 {shown} 个工具（共 {total} 个）—— 导出 CSV 写出全部 {total} 个。」） |
| `src/renderer/src/pages/settings/tool-usage-analytics.test.ts` | 新 1 例：25 个工具 → 表 20 行 / `matchedTools` 25；`limit: Number.POSITIVE_INFINITY` → 25 行 / `matchedTools` 25 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | 新 1 例：22 个工具 → 表 20 行 + 提示文案「Showing the top 20 of 22 tools — Export CSV writes all 22.」+ 点导出读桥收到的 CSV 23 行（表头 + 22 行，含 `tool_21` 与 `tool_00`）+ 状态「Saved 22 rows to …」 |
| `docs/capability-ledger.{json,md}` / `docs/known-limitations.{json,md}` / `CHANGELOG.md` | N36 台账与复核块同步：N36 repro 期望计数 6→8 / 3→7，`matchedTools` 与提示键写入 note，evidence 增本档；「仍缺」删掉「工具表 CSV 只导出当前表行集（`limit=20`）」 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/renderer/src/pages/settings/tool-usage-analytics.test.ts src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | **2 files / 15 passed** |
| `npx vitest run src/renderer/src/pages/settings src/renderer/src/i18n` | **83 files / 854 passed / 1 skipped** |
| 变异 ① 导出改回 `toolUsage.rows` / ② `matchedTools` 改成 `rows.slice(0, limit).length` | ① **1 failed**；② **2 failed**；恢复后 **15 passed** |
| `npx tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json`（`--composite false`，8 GB 堆） | **exit 0 / exit 0**（日志 0 行） |
| `npx eslint --no-cache` 13 个改动文件 | **0 errors / 9 warnings**（9 条为 HEAD 既有 i18n prettier 警告） |
| `npx electron-vite build` | **BUILD_EXIT=0**（33.63 s） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` + `node scripts/ci/known-limitations.mjs --version 3.2.1` | 见台账同步后复跑读数（本轮汇报） |

## 四 边界

1. **没有重跑真窗口 e2e**：只改渲染层与 9 语；读数是 jsdom 渲染测试（真点按钮、读桥收到的字节与状态文案）加纯函数单测，真窗口里点一次「导出 → 保存对话框」的读数未取。
2. **`limit` 仍留在公开签名里**：默认 20 给表格用，导出显式传 `Infinity`；界面「前 N / 共 M」只在 `matchedTools > rows.length` 且期间内有调用时出现。
3. **N36 的两条 gap 不变**：每工具 token 归属未做；只覆盖活动已进入会话图的回合（老会话与不落活动的后端不进表）。
4. 隔离树 `/tmp/ps-exec-1214` 领先 `origin/main`，推送仍待用户（cron 审批拦 push）。
