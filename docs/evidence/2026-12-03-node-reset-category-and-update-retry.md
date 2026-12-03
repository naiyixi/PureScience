# 「连接被对端关掉」在日志里有两个名字：一次真机更新失败里，同一个事件第一趟叫 reset、第二趟叫 network

> 2026-12-03。触发：`docs/plan…` §二百〇七 §四 具名未办的那一条（「Node 原生 `ECONNRESET` 不重试，
> 它与 `ECONNREFUSED`/`ENETUNREACH` 同类，要重试得先把分类器拆开」）。本档只做这一格，不碰别的。

## 1. 先量：真机日志里同一件事被叫了两个名字

装机版 3.1.1 的 `~/Library/Logs/PureScience/main*.log`（三份轮转，2026-11-21 → 12-03）现取：

```json
2026-12-02T04:08:40.690Z warn update download failed mid-transfer; restarting the transfer
  {"attempt":1,"attempts":2,"errorCategory":"connection-reset",
   "downloadedBytes":105938908,"totalBytes":296191599,"lastProgressAgoMs":249}
2026-12-02T04:08:40.843Z error update operation failed
  {"operation":"update-download","attempts":2,"attemptsUsed":2,
   "phase":"transfer-restart","totalPhaseMs":256740,"errorCategory":"network"}
```

一次下载、两次尝试：第一趟在**下了 105.9 MB 之后**被判 `connection-reset` 并重开（这正是
`RETRYABLE_TRANSFER_FAILURES` 的既有行为，真机上确实发生过）；145 ms 之后第二次尝试失败，同一次失败在
收尾行里叫 `network`。**两个名字的区别不是事件不同，而是错误对象身上有没有 `net::ERR_*` token**：

- Chromium 形状（`net::ERR_CONNECTION_RESET`）→ `connection-reset` → 会重试；
- Node 形状（`read ECONNRESET` + `code: 'ECONNRESET'`）→ 落进 `network` 兜底桶 → **不重试**。

后者的兜底桶里还有 `ECONNREFUSED` / `ENETUNREACH` / `EHOSTUNREACH` / `EAI_AGAIN` —— 那些新开一个 socket
也救不回来。于是「一个只有分类器知道的区别（对端关连接 vs 根本连不上）被同一个名字盖住」，
唯一的行动方（更新重下）只能对两者一视同仁，而它只能选「都不重试」。

同一次日志里另有一条完整成功的下载（`transfer=728199ms`，04:40 → 04:52），可见这台机器的网络确实是抖的。

## 2. 第二处：`fetch` 把 socket 错误藏进 `cause`，分类器只读顶层

本机真 socket 现取（`node:http` 服务端在 100 KB 响应体写了 4 KB 后 `socket.destroy()`）：

```
TypeError: terminated
  cause: SocketError: other side closed  (code: 'UND_ERR_SOCKET')
```

两条消息都不带 `net::`，顶层没有 `code` ⇒ 旧分类器给 `errorCategory: "type"`（按 `name` 兜底）。
这个形状在本机日志里出现 15 次，但全部是 `application-shutdown · renderer-session-flush`（关窗时渲染进程已走），
**不是网络失败** —— 所以这一条的证据是本地真 socket 实验，不是历史日志。这一点写在边界里。

## 3. 改法（三处，都是同一件事）

