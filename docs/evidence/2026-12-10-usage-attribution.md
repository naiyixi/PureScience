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

第 4 条是决定性的：**这一轮真正发 `stop` 的不是内置分支**（内置分支的 `stop` 带着
`frameworkId: 'builtin'`），而是 ACP 的 `prompt-outcome-finalizer`。也就是说在这个 e2e 窗口里，
即使 `setBuiltinAgent({enabled:true, percent:100})`、会话目录记成了 `builtin`，**这一轮仍然走了
ACP 路径**（fake provider 就是它的后端）。孤儿 `builtin` Segment 是收尾后才按会话身份投影出来的。

结论：脚注读不到 PureBio，不是因为显示映射，而是因为**这一轮根本不是内置运行时在跑**。
「内置偏好开着、会话记成 builtin、实际却走 ACP」本身就是第 3 条真正的缺口，比脚注文案大。

已清理：探针与那条 UI 断言都删掉了（一条永远红、且指向别条消息的断言等于没验证）。

## 现在能说与不能说

- 能说：契约放开了，`builtin` 在 Segment 与校验两层都能通过（`segment framework ids` 里出现
  `builtin`，改前该断言红）。
- 不能说：界面脚注显示 PureBio；也不能说「内置偏好开着就一定跑内置」——这个窗口里它没跑。
- 下一步（按优先级）：先查 `setBuiltinAgent({percent:100})` 之后为什么这一轮仍落到 ACP
  （渲染层选框架 / 主进程路由二者之一没接上），再回来补脚注的窗口读数。
