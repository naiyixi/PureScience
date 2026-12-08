# P14 / N23：自托管 OTLP collector 收到 turn / model / tool 三类 span（2026-12-08）

判据（台账）：**自托管 collector 收到 span**。

## 怎么测的

`e2e/certification/otlp-collector-spans.spec.ts`（45.1s，绿）：

- collector 就是**这个 spec 文件里的 `node:http` 服务器**，绑 `127.0.0.1` 上操作系统分配的端口，
  收 `POST /v1/traces`，把 `resourceSpans → scopeSpans → spans` 全部摊平记账后回 `200 {}`；
- 应用通过**文档里的环境契约**被指过去（`PURESCIENCE_OTLP_TRACES_URL`，与运维跑 Jaeger/Tempo 时设的
  是同一个键）。应用侧没有 stub：span 由应用自己的运行时事件流推导，编码由它自己的 OTLP exporter 完成；
- 窗口里跑一个真回合（`Create a provenance artifact.`，fake backend，120 s 预算）。

## 读数

```
[p14] span tool.fetch    trace=9b2fa340
[p14] span gen_ai.chat   trace=9b2fa340
[p14] span acp.turn      trace=9b2fa340
[p14] posts=1 spans=3 turns=1 models=1 tools=1
[p14] model span: gen_ai.chat
[p14] tool spans: tool.fetch
[p14] model attributes: [{"key":"gen_ai.usage.input_tokens","value":{"intValue":"1200"}},
                         {"key":"gen_ai.usage.output_tokens","value":{"intValue":"340"}},
                         {"key":"gen_ai.usage.cached_tokens","value":{"intValue":"0"}}, …
```

- **一次 POST**（不是三次零散请求），端口路径都对：`posts.every(post => post.includes('/v1/traces'))`；
- 三个 span **同一个 traceId**，spec 里断言了 `tools[0].traceId === turns[0].traceId === models[0].traceId`
  —— 工具调用确实是那个回合里发生的，不是三条互不相干的记录；
- token 数是真数（1200 / 340），来自 backend 在 stop 时报的 usage，不是常量。

## 第一次跑为什么只有 `acp.turn`（这条很重要）

首轮 1.7 m 失败在 `tool.` 前缀计数为 0，collector 只收到一个 span。原因不在 tracing，在**采集源**：
ACP fake backend 只在被要求时才发出工具调用生命周期（`PURESCIENCE_E2E_TOOL_EVENTS`）与整回合 usage
（`PURESCIENCE_E2E_PROMPT_USAGE`）——不放这两个 seam，这个回合**本来就没有**工具调用和 token 计数。

所以修法是给 fixture 加这两个 seam，而不是给 tracing 加断言。这两个开关只影响假 backend 的行为，
被侧写的产品代码一行未改；这点在 spec 注释里写明了，免得后来者把它读成"为了过测而调参"。

## 这份记录**不**证明的事

- 没有对接真的 Jaeger / Tempo / OTel Collector 二进制：验的是 OTLP/HTTP + JSON 这条线上格式与投递，
  不是某个具体后端 UI 里能不能看到。
- 没有覆盖 exporter 的重试、丢包（`onDrop`）、批量上限、进程退出时 flush 这些路径——它们有单测
  （`otlp-exporter.test.ts`），但不是这轮的实机读数。
- 只验了一个 backend（ACP + fake fixture）。其它适配器能报多少属性是各适配器的事，
  `runtime-spans.ts:1-15` 的注释把这条边界写成了设计约束。
- 每类 span 只验"至少一条"，没有验同一回合里多个工具调用的父子结构（这一回合只有一次工具调用）。
