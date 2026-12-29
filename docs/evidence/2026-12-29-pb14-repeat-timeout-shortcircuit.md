# PB-14：超时后的「相同调用」短路（2026-12-29）

起点 `4a08ca93f`（PB-13 之后）。PB-13 的证据档记了下一项候选「T5 余下的 ~23s 等待」，本轮把它定位到具体机制并修掉。

## 一、现象与定位（数据来自 PB-13 的 6 个 run）

`out/bench/runs/purebio/*/*/result.json` 的 `toolCalls[].ms` 汇总：`fetch` 累计 **975.9 s**、24 次失败，其中 **7 次是 25 s 超时（约 175 s）**；典型是 `pb13-full4` 的 T5：

| 顺序 | 调用 | 结果 | 耗时 |
|---|---|---|---|
| 1 | `fetch https://www.ebi.ac.uk/europepmc/webservices/rest/PMC8124236/fullTextXML` | TimeoutError | **25,021 ms** |
| 2 | 同上一字不差，1 秒后再次发出 | TimeoutError | **25,007 ms** |
| 3 | `fetch …/PMC6481163/fullTextXML`（同端点） | TimeoutError | 25,011 ms |

根因在 `src/main/agent-runtime/turn-loop.ts`：重复失败只在**第 3 次**相同调用时才加 `REPEAT_FAILURE_NOTICE`（`REPEAT_FAILURE_NOTICE_THRESHOLD = 3`），**第 2 次仍完整执行**；超时这种「没有任何变化」的失败，第二次只是把同一段等待再付一遍。PB-11 已经把连接器侧的全文抓取从 EBI 换成 NCBI efetch（1.2–2.6 s），但模型仍会直接对 EBI 的 `fullTextXML` 裸 `fetch`——所以修在运行时循环里，而不是再修一次连接器。

## 二、改动

1. **`src/main/agent-runtime/turn-loop.ts`**：新增「上一次调用超时」记录与短路
   - `REPEAT_TIMEOUT_NOTICE`（导出）：「not re-run — the identical call just timed out…」；
   - `isTimeoutResult()`：只认「超时」两种形态——注册表 `failure.kind === 'timeout'`（工具超自身 guard，如 shell 的 `exceeded N ms`）与失败文本里的 `timed out|timeout|exceeded N ms`（fetch 的 AbortSignal 是这种），成功结果永不算；
   - `lastTimeout` 记录**紧接着的上一次**超时调用（签名 + 原文 + failure），批量执行前先查 `cachedTimeoutResult()`：签名相同就不 dispatch，直接返回当初的失败文本 + notice；`recordTimeout()` 在每次有真实 dispatch 后重写或清除记录；`run()` 开头清空；
   - 作用域故意最窄：**参数变了、中间夹了别的调用、或换了一轮上下文」，都照常执行（见测试）。
2. **`src/main/acp/builtin-web-fetch.ts`**：超时提示里的「retry」改成「换 URL/源（API/连接器）或 shell 下载器」——相同重试已被短路，建议重试是误导。
3. **`scripts/purebio-bench.mjs`**：运行时包过期检测（以前只在 `out/purebio-agent/purebio-agent.cjs` 缺失时才重建 —— 改了 `src/main/agent-runtime` 会静默跑旧包，和 PB-11 修的 bridge 过期是同一类 bug）；bridge 监视目录补 `src/main/knowledge`。

## 三、验证

**A/B 探针**（`pb14-probe.cjs`，用真 `createPureBioAgent` + 真构建包；本地脚本化 SSE 让模型连续两次调同一个 URL，端点永不响应，fetch 超时 1,500 ms）：

| 包 | 总耗时 | 端点被请求 | 第 1 次 | 第 2 次 |
|---|---|---|---|---|
| before（HEAD `4a08ca93f` 构建，112,976 B / `84c12711…`） | 3,056 ms | 2 次 | 1,509 ms | **1,504 ms** |
| after（当前工作树，115,138 B / `c0e50efb…`） | **1,549 ms** | **1 次** | 1,511 ms | **0 ms** + `REPEAT_TIMEOUT_NOTICE` |

**单测**（`turn-loop-concurrency.test.ts` 新增 3 条，撤掉 `cachedTimeoutResult` 调用即失败）：
- 相同 URL 连续两次超时 → 工具只被 dispatch 1 次，第 2 条结果带原超时文本与 notice；
- 参数不同 / 中间有别的工具成功 → 均照常 dispatch（3 次计数）；
- 注册表 `timeout` kind（工具永不返回，`defaultTimeoutMs: 10`）同样被识别。

**门禁**：`npx vitest run src/main/agent-runtime src/main/acp` → **135 files / 1899 passed / 3 skipped**；`eslint` 0 problems（`prettier --check` 通过）；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`node scripts/build-purebio-runtime.mjs` → 115,138 B · 14 modules · sha256 `c0e50efbe0…`。

**bench**：`pb14-t5-a` T5 → **10 分 / 74 s**；过期检测实测（`touch turn-loop.ts` 后跑 T2 → 日志出现 `[bench] building purebio runtime bundle...` 并重建同一 sha）。

**全量回归**：run-id `pb14-full-2026-12-29` → **574.4 s / 1,667,680 tokens / 16 题通过 / avg 9.8**；唯一失败 **T6 6.7（`带出处链接`）**——该次答卷给了 SynBioBeta 索引里的 20 多条融资/工具并诚实说明「SyntheVita Bio 查不到」，但全文 0 个 `http`，没按题干「各给出处链接」补链接；**单题复测** `pb14-t6-recheck` → T6 **10 分**（92 s，11 个链接），属模型是否写链接的波动，不是判分或运行时问题。T5 该轮 69 s / 10 分（`pb14-t5-a` 74 s / 10 分）。

## 四、边界

- 只短路**紧接着的相同调用**且仅当上一次失败是超时；同一 URL 若在中间做了别的调用后再试，仍会执行（模型换策略后重试是合理的）。
- 超时识别有一处文本兜底（失败文本含 `timeout`）——极少数非超时失败文本若带这个词，也会被当作超时，后果只是「紧接着的相同调用被跳过并附 notice」，不改变其它行为。
- 没有改 fetch 的 20 s（应用）/25 s（bench 探针）超时本身，也没有对 EBI `fullTextXML` 做站点白/黑名单；PB-11 的 efetch 路径不变。
