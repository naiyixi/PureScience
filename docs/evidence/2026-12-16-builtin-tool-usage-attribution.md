# 内置运行时的工具事件把 `providerToolName` 写成家族标签：工具表全部塌成一行 `purebio`（2026-12-16）

## 一 缺陷（`origin/main` 上就有，不是本轮引入）

`src/main/acp/builtin-turn-runner.ts` 的 `tool-started` / `tool-finished` 两个事件把
`providerToolName` 写成常量 `'purebio'`（运行时自己的家族标签），而不是工具自己的名字：

```ts
// 改前
sessionId, toolCallId: event.call.id, title: event.call.name, providerToolName: 'purebio', ...
sessionId, toolCallId: event.result.callId, title: name, providerToolName: 'purebio', ...
```

`title` 是工具名，`providerToolName` 却是家族标签。两处消费方先看 `providerToolName`：

| 消费方 | 位置 | 后果 |
| --- | --- | --- |
| 设置 → Token 用量 → 工具调用表 | `src/renderer/src/pages/settings/tool-usage-analytics.ts:63`（`toolActivityName` 先取 `providerToolName`） | 内置工具的每一次调用都归到同一行 `purebio`，`write`/`read`/`list` 分不开 |
| 审计一页纸的 `byTool` | `src/main/audit/record-sheet.ts` 的 `describeTool`（`providerToolName ?? toolKind`） | 同样只剩一个桶；且把 `title` 也写进 `describeTool` 时同一名字会印两遍（`read · read`） |

N36 台账的「渲染证据来自 jsdom 容器而非打包态窗口」那条缺口一直没人去补，原因也在这里：
在真窗口里把表格读出来，只会看到一行 `purebio`。

## 二 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/acp/builtin-turn-runner.ts` | `tool-started` 的 `providerToolName` = `event.call.name`；`tool-finished` 的 = 收尾那次的工具名 `name`；注释写明旧值（家族标签）与后果 |
| `src/main/audit/record-sheet.ts` | `describeTool`：`title === provider` 时不再拼 `provider · title`（内置工具修好之后 `provider` 与 `title` 同为工具名） |
| `src/main/acp/builtin-turn-runner.test.ts` | 既有用例断言 `providerToolName` 为工具名；新增「两个工具各自带自己的名字」回归用例 |
| `src/main/audit/record-sheet.test.ts` | 新增内置形状用例：`byTool` 按工具分两行；拒绝详情里不重复工具名 |
| `e2e/certification/builtin-agent-tool-usage.spec.ts`（新） | 真窗口验收：内置回合里 `write` → `read`，读持久会话图 + Settings → Token usage 表格，断言每个工具一行、无 `purebio` |

判据不只是「名字换了」：`toolActivityName` 与 `byTool` 两处都从同一个字段读，所以这两个读数
（持久会话图里的 `providerToolName` 与界面上的表格行）必须同时变对。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1212`）

### 真窗口（打包态 Electron，`e2e/certification/builtin-agent-tool-usage.spec.ts`）

`npx playwright test e2e/certification/builtin-agent-tool-usage.spec.ts --reporter=line` ⇒ **1 passed (18.0s)**。

持久会话图（`sessions.loadAll()` → `conversationGraph.activities`，`kind === 'tool'`）逐字：

```
[builtin-tool-usage] persisted activities=[{"id":"call-write-1","kind":"tool","title":"write","status":"completed",
  "providerToolName":"write", ...}, {"id":"call-read-1","kind":"tool","title":"read","status":"completed",
  "providerToolName":"read", ...}]
```

Settings → Token usage 的表格行逐字：

```
[builtin-tool-usage] panel rows=["read 1 — 1ms 1 Dec 16, 05:30 AM","write 1 — 3ms 1 Dec 16, 05:30 AM"]
```

⇒ 每个工具各一行，调用数各 1，没有 `purebio` 行。

### 单测与门禁

| 环 | 读数 |
| --- | --- |
| `vitest run builtin-turn-runner.test.ts record-sheet.test.ts TokenUsagePanel.tools.render.test.tsx` | **3 files / 25 passed** |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | 成功（built in 32.66s，改前一轮取的） |
| `typecheck:node` / `typecheck:web` | **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| `eslint --no-cache` 五个改动/新增文件 | **0 error / 0 warning** |

## 四 边界

1. **`providerToolName` 的语义从此是「提供方自己的工具名」**：内置运行时没有第三方提供方，
   这里就用工具自己的名字（与外部后端把 `bash`/`write` 这类名字填进该字段的做法同形）。
   旧会话里已写成 `purebio` 的活动**不回填**：本轮只改写出侧，历史会话图里的老值保持原样。
2. **只验证了 `write`/`read` 两个工具各一行**：其余内置工具（`edit`/`shell`/`search`/`list` 等）
   走同一个 `event.call.name` 字段，理论上是同一件事，但没有逐个在真窗口取行读数。
3. **Token 用量表的其余缺口仍在**（N36 gap 的另外三条）：每工具 token 归属、只覆盖进入会话图的回合、
   无时间序列。
4. **本地 `git push` 仍被 cron 审批拦截**：本轮改动在隔离树提交，未推送。
