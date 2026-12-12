# 工具维度记账（N36）

日期：2026-12-12 · 落点：`b939fb336` 之后

## 为什么不是「接一下线」

3.2.0 的用量记名只到 **框架 + 模型** 这一层：`src/main/storage/usage.ts` 是**磁盘占用**（artifacts / uploads /
runtime / notebooks / workspaces 五个目录的字节数），根本没有 per-tool 字段；token 用量则是从
`PersistedChatMessage.turnUsage` 按**回合**汇总（`token-usage-analytics.ts`）。两家都没有「哪个工具被调了多少次」。

所以这是一个**新功能**，需要自己找数据源。两种做法：

| 做法                                                                     | 代价                                          | 风险                                   |
| ------------------------------------------------------------------------ | --------------------------------------------- | -------------------------------------- |
| 新增一张工具记账表 + 在 `permission-context` 的四个 canonical 化点旁写库 | schema 迁移 + 四写入点 + 一次失败就静默丢一条 | 第二套账本，与界面看到的调用可能不一致 |
| **从已持久化的工具活动派生**                                             | 无 schema、无新写入点                         | 只覆盖「活动已进会话图」的回合         |

选第二条。理由：`PersistedToolActivity` 自会话图落地起就带着 `providerToolName` / `status` /
`createdAt` / `updatedAt`，**界面显示的就是这些行**；再从别处写一份账本，等于给「对不上」埋一个必然。少一处写入点，
就少一处静默丢失（本仓已经吃过一次 `appendEvent` 静默剪字段的教训）。

## 落点

| 文件                                                       | 作用                                                                                                                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/renderer/src/pages/settings/tool-usage-analytics.ts`  | 纯函数汇总：按工具名分组、失败/未完成分开、中位数与 p95 时长、去重会话数、MCP 前缀识别（`<server>__<tool>`）、周期过滤                                            |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx`      | 「使用情况」面板新增「工具调用」一节：表格列出 工具 / 调用 / 失败 / 中位耗时 / 会话数 / 最近使用；MCP 工具带 `MCP` 徽章；空表分「从未记录」与「本期没有」两种文案 |
| `src/renderer/src/i18n/*.ts`                               | 9 语 11 键                                                                                                                                                        |
| `src/renderer/src/pages/settings/token-usage-analytics.ts` | `periodStart` 改为导出，工具表与 token 表用同一个周期边界                                                                                                         |

口径细节：

- **名称取 `providerToolName`**，没有才回落到 `toolKind`、再回落到 `title`。用显示标题分组会把同一个工具拆成几行。
- **未完成（`pending` / `in_progress`）不计入中位数**。把它们当 0 会把慢工具算快，是本类表最容易犯的错。
- **时长上限 6 小时**：超过的多半是时钟漂移，不是真实耗时。
- **`sessions` 是去重后的会话数**：一个会话狂调一百次与一百个会话各调一次不是一回事。
- **空表要能解释自己**：`knownTools`（周期过滤前见过的工具数）区分「从未记录」与「本期没有」，不给一个光秃秃的 0。

## 读数

```
npx vitest run src/renderer/src/pages/settings/tool-usage-analytics.test.ts
→ Test Files  1 passed (1) / Tests  6 passed (6)

npx vitest run src/renderer/src/pages/settings/TokenUsagePanel.tools.render.test.tsx
→ Test Files  1 passed (1) / Tests  3 passed (3)
```

分析层 6 条断言：计数与失败分离 / 中位数排除未完成 / MCP 前缀分面 / 周期边界不吞边缘 / 按调用数排序且会话去重 /
名称优先级。渲染层 3 条走的是**真容器**（`TokenUsagePanelContainer` → `window.api.sessions.loadAll` → 面板），
断言 `[data-slot="tool-usage-row"]` 的数量、首行的调用数/失败数/中位耗时、MCP 徽章、以及空态文案。

`NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.web.json --composite false` → 0 错。
i18n 全量（`src/renderer/src/i18n`）与容器既有用例一并 70 passed。

## 记一笔：台账复跑器不能嵌 vitest（本轮真踩）

第一次把两条复跑命令都写成 `kind: "offline"`，结果 `scripts/ci/capability-ledger.test.ts` 的「offline half」用例
在跑整批时 **Error: Test timed out in 60000ms**；单独跑同一个用例却是 **✓ 52904ms**。原因就是技能里记过的那条：
**在 vitest 里再起 vitest，日志会被 runner 截断、超时算成红**——48 秒的底座 + 忙池一点抖动就过 60 秒。
改成 `kind: "manual"`（命令照写、谁来跑写清楚），离线半边回到原本时长。这不是把测试挪走，而是把「嵌套测试宿主」
从闸门里拿出去。

顺带修了台账两条解析正则：`^\| (N\d+) \|` / `^\| ✅ 已验收 \| \*\*(\d+)\*\* \|` 只认单空格，而这张表是**手工对齐**的
（`| N1  | ✅   |`），于是**本来就解析不到任何行**——上一轮"11 passed"是因为当时表还没被重排。改成 `\s*` 逐格匹配，
断言不变（仍要求 id 与符号一一对应）。

## 缺格（这条因此是 ⚠️ 部分，不是 ✅）

1. **每工具的 token 归属没有**。provider 只按回合计总量，回里可能串多个工具，无法如实分摊；硬摊就是把估算写进账本。
2. **只覆盖活动进了会话图的回合**。没有 `conversationGraph` 的历史会话（以及某些适配器不落活动的后端）不会进表——
   表里出现 0 不代表它没调工具。`knownTools` 只能说明「见过的工具」，说不了「漏了多少」。
3. **没有按工具的时间序列**，只有周期内的合计与中位数；要看趋势得再加一层。
4. **未在打包态窗口里取过截图读数**：渲染证据来自 jsdom 容器，不是真窗口像素。
