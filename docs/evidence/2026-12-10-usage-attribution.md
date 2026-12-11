# 运行时记名：Segment 的框架字段放宽到运行时身份（2026-12-10，第 2 版）

## 现象与根因（读数的结论，不是猜测）

用户报：「用 PureBio（内置运行时）跑，Usage 显示 Claude Code。」

根因不在界面文案，在**数据契约**：`PersistedRuntimeSegment.frameworkId` 的类型是 `AgentFrameworkId`，
而这个联合的语义是「能拉起一个 ACP 进程」，**按设计不含 `builtin`**。于是内置那一轮在建 Segment 时
被折回 `toAgentFrameworkId('builtin') ?? 'claude-code'`，脚注读到的就是 `claude-code`。

真窗口读数（同一 spec，只换构建）：

```
改前： [adoption] segment framework ids: ["opencode","claude-code"]
改后： [adoption] segment framework ids: ["opencode","builtin"]
```

## 第一版错在哪（留档，避免重犯）

第一版走的是「给事件加 `agentName`、脚注优先显示它」，并且把会话级归属当成根因。两条都被读数否掉：

- 把 `labelRuntimeOwner` 的调用改成 `if (false && …)` 重新构建，会话目录**仍然是 `builtin`**
  → 会话标签本来就不是错的；
- 写进 Segment 的 `agentName` **从未落盘**（`loadAll` 里永远是 `[]`）→ 因为每次消息变更
  `projectSessionGraph` 都会重建 Segment，它没有 `agentName` 入口，写进去的那份被覆盖。

## 这一版的做法（按用户拍板：放宽契约，而不是补显示名）

1. `PersistedRuntimeSegment.frameworkId`、`ConversationGraphSeed.frameworkId`、
   `ensureConversationRuntimeSegment` 入参：`AgentFrameworkId` → `AgentRuntimeId`。
2. **校验同步放宽**：`session-persistence.ts` 读回 Segment 时改用 `isAgentRuntimeId`，否则写进去的
   `builtin` 段会在下次加载时被静默丢弃（「类型放宽了、校验没放」是最容易漏的半截）。
3. 投影不再折回：`projectSessionGraph` 直接把自己的 `frameworkId` 交给
   `createLinearConversationGraph` / `ensureConversationRuntimeSegment`，删掉两处
   `toAgentFrameworkId(...) ?? 'claude-code'`。
4. 产物溯源同口径：`ProvenanceMessage.agentAttribution.frameworkId` 改为 `AgentRuntimeId`
   （它读的就是 Segment，不该比来源更窄）。
5. 脚注显示：`builtin` 不是 ACP 框架、不在 `agentFrameworks` 列表里，改用运行时选择器同一份名字
   （`settings.agentBuiltinRuntimeName`）；只有 `isAgentFrameworkId` 才画框架图标。
6. `labelRuntimeOwner` 同时改 Segment 的 `frameworkId`，会话与脚注不可能各说一套。

## 读数

| 结论 | 命令 | 输出 |
| --- | --- | --- |
| Segment 落盘为 `builtin` | `npx playwright test e2e/certification/workspace-adoption.spec.ts` | `segment framework ids: ["opencode","builtin"]` / `✓ 1 passed` / `spec=0` |
| 同一断言改前会红 | 同上（旧构建） | `Expected value: "builtin" / Received array: ["opencode","claude-code"]` |
| 会话目录归属 | 同上 | `persisted framework ids: ["builtin"]` |
| 产物对账仍只记一次 | 同上 | `artifact rows for adopted-report.csv: 1` |
| 类型（主进程 + 渲染层） | `tsc -p tsconfig.node.json` / `-p tsconfig.web.json` | 0 错误 |
| 单测 | `vitest run src/main/acp src/main/artifacts …/session-store.test.ts …/WorkspaceMessageItem src/shared` | `3912 passed` |

## 缺的那一格（明写，不算完成）

**「脚注上确实写着 PureBio」没有真窗口读数。** 加过一条点开用量气泡、读
`[data-slot="turn-runtime-framework"]` 的 `aria-label` 的断言，实测读到
`Agent framework: OpenCode`——不是内置那一轮的名字，而是**同一窗口里另一条消息**的（e2e 窗口里
fixture 先建了一个会话，DOM 里两份消息列表都在）。

这条断言没能证明任何东西，已删除。要把它做成可判的，需要先把「当前会话的消息容器」限定住
（或让 fixture 只留一个会话），这是下一步，不是本版内容。

## 现在能说与不能说

- 能说：这一轮在**落盘数据**里被记成 `builtin`（Segment 与会话两处），改前是 `claude-code`。
- 不能说：界面脚注已经显示 PureBio —— 显示映射改好了，但没有真窗口读数。
