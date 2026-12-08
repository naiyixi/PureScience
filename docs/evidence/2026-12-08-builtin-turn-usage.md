# 自研运行时的用量：从请求到读数，真窗口一趟（2026-12-08）

`e2e/certification/builtin-agent-usage.spec.ts` · **1 passed（10.4 s）** · 提供方是 spec 自起的 OpenAI 兼容 SSE 桩

## 为什么要有这一格

12-03 的复核（`docs/evidence/2026-12-03-audit-recheck-rest.md` §二 3）把 N9 的用量那一半定成「从产生到展示都断」，
并且是**逐处读代码**定出来的，不是猜的：

| 断点 | 现取（12-03） |
| --- | --- |
| 请求侧 | `openai-provider.ts` 全文 `usage` / `stream_options` **零命中** —— OpenAI 兼容流没有这个字段就不会发计数帧，流到 `[DONE]` 就结束 |
| 累加侧 | `builtin-turn-runner.ts` 的 `switch` 没有 `usage` 分支，落在 `default: break` |
| 出口侧 | `runtime.ts` 的 stop 事件不带 `turnUsage`，渲染层 `finishRun` 拿不到数 |

三处各断一次，任一处不补都读不到数；所以这一格不是「补一个字段」，是把三段接成一条链，并在真窗口里**从请求体那一侧往回读**。

## 一 交付

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/openai-provider.ts` | 流式请求带 `stream_options.include_usage`（`streamUsage` 选项，缺省开）；厂商 400/422 **且正文点名该字段**时去掉字段重试一次并 `console.warn` 留痕；不点名的 400 原样抛出（不吞厂商自己的话） |
| `src/main/acp/builtin-turn-runner.ts` | `usage` 事件按模型步累加 → 回合级 `AcpTurnTokenUsage`（`turnCount` = 步数）；只报一半（只有 completion）时**不给** `turnUsage`，不编 `0 in` |
| `src/main/acp/runtime.ts` | `stop` 事件写 `turnUsage`（与 ACP 路径同一字段，渲染层 `finishRun` 已消费，**零新通道、零新文案**） |
| `openai-provider.test.ts` / `builtin-turn-runner.test.ts` / `runtime.test.ts` | 3 + 3 + 1 例（见 §三） |
| `e2e/certification/builtin-agent-usage.spec.ts`（新） | 一条用例三段读数：请求体里有没有那个字段 → 读数药丸说「available」还是「unavailable」 → 弹层里的数字是不是厂商报的 |

## 二 现取读数（macOS 真窗口，同一棵树的两次）

```
[builtin-usage] request stream_options={"include_usage":true}
  aria="Token usage for this response"
  popover="Usage | 1 turn | Input | 1,234 | Cache | 0 | Output | 56 | Total | 1,290 |
           Agent: OpenCode | Model: probe-model"
✓  1 e2e/certification/builtin-agent-usage.spec.ts:78:5 › a built-in turn asks for the vendor's
   token counts and shows the reported numbers (10.1s)
  1 passed (10.4s)
```

三段各自对应一个断点：`stream_options` 在应用**真的发出去的请求体**里（不是 spec 自己造的）；
`aria-label` 是「available」那一条（另一条是 unavailable，两者是不同的串）；弹层是 `1,234 / 56 / 1,290`，
也就是桩报的 `1234 / 56`，缓存 `0`，一步一回合 `1 turn`。

## 三 门禁与变异验证

| 环 | 命令 | 读数 |
| --- | --- | --- |
| 定向单测 | `vitest run src/main/acp/builtin-turn-runner.test.ts src/main/acp/runtime.test.ts src/main/agent-runtime/openai-provider.test.ts` | **3 files / 474 passed**，11.09 s |
| `typecheck:web` | `npm run typecheck:web` | **EXIT=0** |
| `typecheck:node` | `tsc --noEmit -p tsconfig.node.json --composite false`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0 / 0 error** |
| 构建 | `npm run build:e2e` | **EXIT=0**（三次：正中、变异、还原） |
| 真窗口 | `playwright test e2e/certification/builtin-agent-usage.spec.ts` | **1 passed**（正中 11.1 s、还原后 10.4 s） |

**变异验证**（证明这条 spec 不是空转）：把 `openai-provider.ts:121` 改成 `const askedForUsage = false`
（只改这一处，其余不动），重新构建再跑同一条用例：

```
✘  1 … a built-in turn asks for the vendor's token counts and shows the reported numbers (10.7s)
  Error: expect(received).toEqual(expected) // deep equality
  Expected: {"include_usage": true}
  Received: undefined
  > 139 |     expect(sentBody.stream_options).toEqual({ include_usage: true })
```

红在第一段断言上，且只红这一段 —— 说明请求侧这一条读数确实由该字段的存在与否决定。还原后重跑 `1 passed`。

单测那 7 例覆盖的是变异测不到的一半：`stream_options` 被 400 拒绝且正文点名才重试、不点名只发一次；
两模型步求和（320/250/70，2 步）；只报一半不写 `turnUsage`；stop 事件带 `123 in / 45 out / cache 0 / 1 步`。

## 四 边界（具名）

1. **提供方是自建桩**：证明的是「应用请求用量 → 解析 → 落到消息的读数」。真厂商的一次真请求**不在本读数内**
   —— 与 N7 同类的真 key 缺口，写原因不写 0。桩的帧形是 OpenAI 的（`choices: []` + `usage`），也是应用唯一支持的形状。
2. **只做了请求侧一处变异**；累加与出口两段由单测钉住，没有做第二处变异（那是另一趟构建 + 另一趟真窗口）。
3. **累积 ledger 仍无读者**：`UsageLedger` 生产组合仍未传，跨回合累计视图目前由设置页按 `message.turnUsage` 求和；
   N9 因此仍是**部分**，不是已验收。
4. 只在 macOS 真窗口跑过；Windows 会跑 `e2e/certification`，判决看 CI 车道作业日志。
