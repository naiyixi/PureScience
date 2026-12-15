# 2026-12-15 · 内置压缩在界面上说了出来：对话顶部一行 + 会话文档里的记录，重启仍在

## 〇 缺口

`2026-12-15-builtin-long-session-compaction-usage.md` §四.2 立案：内置回合真的压缩了（请求体 8 处省略标记），
但界面上 **`compaction rows on page=0`**。定因四条，本轮逐条处理：

1. `src/main/acp/builtin-turn-runner.ts` 的 `compacted` 分支发布的 `kind: 'compaction'` 没有 `status` ⇒
   `workspace-events.ts` 的 compaction 分支（四个 status 分支）全不命中，被 `return true` 吞掉；
2. 内置压缩同步发生在回合内，不能发 `in_progress`（那会 `projectCompactionStarted` 清掉 `activeRun`，把正在跑的
   回合判成 idle）；所以可见提示不能靠「compacting 横幅」那套；
3. `ACP_CONTEXT_COMPACTION_ACTIVITY_TOOL_NAME = 'ContextCompaction'` 全仓无生产者；即使造一条活动行走
   `formatActivityTitle` 也会渲染成 `Used tool: ContextCompaction`，形状不对；
4. 内置回合不发 `terminalContextWindow` ⇒ `contextWindowSamples` 为空 ⇒ Context Window 对话框的趋势点为空，
   剪刀标记对内置会话无从显示。

## 一 交付

| 文件 | 改动 |
| --- | --- |
| `src/shared/session-compaction.ts`（新） | `SessionCompactionRecord { count, lastAt }` + `sanitizeSessionCompaction`（正数/有限才留）+ `recordSessionCompaction`（累加） |
| `src/shared/session-persistence.ts` | `PersistedChatSession.compaction?`，`sanitize` 时读回并丢弃编造值（与 `retention` 同处） |
| `src/main/acp/builtin-turn-runner.ts` | `compacted` 事件补 `status: 'completed'`、`compactionReason: 'automatic'`，**不发 `in_progress`** |
| `src/renderer/src/lib/acp/workspace-events.ts` | `status === 'completed'` 且带 `compactionReason`（`overflow-recovery` 已提前返回）时 `store.recordSessionCompaction(sessionId, event.timestamp)`；cancelled 不记；无 reason 的陈旧回显不记 |
| `src/renderer/src/stores/session-store-run-terminal-helpers.ts` + `session-store-run-projection-owner.ts` | `projectCompactionRecorded` + store action `recordSessionCompaction`（写 `compaction` 字段，触发已有 saver 落盘） |
| `src/renderer/src/pages/workspace/ContextCompactedNotice.tsx`（新） | 对话顶部一行中性提示（与 `TrimmedHistoryNotice` 同形同色，`data-testid="context-compacted-notice"`，`role="status"`）；`ConversationPanel.tsx` 在 `TrimmedHistoryNotice` 后挂载 |
| 9 语 i18n（en / zh / zh-Hant / ja / ko / de / es / fr / ru） | `ws.contextCompacted`（`{count}`）与 `ws.contextCompactedAt`（`{time}`） |
| 用例 | `src/shared/session-compaction.test.ts`（新）、`BuiltinTurnRunner` 断言 status/reason、`workspace-events.test.ts` 增两条（完成累加 1→2 / cancelled 不记）、`ContextCompactedNotice.render.test.tsx`（新）；`session-store.test.ts` 公共动作表加 `recordSessionCompaction` |
| `e2e/certification/builtin-agent-long-session.spec.ts` | 把只 console.log 的 `compaction rows on page=0` 换成**断言**：提示可见、含 `Context compacted`/`Last compacted at`；持久文档 `compaction.count ≥ 1` 且与界面文案同数；**重启后**经 `openRecentSession` 重开会话，提示文案逐字相同 |

## 二 读数（本机现取，macOS 真窗口，桩提供方，一轮跑完）

```
[long-session] steps=61 firstElidedStep=46 lastBodyChars=47764 elidedMarkers=8
[long-session] compactionNotice="Context compacted 8× — earlier messages were replaced by a summary. · Last compacted at 12/15/2026, 5:54:34 PM."
[long-session] lastTurnPopover="Usage | 2 turns | Input | 274 | Cache | 0 | Output | 38 | Total | 312 | Agent: PureBio-agent (built-in) | Model: probe-model"
[long-session] persisted={"count":31,"inputTokens":8357,"outputTokens":1159,"models":["probe-model"],"title":"Say hello before we start.","compactionCount":8,"compactionLastAt":1797328474611}
[long-session] settingsRow="probe-model	31	8,357	0	1,159	9,516"
[long-session] reopenedNotice="Context compacted 8× — earlier messages were replaced by a summary. · Last compacted at 12/15/2026, 5:54:34 PM."
  ✓  1 e2e/certification/builtin-agent-long-session.spec.ts:187:5 (24.5s)
```

判据：压缩 8 次（= 末次请求体里 8 处 `[elided read output` 标记），界面文案 `8×` 与持久文档 `compactionCount: 8`
一致，`lastAt` = 1797328474611 落在读数窗口内；重启后重开会话（标题 `Say hello before we start.`）读到同一行文案、
同一时刻 ⇒ 这一行只能来自会话文档而不是渲染进程内存。上一轮的用量三处对账与 61 步读数不变。

## 三 门禁

- 定向 vitest：`session-compaction` + `builtin-turn-runner` + `workspace-events` + `ContextCompactedNotice` +
  `translation-quality` = **5 files / 142 passed**；`session-store` + `session-persistence` + `main/session-persistence`
  = **16 files / 438 passed**；`pages/workspace` + `lib/acp` + `lib/session-persistence` + `i18n`
  = **200 files / 2336 passed**。
- `typecheck:node` / `typecheck:web` **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`；node 裸跑 V8 OOM）。
- `build:e2e` 绿（30.16s）；e2e 用例 1 passed 24.5s。
- `eslint --no-cache` 改动文件 **0 error**（两处 prettier warning 已 `prettier --write`）。
- 契约：未改 IPC / preload / 动作表以外接口；`session-store.test.ts` 公共动作清单已同步。

## 四 边界与具名未办

1. **提供方是桩**：证明的是应用自己把压缩发了、记了、画了；不声称任何厂商真实上下文窗口。
2. **只覆盖非线性/自动压缩**：`overflow-recovery` 分支仍按原逻辑提前返回、不写该记录；native ACP 压缩若带
   `compactionReason` 且 `completed` 也会写这条记录（同一行提示，语义为真），本轮未给 native 侧单独补读数。
3. **趋势对话框的剪刀标记仍未覆盖内置会话**（内置不发 `terminalContextWindow`，没有样本点可挂）——这一格仍空。
4. **`contextLimitMessages = 80` 的触发与字符判据不一致**：仍未改（上一轮已具名立案）。
5. 只跑 macOS 真窗口；Windows 看 CI P0。
6. **仍未推送**：`approvals.cron_mode: deny` 拦远端写，本地已 22 笔；issue #32 等推送 + 两车道绿后关单。
