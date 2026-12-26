# DeepSeek Harness 不回 `session/prompt` 的现场读数与定位（2026-12-26）

## 现象

用户报的那次会话：应用主日志 `~/Library/Logs/PureScience/main.log`

```
05:01:54.436Z  acp-prompt-turn-workflow  prompt start  { sessionId: c24d818c-4514-42fc-80cb-997369ff1500, textLength: 311 }
05:15:07.058Z  acp-prompt-turn-workflow  prompt turn went silent; stopping it
               { silentForMs: 600042, timeoutMs: 600000, framework: deepseek-harness }
```

10 分钟里没有任何 `session/prompt` 响应，应用靠静默看门狗收尾。该会话的 ACP 进程（pid 31457）全程没退出（日志里没有它的 `agent process exit`）。

## 现场文件读数

`~/.purescience/deepseek-harness/sessions/--Users-totota-.purescience-workspaces-5ecde336-…--/c24d818c-…/session.jsonl`（704 行）：

| 项 | 值 |
| --- | --- |
| `turn/start` / `turn/end` | 1 / 1 |
| 末行 | `{"type":"turn/end","seq":26801,"time":1798175100114,"data":{"turn":1,"reason":{"kind":"completed"}}}` |
| step 数 | 16（`step/start` ×16、`assistant/message` ×16、`step/end` ×16） |
| `tool/call` / `tool/result` | 19 / 19 |
| `turn/end` 时刻 | 05:05:00.114Z（本地 13:05:00） |

也就是说：Harness 自己的回合**已经完成**并把最终回答流到了应用，缺的只是 ACP 那一行 `{"jsonrpc":"2.0","id":3,"result":{"stopReason":…}}`。

## 根因落点（Harness 侧）

`/opt/homebrew/lib/node_modules/deepseek-harness-acp/node_modules/@deepseek-ai/dsh-acp/lib/index.js:286-313` 的 `settleAfterQuiescence()`：

```js
await inflight.admissionDone;
if (inflight.messageQueued) {
  await record.agent.whenIdle();
  await record.outputTail;
}
if (record.inflight !== inflight) return;
…
const end = inflight.endReason;      // 由 session/event 的 turn/end 填（第 347 行）
inflight.resolve(end.kind === 'max-tokens' ? 'end_turn' : turnEndToStopReason(end));
```

`session/prompt` 的响应是 `await completion.promise` 的结果，只有在上面三段等待全部落定之后才写出。现场里 `turn/end` 已经发生（`endReason` 已填），响应却没出去 ⇒ 卡在 `whenIdle()` / `outputTail` 之一。应用侧无解：它发出的每一条 `session/update` 应用都收到了（最后一个通知在 05:05:07.016Z，比 `turn/end` 晚 7 秒，正好是主进程那一次 18.4 s `session save was slow` 回补的），JSON-RPC 解析没有问题，缺的那一行根本没写出来。

旁证：同一时段的 `main.log` 有多次 `diagnostics event loop stalled`、一次 `session save was slow … durationMs 18457`，`loadAvg1m` 峰值 57 —— 机器很忙，但那是应用侧负载，不是 Harness 进程退出或报错（无 `agent stderr` 报错行）。

## 本机复现尝试（两次都没复现）

新增 `scripts/probe-deepseek-harness-acp.mjs`：直接对 `deepseek-harness-acp 0.1.27`（node v22.22.3，`DSH_PERMISSION_MODE=workspace-write`，`DSH_SESSIONS_ROOT` 指临时目录）说 `initialize → session/new → session/prompt`，逐行打时间戳。

```
$ DEEPSEEK_API_KEY=… node scripts/probe-deepseek-harness-acp.mjs --prompt '请只回复一个数字：2。'
[3.8s] PROMPT RESULT {"stopReason":"end_turn","usage":{…637 tokens…}}

$ … --prompt '请依次用 shell 工具执行 8 条命令：echo step1 … echo step8 …'
[19.6s] PROMPT RESULT {"stopReason":"end_turn","_meta":{"metrics":{"turns":1,"steps":9,…}}}
```

纯文本 3.8 s、9 步工具回合 19.6 s，都正常应答。所以「多步工具回合就不回」不成立。

## 结论与边界

- **不是应用侧缺陷**：这一行响应由 Harness 自己的 ACP 桥写出，我们的客户端收到了它 16 步的全部通知，也正确地在静默 600 s 后收尾。
- **未能复现**：裸探针两次都秒回；`e2e/certification/real-framework-notebook.spec.ts` 里 deepseek-harness 那一格（带 15 个 stdio MCP 服务器、真窗口）也在 4.3 m 内通过。现场那次的差别是「15 个 MCP + 主进程长时间阻塞 + 16 步」，未验证。
- **应用侧兜底只有静默看门狗**（`TURN_SILENCE_TIMEOUT_MS = 600 000`，`src/main/acp/prompt-turn-workflow.ts:394`），用户看到的是「10 分钟后报超时」。没有为它加「读 Harness transcript 猜回合结束」的旁路：本机复现不出该 hang，那种改法无从验证；且若 Harness 的 in-flight 槽位真的卡住，提前收尾会让该会话的下一轮被 Harness 以 `a prompt is already in flight` 拒收。
- 探针脚本留在 `scripts/probe-deepseek-harness-acp.mjs`：退出码 0 = 应答、3 = 无响应，可直接作为对 Harness 的复现器。