| 文件 | 改动 |
| --- | --- |
| `src/main/logger.ts` | 新增 `CONNECTION_RESET_CODES`（`ECONNRESET` / `ECONNABORTED` / `EPIPE` / `ERR_STREAM_PREMATURE_CLOSE` / `UND_ERR_SOCKET`）与 `categoryForSystemCode()`；`network` 桶只剩 `ECONNREFUSED` / `ENETUNREACH` / `EHOSTUNREACH` / `EAI_AGAIN`；顶层没有 `code` 时，按 `cause.code` 再走同一张表（只认这张表里的码，随手给内层 `ERR_*` 贴「system」这种事不做） |
| `src/main/net/egress-failure.ts` | `reset` 家族补 `UND_ERR_SOCKET`；它同时被列进 `FALLBACK_CODES`：链上还有别的具名码时**先让内层赢**（`UND_ERR_SOCKET` 常是 undici 包的壳，壳不该盖住里面的 `ETIMEDOUT`），只有整条链都没有别的名字时才用它 |
| 三份测试的期望 | `crash-diagnostics.capture.test.ts` 与 `settings/native-responses-compatibility.test.ts` 里 `ECONNRESET` 的期望从 `network` 改成 `connection-reset`；`acp/runtime.test.ts` 里 `EPIPE` 的期望从 `system` 改成 `connection-reset`（改的是**分类口径**，被测行为——不泄露原串、只记码——一字未动） |

为什么不是「在更新那层再写一个判断」：那样就等于给「什么算瞬时」造第二份意见，而 `describeEgressFailure`
早就有 `reset` 家族、更新对话框也早就在用它说「对端把连接掐了」——**只有日志和重试两头不知道**。把分类器拆开，
三处就只剩一个意见。

## 4. 读数（本机现取）

| 项 | 读数 |
| --- | --- |
| 定向（logger / net / update / diagnostics / crash / native-responses） | **51 files / 623 passed** |
| 新增用例 | 5 条：码表（4 个码 → connection-reset，2 个 → network）、真 socket 的 `cause.code`、更新「无 token 的 reset 也重试」、重试用尽时 `errorReason: reset`、`ECONNREFUSED` 不花重试预算 |
| 变异 M1（把 `ECONNRESET` 放回 `network` 桶） | **2 failed**（logger 码表 + 更新重试），还原后全绿 |
| 变异 M2（删掉 `cause` 分支） | **1 failed**（真 socket 那条），还原后全绿 |
| 变异 M3（`reset` 家族去掉 `UND_ERR_SOCKET`） | **1 failed**（egress 包装器那条），还原后全绿 |
| eslint（7 个改动文件，`--no-cache`） | **0 error 0 warning** |
| typecheck node / web | **EXIT=0 / EXIT=0** |
| 全量 vitest（隔离树，`--maxWorkers=2`） | **1579 files passed / 32 skipped（1611）；19698 tests passed / 232 skipped（19930）**，EXIT=0，564.53 s。首跑唯一红是 `acp/runtime.test.ts` 的 `EPIPE ⇒ system` 期望，改期望后全绿 |

## 5. 边界（不许读成更强）

1. **没有打包版读数**：证明的是「分类器 + 重试回路在真 socket 形状上成立」；真机判据要到下一次更新失败才出现 ——
   日志里应看到 `errorCategory: "connection-reset"` 配 `read ECONNRESET` 的重开行，或不再出现「第二趟 145 ms 落进 network」那种收尾。
   本条不改变「重下从 0 开始」（electron-updater 失败即删临时件），屏幕上写的仍是那句实话。
2. **`EPIPE` 也被归进 reset 家族**：它既可能来自网络写，也可能来自关闭的管道（控制台管道那类）。分类只影响日志与重试判断，
   不影响任何写出路径；把它算进「对端关了」是取更具体的名字，不是新语义。
3. **内层 `cause` 只认这张表里的码**：`fetch failed` 包着 `ENOENT` 之类仍不会变成 `not-found` —— 那是下一次的事，
   本轮只解决「对端关连接」这一族，避免把分类面一次放大。
4. 12-02 那次真机失败**仍会失败**（两次尝试都用尽）：本轮修的是「第一趟是 Node 形状时根本不会重试」，不承诺把一次断网救回来。

## 6. 复跑

```bash
cd <repo>
npx vitest run src/main/logger.test.ts src/main/net src/main/update src/main/diagnostics \
  src/main/crash-diagnostics.capture.test.ts src/main/settings/native-responses-compatibility.test.ts
grep -h 'restarting the transfer' ~/Library/Logs/PureScience/main*.log | tail -3
```
