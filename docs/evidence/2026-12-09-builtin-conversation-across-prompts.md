# 跨 prompt 的会话历史：一条真窗口读数抓到的两个「合在一起」（2026-12-09）

对应能力台账 **N5**（Agent 运行时骨架：会话循环 / 取消）。这一格此前只剩一个缺口：「跨 prompt 不带会话
历史」。本单元把它补上，并在取读数的过程中**抓到第二个缺陷**——第二个回合的纯文本被拼进第一条助手消息里。
两个缺陷都是先有读数、后有修法，两处修法各自有一条变异读数证明「这支 spec 抓得住它」。

## 一 缺陷甲：`history` 从来没有调用方（代码读出来的形状）

内置运行时**每回合组装一个 agent**（`runtime-composition.ts` 的 `builtinTurn` 工厂：一个回合一次
`createPureBioAgent`），而 `AgentRuntime.run(input, { history })` 一直有这个参数、**从来没有人传过**：

- `AgentRuntime.run` 把 `history` 拼在本次输入之前（`turn-loop.ts` 的 `options.history ?? []`）；
- `builtinTurn` 只把 `promptText` 递下去，没有任何会话状态；
- 结果：第二个 prompt 的请求体从第二个问题开始。模型回「你刚才说了什么」只能靠猜。

## 二 缺陷乙：内置回合的事件没有 `promptMessageId`，第二段文本并进第一条消息

修完甲之后第一次跑真窗口 spec，**红了**，且红得具体：窗口里只有一条 user 气泡，助手正文是

```
Noted — the codeword is ORCHID-42.Earlier you told me the codeword is ORCHID-42.
```

定因（读源码取，不是猜的）：渲染层按 `promptMessageId ?? runId ?? sessionId` 给流式文本分组
（`lib/acp/stream-segments.ts:34`）。ACP 回合由会话交互租约把 `promptMessageId` 兜住；**内置回合不取
租约、事件也不带这个字段** ⇒ turn key 退化成 `sessionId` ⇒ 第二个纯文本回合的 delta 追加到第一条消息上。
十一回合工具 spec 从没暴露它，是因为那个 spec 每回合都有工具行，文本段被工具调用切开了。

## 三 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/acp/builtin-conversations.ts`（新） | `createBuiltinConversations(sessions=32, messages=200)`：按 **sessionId** 存取会话，**workspace root 进键**（工具结果里的路径是相对 root 的，换 root 重放等于描述模型没碰过的文件）；尾部按**消息数**裁剪，且裁剪后不落在「回答一个已经看不见的调用的消息」上（孤儿 `tool` 消息比更短的历史更糟）；会话上限按最近使用淘汰 |
| `src/main/agent-runtime/turn-loop.ts` | `RunOptions.onMessages`：run 结束（**含取消 / 失败 / 消费方提前停止**）把「本次看到与产生的全部消息」交回调用方，`finally` 里交 |
| `src/main/agent-runtime/assemble.ts` | `PureBioAgentOptions` 透传 `onMessages`；把 `system` 消息滤掉再交回（系统提示是本轮的默认身份，不是会话，否则每回合攒一份） |
| `src/main/acp/runtime-composition.ts` | 组合根建一份 `builtinConversations`，`builtinTurn` 里 `forSession(sessionId, cwd)`：`run` 时把 `history()` 传进去，`onMessages` 回写 |
| `src/main/acp/runtime.ts` | 新增 `publishBuiltin`：内置回合照 ACP 的规矩把每个事件 scope 到 `request.provenanceContext.promptMessageId`（事件自己已经带上时不覆盖） |
| `src/main/acp/builtin-conversations.test.ts`（新） | 同会话同 root ⇒ 同一份；root 变 ⇒ 新会话；上限 2 时淘汰最久未用；200 条裁剪从**第一条 user** 开始，孤儿 tool 消息被丢 |
| `src/main/agent-runtime/turn-loop.test.ts` | 两例：`history` 真的成为下一次请求的前缀；`onMessages` 交回的消息含工具结果 |
| `src/main/acp/runtime.test.ts` | 一例：内置回合的 message / tool / stop 事件都带同一个 `promptMessageId` |
| `e2e/certification/builtin-agent-conversation.spec.ts`（新） | 真窗口两回合；桩提供方**只按收到的请求体回答**——第一轮问答在体里才回暗号，否则回「我没有记录」。于是屏幕上那句话本身就是读数 |

