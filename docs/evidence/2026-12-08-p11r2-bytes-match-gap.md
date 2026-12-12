# `bytes-match-is-not-a-re-run` 的来源：没有任何路径声明要比对什么（2026-12-08）

> **后续（2026-12-12）**：本文描述的两个缺口都已收口 —— 声明由 `content_type` 派生（`P10-余`），
> 产出位置由有界查找（子目录也能找到）。真窗口已读到 `grade=R2 … verdict=reproduced`，见
> `docs/evidence/2026-12-12-p11-r2-real-window.md`。本文保留为定因记录；别再按它判「R2 不可达」。

P11-R2 的第二个缺口。上一格（`re-execution-failed`）已收口：隔离重跑真的跑到 `exit 0`。这一格是判级说
「重跑跑完了，但字节对得上不算重跑一致」。

## 判级链

```
shared/reproduction-grade.ts
  r2Gaps: facts.reexecution === 'completed' → facts.verdict === 'reproduced' ? [] : ['bytes-match-is-not-a-re-run']

shared/reproducibility.ts (verdict)
  counts.mismatched > 0   → not-reproduced
  counts.notCompared > 0  → inconclusive      ← 我们这里
  counts.withinTolerance  → 不复现（但标注在容差内）
  其余                    → reproduced
```

## 为什么 `notCompared > 0`

内容比对**只在有人声明了比对规则时才做**：

- `main/ipc.ts:2454` `readContent: request.declaredComparison !== undefined`
- `main/artifacts/reproducibility-service.ts:190` `captureContent: request.declaredComparison !== undefined`

而 `request.declaredComparison` 在**整个应用里没有任何一处赋值**。非测试代码中提到它的只有三个文件，且全是读：

```
7  src/main/artifacts/reproducibility-service.ts   （7 处，全是读）
1  src/shared/reproducibility.ts                   （类型定义）
1  src/main/ipc.ts                                 （读，决定要不要读内容）
```

renderer / preload **零引用**（`grep -rn declaredComparison src/preload* src/renderer` 无输出）。

## 结论

**R2 在已发布的应用里结构上不可达**：任何用户、任何包，都不会有内容比对，因此 `counts.notCompared > 0`
恒成立，`verdict` 只能落在 `not-reproduced` 或 `inconclusive`，`r2Gaps` 于是永远返回
`bytes-match-is-not-a-re-run`。引擎能力是有的（`reproduction-real-run.integration.test.ts` 用真实的
`declaredComparison: { mode:'numeric', tolerance:{relative:1e-5} }` 跑通过），缺的是**生产端到判级端的声明通路**。

同时这条 gap 码本身在撒谎：它说「字节相同不算重跑」，真实原因是「没人说过要比对什么」。用户看到这句话
没有任何可操作性。

## 三条可选修法（需要拍板，未动手）

1. **从封存配方里派生**（最彻底）：包/配方在校验时自带 `declaredComparison`，判级直接读，用户不必操作；
2. **界面上让人声明**：复现检查里加「这些产出按什么规则比对」，然后重跑；
3. **先改话**（最小、最快）：`facts` 带上 `comparisonDeclared`，未声明时出新的 gap 码
   `no-declared-comparison`（9 语种文案 + 单测），让界面说人话；1/2 另立版本。

我的判断：3 应该做（现在的文案把责任推给了证据），1 才是真正让 R2 可达的那条；2 与 1 可以并存。
这一格不动手，因为它是产品决策而不是取证问题。
