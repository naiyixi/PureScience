# P2 / P3 核实：两项都早已实现，本轮零代码改动收口（2026-12-08）

我为这两项各写过一版实现（P3 已回退，见 `2026-12-08-p3-already-implemented.md`），因为按计划字面去
`grep src/main` 找不到对应代码就当成未做。实际上机制都在**别的层**——这一条比实现本身更值得记下来。

## P2 ACP 转录分片合并 —— 已实现，真窗口已验证

实现位置：`src/renderer/src/lib/acp/stream-segments.ts`（`createAssistantSegmentTracker`）+
`workspace-events.ts` 的 `resolveAssistantStreamId`：带 `messageId` 的适配器用自己的分段，
不带的（hermes / deepseek-harness）走分段跟踪器，一个助手段落一条流。

真窗口读数（`npx playwright test e2e/certification/transcript-coalescing.spec.ts`）：

```
[coalescing] live     lengths=[53,397] wholeReplyMessages=1 fragments=0 medianLength=225
[coalescing] restored lengths=[53,397] wholeReplyMessages=1 fragments=0 medianLength=225
  ✓ 1 passed (19.4s)
```

判据「同一回合的消息中位长度 ≥60 字符」→ **225 字符**；分片数 0；重启后一模一样（落库不是内存态）。

## P3 失败活动自述原因 —— 已实现，真窗口已验证

见另一份证据。读数：行写 `write_file`、Output 写
`The agent reported this call as failed without any output (write_file).`、重启后逐字还在，1 passed。

## 为什么我一开始判成「未做」

我 `grep fragment` 在 `src/main/acp` 里找合并逻辑，命中为零就下了结论；实际合并在渲染层的
`lib/acp/`，而兜底原因在 `src/main/acp/runtime-events.ts`。两处都不在我 grep 的范围内。

**规矩**：判断一项能力有没有，要同时看 `src/main`、`src/renderer/src/lib`、`src/renderer/src/stores`
与 `e2e/certification/`，四个地方都空才叫未做。台账与计划只反映"上一次核对时的认知"，不是事实源。
