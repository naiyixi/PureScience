# 工具维度记账没有时间序列：每日活动热图加 «Tool calls» 维度（2026-12-17）

## 一 缺口

N36 的复核行写着「无时间序列」：Settings → Token usage 的「每日活动」热图有 8 个指标
（总词元 / 输入 / 输出 / 缓存 / 新会话 / 新项目 / 新产物 / 运行），没有「当天调了多少次工具」
这一维；工具表（`tool-usage-analytics.ts`）只有所选期间的汇总行，要看趋势只能自己翻会话。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/token-usage-analytics.ts` | `TokenUsageHeatmapMetric` 增 `'toolCalls'`；`TokenUsageDailyPoint` 增 `toolCalls: number`（`createEmptyDailyPoint` 置 0）；从 `session.conversationGraph.activities` 里取 `kind === 'tool'` 且 `createdAt` 有限的时间戳，按 `localDateKey` 落到 30 天窗口的日桶（`timestamp <= now`）——口径与 `buildToolUsageAnalytics` 逐字一致（同一条 `activities` 数组、同一个 `kind !== 'tool'` 跳过、同一个有限时间戳过滤），所以 30 天窗口下热图各格合计 = 工具表 `totalCalls` |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | `HEATMAP_METRICS` 增 `{ value: 'toolCalls', label: 'settings.toolCalls' }`（下拉第 9 项） |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 9 语新增 `settings.toolCalls`：Tool calls / 工具调用 / 工具呼叫 / Werkzeugaufrufe / Llamadas a herramientas / Appels d’outils / ツール呼び出し / 도구 호출 / Вызовы инструментов（zh ≠ en） |
| `src/renderer/src/pages/settings/token-usage-analytics.test.ts` | 新增 2 例：① 工具活动按本地日落桶，非 tool 活动 / 超 30 天 / 未来时间 / 非有限时间戳都不计；② 30 天合计 = `buildToolUsageAnalytics({ periodStart: periodStart(now, '30-days'), now }).totalCalls`（跨两个会话、含一条 failed） |
| `src/renderer/src/pages/settings/TokenUsagePanel.render.test.tsx` | 新增 1 例：真打开「Daily activity metric」下拉 → 选 Tool calls → 30 格中有一格 `aria-label` 为 `… 2 tool calls`，触发器文案变 Tool calls（radix Select 走 pointerdown/pointerup/click） |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/renderer/src/pages/settings/token-usage-analytics.test.ts` | **7 passed**（5 + 2） |
| `npx vitest run src/renderer/src/pages/settings/TokenUsagePanel.render.test.tsx` | **4 passed**（3 + 1） |
| 同批 `translation-quality` / `languages` / `TokenUsagePanel.tools` / `TokenUsagePanelContainer` / `tool-usage-analytics` | **5 files / 58 passed** |
| 变异 ① `point.toolCalls += 1` 改 `+= 0` / ② 删面板 `HEATMAP_METRICS` 的 `toolCalls` 项 | ① **2 failed / 5 passed**；② **1 failed / 3 passed**；恢复后 11 passed |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0 / exit 0**（日志均 0 行） |
| `npx eslint --no-cache` 四个改动源码文件 | **0 problems**（9 语 i18n 文件里的 6 条 prettier 警告是 HEAD 上已有的，本轮新增行 0 警告） |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` + `node scripts/ci/known-limitations.mjs --version 3.2.1` | **28 passed**；`3 未变 · 8 收窄 · 0 已修 — v3.2.1 reviewed and stated in CHANGELOG` |
| `bash scripts/pre-push-checks.sh`（含新增证据档在索引里后的敏感词扫描） | **EXIT=0**（86 个文件通过，7 problems 均为既有 prettier 警告） |
| `npx electron-vite build` | **BUILD_EXIT=0**（built in 31.97s） |

## 四 边界

1. **没有重跑真窗口 e2e**：本轮只改渲染层分析函数 / 面板下拉 / 9 语，没有改路由、主进程或通道；新指标由
   jsdom 渲染测试（真打开下拉、点选、读 30 格 `aria-label`）与纯函数单测覆盖，**真窗口里点一次下拉的读数未取**。
2. **只有「日粒度总调用数」，没有按工具的时间序列**：每工具 × 每日的矩阵（或折线）未做；N36 的 limitation 相应
   从「无时间序列」收窄为「无按工具的时间序列」。
3. **只覆盖 `conversationGraph.activities` 里 `kind === 'tool'` 的活动**：与每工具表同一边界——老会话与不落活动的
   后端不进表，也不进热图。
4. **没有新增「每工具 token 归属」**：provider 只按回合报总量，这一条仍在 gap 里。
5. **本地 `git push` 仍被 cron 审批拦截**：改动在隔离树提交，未推送。
