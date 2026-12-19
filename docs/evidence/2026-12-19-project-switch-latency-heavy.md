# 重会话下的切项目 / 切会话读数（2026-12-19，接 12-11 切项目打点）

承接：`2026-12-11-project-switch-latency.md` 的「下一步」第 1、2 条——把打点扩到切会话、并用 30+ 轮
带工具卡的会话复测切项目。这一片做了这两条。

## 改了什么

1. `src/renderer/src/stores/navigation-store.ts`：`openSession` 也走 `beginSwitch('session', sessionId)`
   （原来只有 `openProject` 打点；`SwitchKind` 早就含 `'session'`）。被拒绝的目标（归档/错配）在
   `isActiveSession` 处提前返回，不留未结算的假样本。
2. `src/renderer/src/stores/navigation-store.test.ts`：加一例「切会话留下 targetId 为该会话的样本」
   （stub rAF 立即执行，与 `switch-timing.test.ts` 同法）。
3. 新 spec `e2e/certification/project-switch-latency-heavy.spec.ts`：项目 A 的会话跑 30 轮、每轮带 2 张
   工具卡（`PURESCIENCE_E2E_TOOL_EVENTS=2`、`PURESCIENCE_E2E_STREAM_CHUNKS=40`）；同项目再开第二条会话；
   B/C 与 A 走同一个默认工作目录建。切项目 9 次、切会话 8 次，读 `__psSwitchPerf` 的
   `project` / `session` 两种样本。

## 读数（本机 macOS arm64，2026-12-19 19:5x，load average ≈ 12 并不安静）

```
[latency-heavy] tool groups in transcript: 36
[latency-heavy] project switches: n=9 p50=28.6ms p95=32.9ms min=23.1ms max=32.9ms
[latency-heavy] session switches: n=8 p50=28.8ms p95=55.4ms min=27.5ms max=55.4ms
  ✓ 1 e2e/certification/project-switch-latency-heavy.spec.ts › 30-turn sessions with tool cards switch projects and sessions within the guardrail (38.6s)
  1 passed (39.3s)
```

对照 12-11 的 8 轮纯文本基线：**p50 29.7ms / p95 32.2ms**。30 轮带 36 个工具组的重会话：
**p50 28.6ms / p95 32.9ms**，两个数都在两帧（~33ms）下限附近，没有变慢。切会话 **p50 28.8ms /
p95 55.4ms**，同样贴着下限。判据与上一份同口径（n≥9 / n≥8、每条 >0、p50 < 2 s 回归护栏），全过。

## 读到的一个既有行为（不是缺陷）

30 轮时 `Deterministic reply:` 在 DOM 里只有 7 个节点——长会话的条目是虚拟化窗口（旧条目不在
DOM 里）。所以「这一轮答完了没有」不能用 `getByText(...).count()`，本 spec 改读夹具自己写的应答日志
`test-results/fake-agent.log` 的 `reply ->` 行数。上一份 8 轮 spec 的计数能过只是因为 8 落在窗口内。

## 边界 / 还没做

- **切会话之后的异步跟进**（会话 hydration、预览加载、引用/审阅拉取）仍不在打点内：打点仍是
  「点下去 → 两帧画完」。
- **打开预览**尚未打点（12-11 下一步第 1 条的后半）。
- **多框架并发**（多个框架的会话同时在跑）下的切项目读数还没取：本 spec 用的是 OpenCode 夹具；要叠加
  真框架（Hermes / DeepSeek Harness）慢回合或并发会话轮次。
- 本轮 load ≈ 12（并非安静窗口），读数仍贴下限——比安静窗口下的读数更有说服力，但不是安静窗口读数。
- 「用户说卡」从本片读数看仍不在切项目/切会话的首帧上；按 12-11 档的排期，下一步嫌疑转到长消息
  渲染（虚拟化参数）与预览加载。
