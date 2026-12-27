# 转录被切碎的真因：渲染层从未订阅 `acp:event`；失败文案改报 provider 名

日期：2026-12-27（CST） · 范围：v3.2.6 之后（未发版，留在 main）

## ① 内置会话转录被打碎

### 现场读数（会话 `1a6b1d5d-e2f2-4cd6-b076-72b25d336a38`，`~/.purescience/sessions/cmvqz6o7h0000jtkkng66lo9z/1a6b1d5d-…json`）

`conversationGraph.messages` 里的 agent 消息，按创建时间排：

| 消息 id | streamId | 事件数 | 事件区间 | content（截断） | createdAt (UTC) |
| --- | --- | --- | --- | --- | --- |
| `message-1798340176184-38` | `message-…-37#assistant-1` | 1 | 54059 | `"I"` | 02:56:16.184 |
| `message-1798340179689-39` | `…#assistant-3` | 1 | 54080 | `"Works"` | 02:56:19.689 |
| `message-1798340241398-40` | `…#assistant-8` | 24 | 54186–54209 | `", 194 obs), 2.45 Å, NAGs on both chains. Let me propose the plan."` | 02:57:21.398 |
| `message-1798340469771-41` | `…#assistant-15` | 12 | 54275–54286 | `" 1 QC complete. Recording and moving to interface extraction."` | 03:01:09.771 |
| `message-1798340483376-42` | `…#assistant-20` | 9 | 54297–54324 | `"Cross Now writing the atom-level contact lists:"` | 03:01:23.376 |
| `message-1798340501686-43` | `…#assistant-26` | 18 | 54338–54355 | `" sensitivity done (residue sets are strictly nested). Now the salt-bridge audit."` | 03:01:41.686 |
| `message-1798340522164-44` | `…#assistant-30` | 184 | 54060–54366（**非连续**） | `"'ll start by mapping the workspace … scaffolding.pace is empty. … ThresholdA"` | **03:02:02.164** |
| `message-1798342032453-46` | `…#assistant-51` | 139 | 54367–54538 | `"cknowledging: the audit is correct …"` | 03:27:12.453 |

- 跨消息的事件 id **0 重复**（用 Python/Node 对 `m.eventIds` 做集合交叉验证），即每个事件只应用一次。
- `-38..-43` 的 `failedAt` 全是 `03:01:58.539Z`（HTTP 400 那一刻），`-44` 的 `failedAt` 是 `03:27:00.747Z`，`-46` 是 `03:27:29.382Z`。
- 碎片是**前缀**：`"I"` 是 `"I'll start …"` 的首字符，`"Works"` 是 `"Workspace is empty"` 的前五个字符；`-44` 的正文是整段文字**去掉**这些碎片后的其余部分，且 `-44` 创建于失败之后 4 秒。

### 根因

`src/main/acp/state-snapshot-events.ts` 的快照裁剪器（`createStateSnapshotEventsTrimmer`）从 replay 段里过滤掉 `message` 事件，依据是注释里那句前提：

> The renderer applies events live from the event channel and uses this array as its *live set*

但**渲染层整个仓里没有任何订阅 `acp:event` 的代码**（`grep -rn "acp:event" src/renderer` 为 0；preload 暴露了 `window.api.acp.onEvent`，`src/preload/renderer-api.d.ts:548`，`renderer-contract-catalog.ts:167`）。`useAcpRuntime.ts` 只订 `window.api.acp.onState`（:135），`useWorkspaceAgentRuntime.ts` 只从快照里取事件（`runtime.state.events`，:2136）。所以：

1. 转录的唯一来源是快照；快照被合并/节流后落在 replay 段的 `message` 事件被过滤掉，渲染层看不到；
2. 失败路径 `drainWorkspaceRuntimeEventsForPersistence` 调 `acp.getState()`（**pull 路径不过滤**，该文件注释明说），把这批被滤掉的事件一次灌回；
3. 此时 `assistantSegments`（`src/renderer/src/lib/acp/stream-segments.ts`）的 `#assistant-N` 索引已走到末段（30），184 个文字事件全落到 `#assistant-30` 这个**新建**消息上 —— 于是「六条碎片 + 一条把其余文字拼在一起的 late 消息」。

