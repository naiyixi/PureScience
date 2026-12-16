# 工具维度记账没有按工具的时间序列：工具表每工具一行加 30 天逐日调用柱（2026-12-17）

## 一 缺口

N36 的复核行上一轮收窄到「无按工具的时间序列」：「每日活动」热图多了 Tool calls 维度（30 天逐日**总**调用数），
但每工具表（`tool-usage-analytics.ts`）每个工具仍只有一个期间合计——看不出 `read` 是昨天在用还是三周前在用，
也看不出某个工具是不是某天突然翻了几倍。工具表的 `lastUsedAt` 只给最近一次，不给分布。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pages/settings/token-usage-analytics.ts` | 导出 `localDateKey` 与 `recentLocalDayStarts(now, days = 30)`（热图原有的 30 天本地日轴提成共享函数）；`buildTokenUsageAnalytics` 改用 `recentLocalDayStarts(now).map(createEmptyDailyPoint)`，行为不变（原有 5 例全绿） |
| `src/renderer/src/pages/settings/tool-usage-analytics.ts` | `ToolUsageRow` 增 `dailyCalls: readonly number[]`（30 项，旧→新；无活动工具为共享冻结零数组）。累加发生在 **period 过滤之前**：凡 `kind === 'tool'`、`createdAt` 有限、`createdAt <= now` 且日期落在 `recentLocalDayStarts(now, 30)` 的本地日内就 `+= 1`——与热图的日轴、边界同源，且「今天」视图下柱仍展示一个月形状 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | 工具表新增最后一列「30 天趋势」：每行 30 根 3px 柱（按该行 30 天峰值归一化到 2–16px，零值 2px `bg-muted/40`、非零 `bg-primary/75`），`role="img"` 的 `aria-label` 与悬停 `TooltipContent` 同为摘要串（近 30 天合计 + 峰值日），每根柱带 `data-count`；表最小宽 520 → 640 |
| `src/renderer/src/i18n/{en,zh,zh-Hant,de,es,fr,ja,ko,ru}.ts` | 9 语新增 `settings.toolUsageColumnTrend`（30-day trend / 30 天趋势 / 30 天趨勢 / 30-Tage-Verlauf / Tendencia de 30 días / Tendance sur 30 jours / 30 日間の推移 / 30일 추이 / Динамика за 30 дней）与 `settings.toolUsageTrendSummary`（`{total}` / `{peak}` / `{date}` 占位），zh ≠ en |
| `src/renderer/src/pages/settings/tool-usage-analytics.test.ts` | 新增 1 例：固定 `now = 2026-12-17 12:00`、`periodStart = 当日 0 点`；calls 落在今天 ×2 / 昨天 / -29 天 / -30 天 / 明天 ⇒ `dailyCalls` 长度 30、`[29]=2`、`[28]=1`、`[0]=1`、合计 4（窗口外与未来不计），而行 `calls` 仍按 period 过滤为 2 |
| `src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | 新增 1 例：jsdom 真渲染面板，行内 `[data-slot="tool-usage-trend"]` 的 `aria-label` 含 `3 calls in the last 30 days` 与 `peak 2`，30 根柱，`[29]`/`[28]` 的 `data-count` 为 `2` / `1` |
| `docs/known-limitations.{json,md}` / `docs/capability-ledger.{json,md}` / `CHANGELOG.md` | N36 复核行：limitation 去掉「无按工具的时间序列」，note / gap 写入本单元与仍缺项；evidence 增本档；台账 §1 部分行追加 12-17 一条（counts 仍 25/11/0） |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/renderer/src/pages/settings/tool-usage-analytics.test.ts src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx` | **11 passed**（7 + 4） |
| 同批 `token-usage-analytics` / `TokenUsagePanel.render` / `TokenUsagePanelContainer.render` / `translation-quality` / `languages` | **7 files / 71 passed** |
| 变异 ① `series[daySlot] += 1` 改 `+= 0` / ② 面板 `aria-label={trendSummary}` 改空串 | ① **2 failed / 9 passed**；② **1 failed / 10 passed**；恢复后 **11 passed** |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0 / exit 0**（日志均 0 行） |
| `npx eslint --no-cache` 改动源码 + 9 语 i18n | **0 errors / 6 warnings**（6 条均为 HEAD 上既有的 prettier 警告，本轮新增行 0 警告） |
| `npx electron-vite build` | **BUILD_EXIT=0**（built in 26.00s） |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` + `node scripts/ci/known-limitations.mjs --version 3.2.1` | **28 passed**；`3 未变 · 8 收窄 · 0 已修 — v3.2.1 reviewed` |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 边界

1. **没有重跑真窗口 e2e**：只改渲染层分析函数 / 工具表列 / 9 语，没有改路由、主进程或通道；新列由 jsdom 渲染测试
   （真 `<table>` 行、30 根柱、`aria-label` 与 `data-count`）与纯函数单测覆盖，**真窗口里看一眼工具表的读数未取**。
2. **柱是 30 个本地日、按工具、固定窗口**：不随上方 period 选择变化（与热图同口径，已在注释与列头写明）；跨月
   对比、按项目/模型拆分、导出 CSV 均未做。
3. **只覆盖 `conversationGraph.activities` 里 `kind === 'tool'` 的活动**（与表内总计同一边界）：老会话与不落活动
   的后端不进柱；被 `limit=20` 截掉的行自然也没有柱（与表同行集）。
4. **每工具 token 归属仍未做**：provider 只按回合报总量，这一条还在 N36 的 gap 里。
5. **本地 `git push` 仍被 cron 审批拦截**：改动在隔离树提交，未推送。
