# N5 内建运行时的「停止」：从空操作到真的取消（真机读数）

日期：2026-12-05
工作树：隔离检出 `/tmp/ps-exec-1205`（rebase 到 `d6f677f9c`），`npm run build:e2e`（`✓ built in 1m 31s`）后由 Playwright fixture 起真 Electron
用例：`e2e/certification/builtin-agent-cancel.spec.ts`
命令：`npx playwright test e2e/certification/builtin-agent-cancel.spec.ts --workers=1 --reporter=list`

## 真机读数

```
[builtin-stop] requests=1 aborted=1 chunks=4 before=55 settled=70 later=70
  1 passed (42.5s)
```

`requests=1` = 本回合真的走的是内建运行时（用例自己起的 SSE 提供方收到了请求）；`aborted=1` = 读者按下停止后
那个 HTTP 连接被客户端闭掉（服务端 `request` 的 `close` 事件在 `response.writableEnded` 仍为 false 时触发）；
`later == settled` = 停止之后一个字符都没再进正文。

## 这一屏上验到了什么

| 读到的 | 怎么读到的 |
|---|---|
| 指示的运行走内建运行时 | 提供方封包收到 1 次请求；正文出现 `Starting the long answer.` |
| 停止键在跑的时候在 | `[data-testid="composer-running-control-slot"] button` 可见 |
| 点下去真的取消了 | 取消 → `token.cancel` → `openai-provider` 的 abort 监听 → fetch `AbortController` → socket 关闭（`aborted=1`） |
| 回合收束了 | 运行控件从 DOM 消失（`toHaveCount(0)`），不是一直转 |
| 停止后不再进字 | `later` 与 `settled` 逐字符相等，且都以停止前的文本为前缀 |

## 改了什么（为什么单测不够）

| 文件 | 改动 |
|---|---|
| `src/main/acp/builtin-turn-runner.ts` | 接 `token` 并转发给 `agent.run`；**agent 抛错也会收束回合**（cancel → `cancelled`，其它 → `Prompt failed` 事件）。原先 agent 一抛错 `sendPrompt` 就 reject、永远不发 `stop`，渲染侧会一直「运行中」 |
| `src/main/agent-runtime/assemble.ts` | `PureBioAgent.run` 接 `token` 并转交给 `AgentRuntime.run`（history 形状不变） |
| `src/main/acp/runtime.ts` | 新增 `builtinTurnsInFlight`（会话 → token）；`sendPrompt` 在建工厂**之前**建 token，同一个对象交给工厂与 `runBuiltinTurn`，`finally` 只删自己那枚；`cancelPrompt` 先取消内建 token，发 `Prompt cancellation requested` 并 `emitState` |
| `e2e/certification/builtin-agent-cancel.spec.ts`（新） | 本读数所在的真窗口用例；提供方是本机 HTTP SSE，慢速推流，停止前后各读一次正文 |

`openai-provider.ts` 本来就监听 token 的 abort（`token.signal.addEventListener('abort', …)`），缺的只是调用方
从来没有人把 cancel 接进内建回合 —— 这条链现在闭合：渲染侧 `acp.cancel` → `cancelPrompt` → token → provider 流。

单测同步：`builtin-turn-runner` 8、`assemble` 7、`runtime` 内建路由 3（含「点停止 → token 被取消、
`stopReason=cancelled`、停止后无新文本」）。

## 边界（没做到的，照样写清楚）

1. **跨 prompt 不带会话历史**：每回合新建 agent，`sendPrompt` 的 `builtinTurn` 工厂没有历史可传。
   台账 N5 仍是 `partial`，只把「取消无入口」那一半划掉。
2. **提供方是本机 stub**：没有哪家厂商会按要求慢速推流；从点击到 socket 之间全是应用自己的代码，
   但「真厂商 SDK 的 abort 语义」不在本读数覆盖范围内（`openai-provider` 的 abort 已有自己的单测）。
3. **停止后的落盘**：本用例读的是窗口内与 socket，不读磁盘；回合收束写入 transcript 由既有会话持久化
   用例覆盖，不在这里重复断言。
4. **一次停止只对当前回合**：同一会话排队的第二个回合有自己的 token，第一回合的 `finally` 不会误删它的句柄
   （代码按对象身份删，单测钉住了这一点），但没有专门的并发停止真机用例。
5. **e2e 只在 macOS 真窗口跑过**：Windows 车道的 P0 会跑 `e2e/certification`，本 spec 进那条套件后
   由 CI 读，不在本轮读数里。

## 复跑

```bash
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-cancel.spec.ts --workers=1 --reporter=list
```

## 台账

`docs/capability-ledger.json` 的 N5：`gap` 改为只剩「跨 prompt 不带会话历史」，第一条 repro 原先是
`grep -n "agent.run(promptText)"`，本改动让它不再逐字命中，已换成
`grep -n "agent.run(promptText" …` + `expect: agent\.run\(promptText, token`（仍能证明调用只递了 token、没递历史）。
`node scripts/ci/capability-ledger-repros.mjs --id N5` 两条均 `ok`。