`event-admission.ts` 把 `message` 列进 `ALWAYS_ADMIT`（:20）只说明 admission 不丢；它不补回裁剪器的过滤。

### 修法

- `src/renderer/src/lib/acp/useWorkspaceAgentRuntime.ts`：在 hook 里订阅 `window.api.acp.onEvent`，把每条事件喂进 `liveWorkspaceRuntimeEventProcessor.process([event], { live: true })`；`process` 增加 `options?: { live?: boolean }`，live 事件**不替换** `incomingLaneKeys`（那是快照可见性台账，换掉会让失败事件的 retry 被当「源已不再列它」而提前丢掉）。
- `src/main/acp/state-snapshot-events.ts`：把「前提是契约不是观察」写进注释（指向渲染层那个 effect 与 `live: true`），并写明删掉订阅就会让过滤重新变成丢字。
- `src/shared/entry-layer-archived-surfaces.ts`：移除 `acp.onEvent` 的归档条目。它原来写着「Legacy push channel: the window reads session state snapshots instead, and nothing consumes the broadcast」——这正是缺陷的登记形态（U24 归档结论把它当死面）。CI `52108871197` 的 Windows shard 7/8 用 `src/shared/renderer-contract-entry-coverage.test.ts` 报 `these surfaces are wired again and must leave the archive register: expected [ 'acp.onEvent' ] to deeply equal []`，说明守卫确实在盯这件事；条目删掉后该文件 4 支 97 passed。

### 断言（都做过「撑掉修复就红」）

- `src/renderer/src/lib/acp/useWorkspaceAgentRuntime.test.ts` 新增 `applies a live-channel event without replacing the snapshot visibility ledger`：把 `if (!options?.live)` 强行改成 `if (true)` 后该条**失败**（`expected [...] to equal [...]`，4 次调用变 3 次），还原后通过。
- `src/renderer/src/lib/acp/useWorkspaceAgentRuntime.first-output.render.test.tsx` 新增 `applies a live acp:event chunk without waiting for a state snapshot`：把 effect 首行的 `typeof window.api?.acp?.onEvent !== 'function'` 守卫强行 `if (true) return` 后该条**失败**（`expect(listener).toBeTypeOf('function')`），还原后通过。
- 读数：`npx vitest run src/renderer/src/lib/acp` → 9 files / **260 passed**；`npx vitest run src/main/acp src/main/settings src/main/translation` → 214 files（1 skipped）/ **3227 passed**（3 skipped）；`typecheck:node` / `typecheck:web` rc=0；改动文件的 `npx eslint` 无输出。

## ② reviewer 修正轮 refused（同一根因的下游，待真窗口复验）

03:26:44 `reviewer:orchestrator` 的 `correction turn did not reach durable session storage; refusing stale re-review`（`polls:153, newMessages:0, timeoutMs:10000`）在同刻有 `[Auditor] correction turn complete`（03:26:34.436）。按 ① 的机制，修正轮的文字事件同样在快照 replay 段被过滤，durable 里自然 10 秒内没有新的 agent 消息；事后 `-46`（`#assistant-51`）在 03:27:12 才落盘，且 `responseToMessageId` 仍指向 `message-37`。**修 ① 后需在真窗口再观察一次该告警是否消失**——本档不声称已修。

## ③ 慢读（`loadMs 89735` / `save-session` 7.6 s / `notebook:state` 200–300 ms）

复核结论：**机器过载，不是产品缺陷**（仍留可观测性建议，不改代码）。

