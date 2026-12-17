# 模型表与每日活动表也能带走：Usage 三张表共用一套 CSV 出口（2026-12-17）

## 一 缺口

上一轮给工具表加了「导出 CSV」，模型表（按 period 过滤的每模型回合 / 输入 / 缓存 / 输出 / 总 token）与
「每日活动」（30 天逐日的 9 个指标）仍只能看不能带走；而且转义、BOM、`saveBlobFile` 驱动只坐在
`tool-usage-csv.ts` 一处，每加一张表就要再抄一遍。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/csv-export.ts`（新） | 把上一轮工具表的 CSV 规则提成共享层：`csvCell`（逗号 / 引号 / 换行按 RFC 4180 加引号，`= + - @ Tab CR` 开头加前导 `'`，`undefined` 留空、非有限数留空）、`renderCsv(header, rows)`、`writeCsvFile({ fileName, header, rows, saveBlobFile })`（UTF-8 BOM + `text/csv` + 既有 `window.api.saveBlobFile` 通道，无桥返回 `reason: 'no-bridge'`，取消 `saved: false`） |
| `src/renderer/src/pages/settings/tool-usage-csv.ts` | 改用共享层；对外导出（`renderToolUsageCsv` / `exportToolUsageCsv` / `toolUsageCsvFileName` / 类型）与行为不变 |
| `src/renderer/src/pages/settings/token-usage-csv.ts`（新） | `renderModelUsageCsv`：7 个固定英文列 `model` / `provider` / `turns` / `input_tokens` / `cache_tokens` / `output_tokens` / `total_tokens`（provider 缺失留空，不编名字），数字是原始计数而不是界面上本地化的千分位串；`renderDailyActivityCsv`：10 列 `date` + 9 个指标列（input/cache/output/total tokens、new_conversations/new_projects/new_artifacts、runs、tool_calls），30 行旧日期在前。`exportModelUsageCsv` 文件名 `model-usage-<period>-<本地日>.csv`（行集被 period 过滤，名字带 period），`exportDailyActivityCsv` 文件名 `daily-activity-<本地日>.csv`（固定 30 天轴，与 period 无关） |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | 每日活动区头部（指标下拉旁）加「导出 CSV」按钮；模型表区头部右侧加按钮（仅在 `models.length > 0` 时出现，无行无可导出）；两处各写 `role="status"` 的具名结果（已导出 N 行到某文件 / 取消未写文件 / 窗口打不开保存对话框），与工具表共用 `exportNoticeText`；切换 period 同时清掉工具表与模型表旧提示（两者的行集随 period 变），每日活动提示不清（行集不随 period 变） |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 4 个键由 `settings.toolUsageExport*` 改名 `settings.usageExport*`（文案不变，三张表共用）；不新增键，9 语键集合仍一致 |
| `src/renderer/src/pages/settings/token-usage-csv.test.ts`（新） | 9 例：模型表头与两行原始计数、provider 缺失留空、逗号/引号转义与公式前缀、每日 10 列 30 行、两个文件名、BOM + `text/csv` + 行数、每日导出字节、无桥 `no-bridge`、取消不称已导出 |
| `src/renderer/src/pages/settings/TokenUsagePanel.render.test.tsx` | 新增 3 例：真渲染点模型表导出 → 读桥收到的 `suggestedName` / `mimeType` / 字节与 `role="status"` 文案（2 行）；取消时不出现 `Saved`；每日活动导出 31 行（表头 + 30 天，今天 `tool_calls` = 2）、以及无桥窗口的具名文案。另在无模型行的旧用例补一条「没有导出按钮」 |
| `docs/known-limitations.{json,md}` / `docs/capability-ledger.{json,md}` / `CHANGELOG.md` | N36 note 追加本单元与仍缺项（limitation 不变，仍是两条 gap）；evidence 增本档；台账 §1 部分行追加 12-17 一条（counts 仍 25/11/0） |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run token-usage-csv.test.ts tool-usage-csv.test.ts TokenUsagePanel.render.test.tsx TokenUsagePanel.tools.render.test.tsx` | **4 files / 30 passed** |
| 同批再加 `translation-quality` / `languages` / `token-usage-analytics` / `tool-usage-analytics` / `TokenUsagePanelContainer.render` | **9 files / 93 passed** |
| 变异 ① 共享层去掉 BOM / ② 面板把 `no-bridge` 并进取消分支 | ① **2 files / 3 failed / 13 passed**；② **1 failed / 7 passed**；恢复后 **24 passed** |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0 / exit 0**（日志均 0 行） |
| `npx eslint --no-cache` 改动源码 + 新增文件 + 9 语 i18n | **0 errors / 9 warnings**（9 条均为 HEAD 上既有的 i18n prettier 警告；新增/改动行 0 警告，`--fix` 后复跑仍是这 9 条） |
| `npx electron-vite build` | **BUILD_EXIT=0**（built in 33.63s） |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` + `node scripts/ci/known-limitations.mjs --version 3.2.1` | 见本轮汇报（下节写实取值） |
| `bash scripts/pre-push-checks.sh` | 见本轮汇报（EXIT=0） |

## 四 边界

1. **没有重跑真窗口 e2e**：只改渲染层导出函数 / 两个按钮 / 9 语键名，没有改路由、主进程或通道；读数是 jsdom 渲染测试
   （真点击按钮、读桥收到的字节与状态文案）加纯函数单测，**真窗口里点一次「导出 → 保存对话框」的读数未取**。
2. **模型表 CSV 只含表格行**：`unattributedTurns` / `unattributedTokens`（没报模型名的回合）不是表格行，界面在表下方单独一行，
   文件里没有它 —— 不是漏写 0，是这一项不在文件里。
3. **每日活动导出固定 30 天、全指标列**：不随上方 period 与热图指标下拉变化（与热图同口径）；`date` 是本地日期 `YYYY-MM-DD`。
4. **仍只覆盖已进会话图的记录**：与工具表一致，N36 的两条 gap 不变（每工具 token 归属未做；老会话与不落活动的后端不进表）。
5. **本地 `git push` 仍被 cron 审批拦截**：改动在隔离树提交，未推送。
