# 工具表能看了但不能带走：工具区加「导出 CSV」（2026-12-17）

## 一 缺口

N36 的每工具表（Settings → Token usage）上一轮加了 30 天逐日调用柱，但数据只能看不能带走：
想把「哪个工具在哪些天被调了多少次」放进表格软件做透视，只能一格格抄。热图与工具表都没有导出入口。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/tool-usage-csv.ts`（新） | 纯函数 `renderToolUsageCsv(rows, dayKeys)`：表头 10 个稳定英文列（`tool` / `surface` / `server` / `calls` / `failed` / `unfinished` / `median_duration_ms` / `p95_duration_ms` / `sessions` / `last_used_at`）加 30 列 `calls_<本地日>`（与热图/柱共用同一条日轴，旧日期在前）；含逗号、引号或换行的单元格按 RFC 4180 加引号并把 `"` 写成 `""`；工具名以 `= + - @ Tab CR` 开头时加前导 `'`，避免表格软件把它当公式执行；缺失的耗时留空而不是写 0。`exportToolUsageCsv` 把文本用 `TextEncoder` 编码并加 UTF-8 BOM，走既有的 `window.api.saveBlobFile` 通道（`file:save-blob`，不新开通道），文件名 `tool-usage-<period>-<本地日>.csv`，mime `text/csv`；没有桥时返回具名 `reason: 'no-bridge'`，对话框取消时 `saved: false` 并带回 `refused`（不当成已导出） |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | 工具区标题行右侧加「导出 CSV」按钮（仅在 `toolUsage.totalCalls > 0` 时出现）；点击后按结果写一条 `role="status"` 提示：已导出 → «Saved N rows to <file>»、取消 → «Export cancelled — no file was written.»、无桥 → «This window cannot open a save dialog.»；切换 period 时清掉旧提示（提示里带旧周期的文件名，留着会是一句不成立的话） |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 9 语新增 4 个键：`settings.toolUsageExportCsv` / `toolUsageExportSaved`（`{rows}` / `{file}`）/ `toolUsageExportCancelled` / `toolUsageExportUnavailable`；zh ≠ en，zh-Hant 为繁体 |
| `src/renderer/src/pages/settings/tool-usage-csv.test.ts`（新） | 7 例：表头与 30 列日轴对齐（昨天 1 / 今天 2）、缺失耗时留空、逗号/引号转义与公式前缀、文件名随 period 与本地日、无桥返回 `no-bridge` 且不写、BOM + `text/csv` + 返回值、取消不算已导出 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | 新增 2 例：jsdom 真渲染面板并点击按钮 → 断言 `saveBlobFile` 收到的 `suggestedName` / `mimeType` / 字节（10 列 + 日轴）与 `role="status"` 文案为 `Saved 2 rows to …`；取消时 `saveBlobFile` 返回 `{ saved: false }` → 状态文案是取消且不含 `Saved` |
| `docs/known-limitations.{json,md}` / `docs/capability-ledger.{json,md}` / `CHANGELOG.md` | N36 note / 台账追加本单元与仍缺项（limitation 不变，仍是两条 gap）；evidence 增本档；台账 §1 部分行追加 12-17 一条（counts 仍 25/11/0） |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/renderer/src/pages/settings/tool-usage-csv.test.ts src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | **13 passed**（7 + 6） |
| 同批 `translation-quality` / `languages` / `token-usage-analytics` / `tool-usage-analytics` / `TokenUsagePanel.render` / `TokenUsagePanelContainer.render` | **6 files / 67 passed** |
| 变异 ① 去掉 BOM（模板里 `\uFEFF` 前缀删掉）/ ② 面板 `if (result.saved)` 改恒真 | ① **1 failed / 6 passed**；② **1 failed / 5 passed**；恢复后 **13 passed** |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0 / exit 0**（日志均 0 行） |
| `npx eslint --no-cache` 改动源码 + 9 语 i18n | **0 errors / 6 warnings**（6 条均为 HEAD 上既有的 prettier 警告；新增行已折行到 0 警告） |
| `npx electron-vite build` | **BUILD_EXIT=0**（built in 27.81s） |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` + `node scripts/ci/known-limitations.mjs --version 3.2.1` | **28 passed**；`3 未变 · 8 收窄 · 0 已修 — v3.2.1 reviewed` |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 边界

1. **没有重跑真窗口 e2e**：只改渲染层导出函数 / 按钮 / 9 语，没有改路由、主进程或通道；读数是 jsdom 渲染测试
   （真点击按钮、读桥收到的字节与状态文案）加纯函数单测，**真窗口里点一次「导出 → 保存对话框」的读数未取**。
2. **只导出工具表**：模型表与每日活动表没有导出；导出的是当前表**行集**（`limit=20` 截掉的行不在文件里）；
   30 个 `calls_<日期>` 列固定 30 天，不随上方 period 选择变化（与热图/柱同口径）。
3. **行集与列名来自同一份 `toolUsage.rows` / `analytics.last30Days`**：被 period 过滤时 `calls` / `failed` 等列是
   该 period 的值，日轴列仍是近 30 天（注释写明）；每工具 token 归属仍未做（N36 的两条 gap 不变）。
4. **公式前缀只挡 `= + - @ Tab CR` 开头**：这是表格软件主要的一类注入；没有穷举各家表格软件的其它 quirks。
5. **本地 `git push` 仍被 cron 审批拦截**：改动在隔离树提交，未推送。
