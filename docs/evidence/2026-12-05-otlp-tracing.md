# OTLP/HTTP 追踪：真进程 + 真 collector 的三类跨度读数（P14 / N23）

日期：2026-12-05
环境：macOS 27.0.1 / arm64；隔离工作树 `/tmp/ps-exec-1206`（基于 `origin/main` 的 `dc23f080b`）；
未被追踪的应用配置根 `~/.purescience-project` 一个字节没动

## 1. 结论一句话

真 `electron` 进程跑完三个流式回合，自建 OTLP/HTTP collector（仓内 `scripts/otlp-span-collector.mjs`，零依赖）
收到 **9 个跨度 / 3 条 trace**（每回合 `acp.turn` + 2 × `tool.fetch`）；后端在同一份 ACP 回合响应里报
`usage` 时，再收到 **3 个 `gen_ai.chat`**（共 12 个跨度 / 3 条 trace）。属性里没有提示词、工具参数、
工具输出、文件路径。

## 2. 怎么跑出来的

```bash
# 1) 起 collector（自己会清空输出文件，每收一批打印一行摘要）
node scripts/otlp-span-collector.mjs 4318 /tmp/ps-exec-1206/test-results/otlp-spans-model.jsonl

# 2) 真窗口、真回合：e2e fixture 后端，40 个流式分片 + 每回合 2 次工具调用
PURESCIENCE_OTLP_TRACES_URL=http://127.0.0.1:4318 \
PURESCIENCE_E2E_TOOL_EVENTS=2 \
npx playwright test e2e/perf/ipc-traffic.spec.ts
```

读数一（不报 usage 的后端，与默认 fixture 一致）：

```
received 3 span(s) {"tool":2,"turn":1} (tool.fetch, tool.fetch, acp.turn)   × 3 批
9 spans / 3 traces；turn.tools=2；工具跨度 6/6 有 parentSpanId；status 全 ok
```

读数二（后端在 ACP 回合响应里带 `usage`，形状同 claude-code）：
`PURESCIENCE_E2E_PROMPT_USAGE="1200,340"` 加进上一条命令，其余不变：

```
received 4 span(s) {"tool":2,"model":1,"turn":1} (tool.fetch, tool.fetch, gen_ai.chat, acp.turn) × 3 批
12 spans / 3 traces
```

一条 `gen_ai.chat` 的原文（collector 落盘）：

```json
{"name":"gen_ai.chat","traceId":"e685e9a0…","spanId":"7ca90300…","parentSpanId":"07162225…",
 "attributes":{"gen_ai.usage.input_tokens":1200,"gen_ai.usage.output_tokens":340,
 "gen_ai.usage.cached_tokens":0,"purescience.model.span_basis":"turn-usage"},"status":1,
 "service":"purescience-desktop"}
```

## 3. 本轮修掉的真缺陷：`purescience.turn.tools` 恒为 0

第一趟读数的 `acp.turn` 属性是 `turn.tools=0`，而同一 trace 下明明有两个工具跨度。原因是属性取的是
「回合结束时还开着的工具数」（工具一完成就从表里删了），不是「这一回合开过几个工具」。
改为 `toolCount`（只增不减），并加了断言钉住：工具完成之后读数仍然是 2。上面读数一的 `turn.tools=2`
就是修复后的现取读数。

## 3.1 连接关闭时把未结束的回合收掉

`tracker.forget(sessionId)` 原先只有用例在调，生产路径上没有接：ACP 连接一断，正在跑的回合拿不到终止事件，
那个 span 会留在内存里，直到进程退出；如果重启后的会话复用了同一个 id，它会被「新提示词取代」的规则按新的
墙钟关闭 —— 时间窗是错的。本轮把它接到连接关闭路径：`runtime-lifecycle-composition.ts` 的
`disposeSessionCapabilities` 先 `forgetRuntimeSessions(sessionIds)` 再释放能力（这是两条关闭路径共用的点），
导出的回合状态是 `ok`、状态文本 `session closed`。

## 4. 为了让模型跨度可读，做的一处夹具改动

`e2e/fixtures/fake-opencode.mjs` 增加一个默认关闭的开关 `PURESCIENCE_E2E_PROMPT_USAGE="<in>,<out>"`：
打开时在 ACP `PromptResponse` 里返回 `usage`（ACP schema 的 `Usage`，与 claude-code 的形状一致），
默认不设 ⇒ 所有既有用例行为不变。

**这是夹具提供用量，不是产品自己造的用量**：应用侧走的是生产路径（`prompt-outcome-finalizer` → `stop`
事件的 `turnUsage` → tracker → exporter → HTTP）。没有这个开关，默认 fixture 不报 usage，模型跨度一格
就只能靠单测，而单测不算实机。

## 5. 边界（如实写）

1. **模型跨度是回合窗口**，不是逐请求：ACP 只给整回合 token 总量，属性 `purescience.model.span_basis=turn-usage`
   明说这一点。
2. **不报 usage 的后端没有模型跨度**。读数一就是这种后端（默认 fixture），三个回合 0 个 `gen_ai.chat` —— 这是
   设计选择（宁缺勿造），不是丢失。
3. **没有用真模型后端（claude / codex / opencode）跑过一次**。本机没有配置可用的后端凭证，且真回合要花
   模型调用；`usage` 到达之后的那一段已由上面读数二覆盖，未覆盖的是「真后端真的会填 `usage`」这一前提
   （代码里 `toAcpTurnTokenUsage(response.usage)` 是唯一入口，claude-code 分支的用例在
   `src/main/acp/claude-turn-adapter.test.ts`）。
4. **Windows 未测**：逻辑在共用导出器与 tracker 里，本机只有 macOS。
5. 采集器不可达只丢跨度（每进程最多一行 `[telemetry] span export dropped`）；硬退出时最后一个 500 ms
   窗口可能丢。

## 6. 门禁（本轮现跑）

| 项 | 读数 |
| --- | --- |
| 定向 `vitest src/main/telemetry src/main/acp/runtime-publication-owner.test.ts` | 4 files / **30 passed** |
| 全量 `vitest run` | 见 §6.1 |
| `tsc -p tsconfig.node.json --composite false` / `…web…` | 0 / 0 |
| `eslint --no-cache`（新目录 + 发布点 + 两个 .mjs） | 0 |
| `npm run build:e2e` | EXIT=0（e2e 读数就是这棵树跑出来的） |
| `scripts/pre-push-checks.sh` | 见 §6.1 |

### 6.1 全量读数回填

| 项 | 读数 |
| --- | --- |
| 全量 `vitest run`（最终树，2026-12-05 10:40–10:49 CST） | **1588 files passed / 32 skipped；19,788 passed / 232 skipped**，EXIT=0（532.04 s） |
| `scripts/pre-push-checks.sh` | 8 段全过（EXIT=0） |

上一轮在飞的那次全量（pid 39364）在收尾时被 SIGTERM（`VITEST_EXIT=143`），日志末尾只剩一条
`capability-ledger.test.ts` 的失败。本轮复跑该文件单测 10/10 通过、全量 19,788 通过 —— 那条红是被杀的运行
留下的半截读数，不是产品缺陷；本轮没有改台账守卫的判据。
