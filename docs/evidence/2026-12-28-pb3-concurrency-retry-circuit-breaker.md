# PB-3：执行引擎提速与韧性（只读并发 + 退避重试 + 空转熔断，2026-12-28）

依据：`docs/plan-2026-12-28-purebio-agent-iteration.md` §2 PB-3。基线 `v3.2.6`（承接 PB-2 `020cff373`）。

## 改了什么

| 文件 | 内容 |
|---|---|
| `src/main/agent-runtime/tool-registry.ts` | `ToolSpec.concurrencySafe?: boolean`（默认 `false`）；`ToolRegistry.concurrencySafe(name)`（未注册工具返回 `false`）。 |
| `src/main/agent-runtime/tools.ts` | 标记 `read` / `list` / `search` / `repo_map` / `fetch` 为 `concurrencySafe: true`；`write` / `edit` / `undo` / `shell` / `verify` 保持顺序执行。 |
| `src/main/acp/builtin-notebook-bridge.ts` | 新选项 `concurrencySafeNames`；`builtin-capability-bridge` 的 knowledge 桥对齐只读双查询（`knowledge_search` / `knowledge_list_sources`）。 |
| `src/main/acp/builtin-capability-bridge.ts` | 挂载的连接器工具（`connector_*`，构造上只读）与 `discover_scientific_tools` 标 `concurrencySafe: true`。 |
| `src/main/agent-runtime/turn-loop.ts` | ① **受控并发**：`MAX_TOOL_CONCURRENCY = 4`，每段「连续 `concurrencySafe` 调用」按 4 并发 `dispatch`（`dispatchConcurrently`，worker 池取原始槽位），`tool-started` / `tool-finished` 事件与 `tool` 消息一律按原始 `calls` 顺序写出；写类工具仍是单发且把并发段切开；每个 dispatch 共用同一 `CancellationToken`，批后 `throwIfCancelled`。② **空转熔断**：`applyRepeatFailureNotice` 以 `tool名 + 规范化参数(键排序)` 作签名，连续第 3 次相同「失败或空结果」在结果文本末尾追加 `REPEAT_FAILURE_NOTICE`；参数变化或成功即重置窗口。③ 处理 provider 的 `retry` delta → `provider-retry` TurnEvent。 |
| `src/main/agent-runtime/openai-provider.ts` | `stream()` 外包一层有界重试：仅对 `retryable` 且**尚未发出任何 delta** 的错误，最多 `maxRetries=3` 次、`1s/2s/4s + ≤250ms jitter`（`nextRetryDelayMs`），尊重 `Retry-After`（秒或 HTTP-date，`parseRetryAfterMs`，上限 30 s）；每次重试 yield `{kind:'retry',attempt,delayMs,reason}`；取消时 `waitForRetry` 清定时器立即 reject `cancel`。新选项 `maxRetries` / `retryBaseDelayMs`。 |
| `src/main/agent-runtime/errors.ts` / `types.ts` | `AgentRuntimeError` 增加 `retryAfterMs`；`ProviderDelta` 增 `retry`，`TurnEvent` 增 `provider-retry`。 |
| `src/main/acp/builtin-turn-runner.ts` | `provider-retry` 事件记日志（`provider retry scheduled`，含 sessionId/attempt/delayMs/reason）。 |
| `src/main/connectors/engine.ts` | 连接器 `nextDelay` 的 `Retry-After` 解析补 HTTP-date 形式（原只有数字秒），仍封顶 5 s；429/5xx 重试（`DEFAULT_RETRIES=2`）为既有逻辑未改。 |
| 新测试 | `src/main/agent-runtime/provider-retry.test.ts`（7 条：429 带 Retry-After 恢复、503 两次恢复、超 `maxRetries` 抛原错误、已发出 delta 后不重试、等待中被取消 <1.5 s 且只发 1 次请求、Retry-After 两种格式解析、指数退避+jitter 与封顶）；`src/main/agent-runtime/turn-loop-concurrency.test.ts`（8 条：4 个只读并发 `maxInFlight=4` 且耗时 < 串行（<230 ms vs 串行 240 ms）且 finished/消息顺序=c1..c4、读-写-读严格串行 `maxInFlight=1`、`concurrencySafe` 默认 false/未知 false、8 连读封顶 4 并发、取消传播、第 3 次相同失败才出提示且正则匹配、参数变化/成功重置、空结果也计数）；`engine.test.ts` 新增 429 秒/HTTP-date 重试用例（文件共 20 passed）；`openai-provider.test.ts` 原「分类 429/503/400」用例改 `maxRetries: 0` 保持快速。 |

## 门禁读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/agent-runtime src/main/connectors src/main/acp src/main/reviewer` | **251 files passed / 1 skipped（252）；3235 passed / 58 skipped（3293）** |
| `npx vitest run provider-retry.test.ts turn-loop-concurrency.test.ts` | 2 files / **15 passed** |
| `npx vitest run src/main/connectors/engine.test.ts` | 20 passed |
| `npm run typecheck:node` | rc 0（一次 TS2322：新用例 mock 类型 → `make(): typeof fetch` 修正后通过） |
| `npx eslint`（改动源文件 + 新测试） | 0 problems |
| `node scripts/build-purebio-runtime.mjs` | `out/purebio-agent/purebio-agent.cjs` **104,898 B · 14 modules · sha256 `3cefee33a9baba157d020f2cd5f21cfaab14ed6ada964620792781d0394a564c`** |
| `bash scripts/pre-push-checks.sh` | 全过（见提交） |

## 真模型读数（构建产物 + DeepSeek 实调，`/tmp/ps-gate/pb3-real-run.cjs`）

临时工作区放 `a.txt(alpha: 12)`、`b.txt(beta: 34)`、`c.txt(gamma: 56)`、`d.txt(delta: 78)`，提示「在同一轮里同时调用 read 读四个文件（四个并行工具调用）」。原始记录 `/tmp/ps-gate/pb3-real.json`：

- 模型首轮确实给出 4 个并行 `read`（`stepCalls=4`）；4 个 `tool-started` 事件同一毫秒 **at=913 ms**（同一批并发启动）；
- `tool-finished` 顺序 = `call_00…,call_01…,call_02…,call_03…`（与 calls 顺序一致）；
- 整轮到最终答复 **1539 ms**；最终文本「四个文件读到的数字分别是 a.txt 的 12、b.txt 的 34、c.txt 的 56 和 d.txt 的 78（四者之和为 180）」正确。

## 已知边界

- **连接器 `run()` 型描述符里的裸 `fetch` 仍绕过引擎退避**（`genes-enrichr.ts` / `genes-reactome.ts` / `zinc.ts` / `omics-ena.ts` / `regulation.ts` / `job-transport.ts`）；本轮只加固了公共 `ParserEngine` 层（`ctx.fetchJson/fetchText/postJson/postForm` 的 429/503 退避 + Retry-After）。这些裸 fetch 的描述符未逐个改造。
- 重试只在 provider 自己标 `retryable` 的错误上发生（408/429/5xx、流未带 finish reason 截断）；网络层 `fetch failed`（非 `AgentRuntimeError`）不重试——维持现状并已写进 provider 注释。
- 空转熔断只是**追加文本提示**，不阻止模型继续重试同一调用（按方案原文「避免无意义循环到 200 轮」的引导式熔断）。
- 真模型只验证了并发一组读数；退避重试与熔断只有单测（真 Provider 的 429 未在实调中自然触发）。
- `eslint` 未对全仓库跑；只跑了改动文件与新增测试。