- 同一分钟 `diagnostics` 的 `event loop stalled` 行读数：`loadAvg1m: 53.9`（03:19:34）、**`69.67`**（03:21:26）、`62.28`（03:21:27），8 核 8 GB 机器；`freeMemMb` 71–215。
- 慢读行本身：`loadMs=89735, cpuMs=10047 (cpuShare 0.112), heldMs=83946, ownMs=5811, attribution:"no-cpu-in-process", queuedMs:14, cloneMs:8, source:"index"` —— 84 秒里主进程根本没在跑（`heldSplit` 已判出来），`source:"index"` 也说明没走文档解析。
- 建议（未做，属可观测性）：慢读/慢存行可把同刻 `loadavg`/`freemem` 抄进去，事后一眼就能定性；现有 `heldMs/attribution` 已能区分，故不列入本版修复。

## ④ 失败文案把 provider 故障写成「PureBio-agent 坏了」

- 源头：`src/main/agent-runtime/openai-provider.ts:125` 用 `${this.options.name} answered HTTP ${status}`；`assemble.ts:300` 在未传 `name` 时回落 `PUREBIO_AGENT_NAME = 'PureBio-agent'`；`runtime-composition.ts` 构造 `createPureBioAgent` 时没传 `name`。
- 修：`settings/service.ts` 的 `resolveAuxiliaryChatTarget()` 增加 `providerName`（取 `stored.name.trim()`，空则不带）；`runtime-composition.ts` 透传 `name: target.providerName`；`settings/service.providers.test.ts` 两处 `toEqual` 期望补 `providerName: 'DeepSeek' / 'Gateway'`。
- 效果：下一次同样的故障，错误行会是 `DeepSeek answered HTTP 400 — …` 而不是 `PureBio-agent answered HTTP 400`。
- `runtime.ts:1267` 的 `agentName: 'PureBio-agent'` **有意不改**：ACP 路同一位置传 `currentFramework().displayName`（`runtime-prompt-composition.ts:190`），它是产物账上的 agent 身份，不是 provider 身份。

## CI（`4012a67b1` 上）

| 工作流 | run | 结果 | 读数 |
| --- | --- | --- | --- |
| Nightly | `52114016962` | success | 6 job 全绿：Resolve platform matrix、Verify（Lint / Typecheck / Test with coverage / Check CLI package 全 success，job 161143333148，1393 s）、Build macos-arm64、Build macos-x64、Build linux-x64、Build windows-x64、publish |
| Windows Full Test | `52114017084` | success | 8 个 shard 全 success |
| Mirror feed check | `52119136804` | success | — |

前一轮（`b0406631d`）两条红的归因：Windows Full Test `52108871197` shard 7/8 = 归档清单守卫（已在 `4012a67b1` 修）；Nightly `52108871236` Verify = `cancelled` + `steps=0` + `runner_name` 空（macOS 托管 runner 抢不到机器，非代码）。

## 未做 / 待验

- 真窗口 e2e：已重建（`npm run build:e2e`，`out/main/index.js` 20:31 落盘）并跑了两支——`e2e/certification/builtin-agent-conversation.spec.ts` 1 passed（22.1 s；第二问在窗口里读到 `Earlier you told me the codeword is ORCHID-42.`）、`e2e/certification/builtin-agent-plan.spec.ts` 10 passed（2.6 m，多轮 Plan 审批 + 工具调用 + 流式文字）。两支都走真窗口 + 真 `out/main/index.js`，证明新订阅没有把快照路的事件重复应用、也没有打乱工具轮转；更直接的「丢字」复现（让 150 ms 快照窗口合并掉文字块）没有单独的 e2e 样例。
- ② 的告警是否随 ① 消失：待真窗口复验。
- ②b DeepSeek Harness `settleAfterQuiescence()` 不回 `session/prompt`：三次探针未复现，未动。
- 台账 7 条 partial（N8/N16/N25/N28/N30/N32/N36）：外部/产品决策阻塞，未动。
