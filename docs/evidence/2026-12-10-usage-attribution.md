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

**「脚注上确实写着 PureBio」没有真窗口读数。** 连做三次探测，读数一次比一次更接近根因：

1. 只读 `.last()` 的 `aria-label` → `Agent framework: OpenCode`（窗口里有两个会话，读到别条消息）；
2. 改成逐条点开用量气泡收集 → 只有一条，仍是 `OpenCode`，说明**这一轮的消息挂在 opencode 那条
   Segment 上**；
3. 把落盘的 graph 打出来 → `segments: ["…:opencode", "…:builtin"]`、
   `nodes: ["user->…opencode", "agent->…opencode"]`：内置那条 Segment 是**没人引用的孤儿**；
4. 给渲染层的 `stop` 分支加临时探针 → `stop:frameworkId=undefined:backendId=undefined`。

第 4 条是决定性的前半句：**这条 `stop` 不是内置分支在 `runtime.ts` 里发的那条**（那条带着
`frameworkId: 'builtin'`）。但「所以没跑内置」是**错的**——第五次探测把它推翻了。

5. 在 `builtinTurn` 钩子入口打点（`routed=… target=…`）→ `/tmp/ps-builtin.log`：
   `e2e-session-1 routed=true target=yes`。

**这一轮确实是内置运行时跑的**（路由判定为真、辅助模型目标也解析到了）。内置与 ACP 共用
`prompt-turn-workflow`，`stop` 由同一个 `AcpPromptOutcomeFinalizer` 发出，所以「stop 来自 finalizer」
既不能证明也没否定是谁在跑——这条推断当时写早了。

## 真正的缺口（已修）

身份不对称，读数是按这个顺序暴露的：

- **主进程**在**开始时**就知道这一轮归谁（`resolvesToBuiltin`，rollout 百分比、会话 id 参与抽样）；
- **渲染层**在**开始时**什么都不知道，只能拿设置选择器的框架先绑消息
  （`useWorkspaceAgentRuntime`：`sessionOwnsBuiltinRuntime ? BUILTIN : preparedSession.agentFrameworkId`，
  这个窗口里是 `opencode`），于是用户消息与 assistant 消息都挂在 `opencode` 那条 Segment 上；
- 收尾时会话被记成 `builtin`，投影按新身份**追加**第二条 Segment —— 一条没人引用的孤儿；
- `labelRuntimeOwner` 本来负责把这层纠正落下去，但它依赖 `stop` 带上身份，而渲染层收到的
  `frameworkId` 是 `undefined`。

`undefined` 的原因不在内置分支（那条 `stop` 明明写着 `frameworkId: BUILTIN_AGENT_RUNTIME_ID`），
而在中间的**快照**：`AcpRuntimeSnapshotOwner.appendEvent` 是**逐字段重建**事件对象，没有展开入参。
新增的字段只要不写进那个字面量，就在推送前被静默剪掉——类型检查也不会报，因为 `AcpRuntimeEvent`
上这两个字段是可选的。修法就是补两行：`frameworkId: event.frameworkId, backendId: event.backendId`。

补上之后链路才通：`stop` 带身份 → `labelRuntimeOwner` 不早退 → 它把**这一轮消息真正引用的那条**
Segment 改名（而不是另起一条），并删掉没人引用的孤儿段。

## 读数（修完）

```
[adoption] segment framework ids: ["builtin"]
[adoption] turn runtime labels: ["Agent framework: PureBio-agent (built-in)"]
```

- `segment framework ids` 从 `["opencode","builtin"]` 变成 `["builtin"]`：同一轮的孤儿被收了；
- 脚注 aria-label 从 `Agent framework: OpenCode` 变成 `Agent framework: PureBio-agent (built-in)`。

## 现在能说与不能说

- 能说：内置那一轮在落盘数据、投影、界面脚注三处都记成内置运行时；改前这两条断言都红
  （`["opencode","builtin"]` / `OpenCode`）。
- 不能说：其余 ACP 框架（hermes / deepseek-harness）走这条路时脚注也对 —— 它们发 `stop` 的路径
  同样经过这个快照，理论上没差，但没有各自窗口读数。
- 已知同类风险（顺手记下，未修）：`appendEvent` 的逐字段重建决定了**任何**新增事件字段都必须显式
  登记，否则静默丢失。这不是本版改的，但值得一条守卫（例如用 `satisfies` 穷举键或缺键即测红）。
