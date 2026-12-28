# 静默看门狗说「停止」却没停：`acp:send-prompt` 挂 34.9 小时（2026-12-28）

## 一 现场读数（两份主日志）

`~/Library/Logs/PureScience/main.1.log`，会话 `b4c9a8de-4cc4-4b2e-a6b8-2ab582b71dcc`：

```
15:41:50Z  acp-prompt-turn-workflow  prompt start  { sessionId: b4c9a8de…, textLength: 311 }
15:53:37Z  acp-prompt-turn-workflow  prompt turn went silent; stopping it
           { silentForMs: 600023, timeoutMs: 600000, framework: 'deepseek-harness', generation: 1, status: 'connected' }
```

此后该 `sessionId` 在日志里再无一行：没有 `prompt stopped`、没有 `prompt usage`、没有任何 finalize 记录。

`~/Library/Logs/PureScience/main.log`（两天后，2026-12-28，3.2.5→3.2.6 更新断连时）：

```
02:36:25.789Z  acp:close  acp disconnect requested { generation: 1, activeSessions: 4 }
02:36:25.903Z  ipc       ipc handler rejected
               { channel: 'acp:send-prompt', surface: 'electron', durationMs: 125675141.28145799 }
```

125,675,141 ms = **34.9 小时**；从 `02:36:25Z` 往前 34.9 h 正好落在 2026-12-26T15:41:50Z 那笔 prompt 上。也就是说：看门狗打了「停止」的告警，但那一轮**没有真的停**——interaction 锁没释放、`acp:send-prompt` 的 IPC 一直挂着，直到两天后 ACP 断连才以拒绝收场。

（同一天 `ipc handler rejected` 只有这 1 条。）

## 二 根因

- `src/main/acp/session-interaction-owner.ts` 的 `abortActivePrompt(sessionId, reason)` 只做 `active.abortController.abort(reason)`。
- `src/main/acp/provider-prompt-executor.ts` 的 `execute()` 在派发后等：

  ```ts
  const message = await Promise.race([input.session.nextUpdate(), promptFailure])
  ```

  provider 静默时 `nextUpdate()` 与 `session/prompt` 的 promise 都永不 settle，而**没有任何一处监听 abort 信号**。信号被 abort 了没人接，等待永远挂着。
- 为什么不能「看到 abort 就结束」：`cancelPrompt` / `supersede` / `teardown` 也都走 `abortController.abort()`（不带 reason），而取消路径的既有契约是「等 agent 回 stop 响应才算结束」（`runtime.test.ts` 的 `keeps a cancelling prompt in flight until the agent returns its stop response`、`keeps a pending permission available when prompt cancellation fails` 等 7 条用例在把 `signal` 无条件当成失败时会红——本轮第一版正是这样，被 `src/main/acp` 整套打回）。

## 三 改法：只有看门狗的「命名原因」才结束等待

| 文件 | 改动 |
| --- | --- |
| `src/main/acp/turn-silence-watchdog.ts` | 新增 `TurnSilenceAbortError extends Error`（`name = 'TurnSilenceAbortError'`）；注释写明：裸 abort = 继续等 provider 的 stop 响应；这个原因 = 没有 stop 响应会来了，结束等待 |
| `src/main/acp/prompt-turn-workflow.ts` | 看门狗回调改传 `new TurnSilenceAbortError(TURN_SILENT_ABORT_MESSAGE)`；`executor.execute({ … signal: interaction.signal })` |
| `src/main/acp/provider-prompt-executor.ts` | `ProviderPromptExecutionInput` 新增 `signal: AbortSignal`（注释记下 15:41:50Z → 15:53:37Z → 125675141 ms 读数）；`execute()` 内构造 `aborted` promise：仅当 `signal.reason instanceof TurnSilenceAbortError` 时以该 reason reject；`Promise.race([nextUpdate, promptFailure, aborted])`；派发前已带命名原因 abort 则直接 throw、不调 `session.prompt`；`finally` 里 `detachAbort()`，并对 `aborted` 挂 `.catch(() => undefined)` 防正常结束后的未处理拒绝 |
| `src/main/acp/provider-prompt-executor.test.ts` | 两处 input 字面量补 `signal`；新增 3 条断言（见下） |

新增断言：

1. `settles the wait with the abort reason when the provider is silent` —— `nextUpdate` 与 `prompt` 都永不 settle，`abort(new TurnSilenceAbortError(…))` ⇒ `execute` 以该 reason 拒绝、`probe.cancel` 调一次、此后的 provider 消息不再路由给 probe。
2. `does not dispatch a provider prompt once the wait was aborted` —— 派发前已是命名原因 abort ⇒ 拒绝、`session.prompt` 零调用、`probe.cancel` 调一次。
3. `keeps waiting when the interaction is aborted without the silence reason` —— 裸 `abort()`（用户取消/替换走的那一路）后仍等 `nextUpdate`，拿到 `stop` 后正常返回 `stopped`、`probe.cancel` 不调。

## 四 读数

| 环 | 读数 |
| --- | --- |
| `npx vitest run src/main/acp/provider-prompt-executor.test.ts` | 1 file / **12 passed** |
| `npx vitest run src/main/acp` | **103 files / 1617 passed**（含取消路径那 7 条原先会红的用例） |
| `npx eslint`（4 个改动文件） | 0 error / 0 warning（先 `--fix` 掉 2 条 prettier） |
| `typecheck:node` / `typecheck:web`（`NODE_OPTIONS=--max-old-space-size=8192`） | rc 0 / rc 0 |
| 变异 1：把 `aborted` 从 `Promise.race` 摘掉 | 用例 1 失败（60.5 s 超时），还原后通过 |
| 变异 2：把「任意 abort 都结束等待」放回去 | 用例 3 失败，git 还原后通过 |

## 五 边界

- 修掉的是「看门狗说停却没停」：静默轮现在会走 failed 收尾（错误文本即 `TURN_SILENT_ABORT_MESSAGE`），interaction 锁释放、`acp:send-prompt` IPC 结算。
- **没有**修掉 DeepSeek Harness 自身不回 `session/prompt`（②b，第三方 `dsh-acp` 的 `settleAfterQuiescence()`）——见 `2026-12-26-deepseek-harness-prompt-response.md`。
- 没有真窗口读数：真窗口要造一个「接受 prompt 后 10 分钟零事件」的假 agent 才能触发看门狗，本轮只到单测（含变异验证）；真窗口复验立案。
- 副作用面：`abortActivePrompt` 目前只有看门狗一处调用（`grep -rn abortActivePrompt src/main` 另一处是定义），所以命名原因不影响别路。