## 四 读数（本机现取，macOS 26，2026-12-09 15:4x CST）

真窗口 spec（`npx playwright test e2e/certification/builtin-agent-conversation.spec.ts --reporter=line`，
先 `npm run build:e2e`）：

```
[conversation] turn 1 roles: system:你是 PureBio-agent，PureScience 内置的代码研究 age | user:Remember this codeword for later: ORCHID
[conversation] turn 2 roles: system:你是 PureBio-agent，PureScience 内置的代码研究 age | user:Remember this codeword for later: ORCHID | assistant:Noted — the codeword is ORCHID-42. | user:What was the codeword I gave you?
[conversation] second answer on screen: Earlier you told me the codeword is ORCHID-42.
  1 passed (16.7s)
```

第二行的角色序列就是「历史真的进了请求体」：`system` 仍然只有**一条**（系统提示没被攒进历史）。

**变异读数**（各自只改一处、重建、重跑同一支 spec）：

| 变异 | 读数（逐字） |
| --- | --- |
| 把 `history: builtinConversation.history()` 那一行删掉（= 修前的行为） | `Expected substring: "Earlier you told me the codeword is ORCHID-42."` / `Received string: "I have no record of any codeword in this conversation."` / `1 failed` |
| 把 `publish: publishBuiltin` 改回 `(event) => this.pushEvent(event)`（= 缺陷乙的形状） | `Locator: locator('[data-slot="assistant-message-body"]').nth(1)` / `Error: element(s) not found` / `1 failed` |

第二张表第二行是缺陷乙的复现：第二段文本没有自己的消息体，因为它被并进了第一条。还原后重建再跑：
`1 passed (16.7s)`。

其余门禁（本机现取）：

| 环 | 读数 |
| --- | --- |
| 十一回合工具 spec（回归） | `1 passed (35.2s)`；`undo result to the model: "undid 1 change(s):\nprepare.py — removed (it did not exist before turn 1)"` |
| 定向 vitest（`src/main/agent-runtime` + `src/main/acp`） | **120 files / 1752 passed / 3 skipped** |
| 全量 vitest | **1607 files passed / 34 skipped；19986 passed / 237 skipped；380.22s** |
| 渲染层 + 应用命令组合（契约 pin 所在） | **435 files / 4654 passed / 1 skipped** |
| 双 typecheck（`NODE_OPTIONS=--max-old-space-size=8192`） | node **0**、web **0** |
| `eslint --no-cache` 九个改动文件 | **0 problem** |
| `build:e2e` | ✓ built in 26.26s |

## 五 边界（具名）

1. **历史只在内存里**：应用重启就没有了（会话本身还在，但下一条 prompt 从空历史开始）。这不是「重启后仍记得」
   的读数，也没有做落盘；要做落盘得先决定它归哪一份存储（会话文档 vs 运行时），本单元不动。
2. **上限是 32 个会话 / 200 条消息**：淘汰与裁剪丢的是上下文，不是用户数据；超出后模型看不到更早的内容。
3. **workspace root 变了就换新会话**：这是有意的（见 §三 第二列的注释），代价是同一会话换了目录之后没有历史。
4. **没有 `provenanceContext.promptMessageId` 的调用方仍会合并**：`publishBuiltin` 只在请求带着这个字段时
   scope；续跑 / app-continuation 那类调用今天没有它（本轮未改它们的形状），它们的纯文本多回合仍可能并成一条。
5. **桩提供方**：spec 证明的是应用自己的组装 / 请求体 / 渲染链路 + 真实窗口，模型是桩；本单元不声称任何真实
   厂商模型在多回合对话上的行为。
6. **N5 的另一半（停止）** 不在本单元：它的真机读数在 `docs/evidence/2026-12-05-builtin-agent-stop.md`；
   N5 之所以能翻 ✅，是因为两半各有各的读数，不是因为这一条读数替另一条代言。

## 六 复跑命令

```bash
npx vitest run src/main/agent-runtime src/main/acp
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-conversation.spec.ts --reporter=line
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=line
```
