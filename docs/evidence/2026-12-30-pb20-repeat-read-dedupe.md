# PB-20：同参数重复读取不再重跑也不再二次注入（2026-12-30）

起点 `9e6a1dfc1`（PB-19 之后）。

## 一、现象与定位

`pb18-full-2026-12-30` 全量 17 题里，**T5 一题吃掉 3,103,636 input tokens / 217 s**（占该轮总量 4,431,459 的 70%），64 次工具调用、48 步。逐步 `steps[].inputTokens` 稳定在 63–74k，说明压缩器把上下文压在 ~240k 字符附近正常折叠——贵在**步数 × 每步重发整段 transcript**。

拆 `toolCalls`：**64 次里 7 次是同一支 `connector_pubmed_get_full_text_article`（同参数）已经答过又重跑**，288,786 / 1,295,625 结果字符（22%）是同一篇全文进了两遍。跨所有已入库 run 统计（`pb20-dup-scan.mjs`）：

```
duplicate calls across all recorded runs: 55 (728226 result chars)
would be answered with a pointer: 16 (624484 result chars)
  …pb18-full-2026-12-30 T5: 7   （另有 pb11/pb12/pb13/pb14/pb17 的 T5、pb10/pb13 的 T6 各 1）
```

运行时此前只处理了「相同调用连续失败」（第 3 次起提示，PB-3）和「紧接上一次超时」（PB-14 短路）；**成功过的同参数调用没有任何记忆**。

## 二、改动（`src/main/agent-runtime/turn-loop.ts`）

1. **`REPEAT_SUCCESS_NOTICE`（导出）+ `repeatableResults` 记录**：一次成功调用若满足 ①工具在自家 `ToolSpec` 上声明了 `reobtainable`（PB-4 起的既有契约：`fetch`、只读知识查询、挂载的连接器只读工具；`shell`/`verify`/写入类都不声明）、②结果 ≥ **4,000 字符**（低于此重发成本可忽略，实测重复调用里 39/55 都是小结果），就把 `name:canonicalJson(arguments) → { callId, text }` 记下来。
2. **命中时不再 dispatch**：下一批调用进 `dispatchConcurrently` 之前先查记录，命中就返回一条指针（`ok: true`，正文只有 ~280 字符，`meta.repeatOf` 指回原调用 id），**原文不再进 transcript**。
3. **三条收窄（都写进注释）**：
   - 只在**原文仍在 transcript 里**时用指针——`cachedSuccessResult` 逐条比对 `messages` 里的 `tool` 消息（`toolCallId` + 文本全等）；压缩器把正文换成标记后即删记录、照常重跑。
   - 任何**未声明 `reobtainable`** 的调用（写入/编辑/`shell`/notebook 单元/`verify`）一跑就 `clear()` 全部记录：写完之后早先那次读不再保证描述当前状态。
   - 每次 `run()` 开始清空；超时短路优先于成功指针。

## 三、验证

**单测**（`turn-loop-concurrency.test.ts` 新增 4 条：原有 12 条 → **16 passed**）：
- 同参数读两次 → 工具只 dispatch **1 次**；第 2 条结果含 `REPEAT_SUCCESS_NOTICE`、长度 < 500、不含原文 `D…`、`meta.repeatOf === 'c1'`；
- 中间夹 `write_doc`（非 reobtainable）→ dispatch **2 次**，两次都是原文；
- 中间被压缩器替换成 `[tool result elided by compaction]` → dispatch **2 次**，不带指针；
- 小结果（<4,000）/ 参数不同 / 工具未声明 reobtainable → 一律照常重跑，0 条指针。

**撤掉修复**（把 `cachedSuccessResult` 从批次里摘掉）→ 第 1 条用例红，恢复即绿（16 passed）。

**真模型 A/B 探针**（`pb20-probe.cjs`：真 DeepSeek `deepseek-chat` + 构建包 + 一个声明 `reobtainable` 的 `read_doc`（每次返回 4,406 字符）+ 提示「用同参数连读两次」）：

| 包 | dispatch 次数 | 两条结果 | 模型回答 |
|---|---|---|---|
| before（HEAD `9e6a1dfc1` 构建，116,687 B / `e7afb9d3…`） | **2** | 4,406 + 4,406 字符（8,812） | 「两次读取完全相同」 |
| after（当前工作树，119,202 B / `6c0c336b…`） | **1** | 4,406 + **277 字符指针**（`meta.repeatOf` 指回第一次调用） | 正确答出标记 `RIBOSWITCH-TOKEN`（仅凭第一次结果） |

**真实 T5 三连**（`pb20-t5-r1/r2/r3`，真模型、真连接器、经代理）：**10 / 10 / 10 分**，46 s / 431 s / 153 s，508,645 / 2,404,849 / 2,228,979 input tokens。
**如实记**：这三次里**一次指针都没触发**——r1 只有 18 次调用且没有重复；r2、r3 各出现 1 次同参数重复，但两次都在中间夹了 `shell`（r2：`fetch, connector_…, fetch, shell`；r3 重复的还是 271 字符的小 `fetch`），按契约本就该重跑。所以「真跑里省了多少」**没有**被这三跑证明；能证明的是机制在单测与真模型探针里按契约工作，以及按历史 40+ 个 run 回放有 16 次（624,484 字符）会命中。T5 的耗时本身 run 间方差极大（46 s ↔ 431 s），这三次分数与前几轮持平，没有退化。

**离线回放**（`pb20-dup-scan.mjs`，判据见上）：55 次重复调用 / 728,226 字符 → 16 次 / 624,484 字符会走指针；其余 39 次是小结果或被非 reobtainable 调用隔开（清单在 `bench-logs/pb20-2026-12-30/dup-scan.txt`）。

**门禁**：`npx eslint turn-loop.ts` + 测试文件 → 0 problems；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`npx vitest run src/main/agent-runtime src/main/acp` → **135 files / 1,907 passed / 3 skipped**；运行时包 **119,202 B · 14 modules · sha256 `6c0c336b2eeda8d26aa300b02fe346f7b2fde7abe9defceaf8323a7a8ed275f9`**。

## 四、边界 / 没做的

1. 只对**同一次 `run()` 内部**的记忆生效（`repeatableResults` 在 `run()` 开头清空），跨回合（`history`）重复调用不处理。
2. `fetch` 声明了 `reobtainable`，所以同一 URL 同参数重复 fetch 也会拿到指针（页面内容在这几秒内变化的情形按「读到的就是答案」处理）。
3. 压缩折叠后原文不再是原文，记录作废 → 重复调用仍会重跑；这是有意的（指针不能代替已删掉的正文）。
4. 同批（同一 assistant 消息内）并列的两次相同调用不会互相去重（记录在批次结束后才写）。
5. **仍未做**（前几轮已记）：把判分从字面正则换成结构化判据（待你拍板）；`fetch`「同一问题 ≤12 次」只有提示、无代码层预算。
