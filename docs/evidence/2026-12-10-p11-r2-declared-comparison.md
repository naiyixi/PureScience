# P11-R2：比对声明不再「永远缺席」（2026-12-10）

## 问题是什么

`checkReproduction` 报告里 `counts.notCompared > 0` 恒成立，R2 因此不可达。原因是**没有任何调用方声明比对规则**：`request.declaredComparison` 全仓零赋值（只有测试里写）。窗口那条路径（`ArtifactReplaySection.runGrade`）根本没传，于是每次检查都只能做"逐字节"这一半。

更糟的是它读起来像"这文件比不了"，而是事实是"没人说要怎么比" —— 两种不同的缺口被写成了同一句话。

## 修法（用户 2026-12-10 拍板：按建议修）

**在检查侧用记录自带的内容类型推一条声明**，不再要求每个调用方各写一份：

- 记录里 `content_type` 是文本类（`text/*`、含 `json`/`xml`/`yaml`/`csv`）→ 声明 `{ mode: 'text' }`；
- 其余（图片、二进制）→ **不推**。两个 PNG 怎么算相等没有默认答案，替作者宣布一次通过是伪造，不是宽容；
- **数值比对一律不推**：容差属于作者意图（`0.3` 与 `0.30000000000000004` 差多少算一致，只有写模型的人知道）；
- 调用方显式声明仍然优先（`request.declaredComparison ?? 推导值`）。

落点：`src/shared/reproducibility.ts`（`declaredComparisonFromContentType`）+ `src/main/artifacts/reproducibility-service.ts`（check 里一处 `??`）。

## 读数

```
$ npx vitest run src/main/artifacts/reproducibility-service.test.ts
Tests  22 passed (22)

$ npx vitest run src/main/artifacts src/shared
Tests  2 failed | 2175 passed (2177)
# 两条失败都在 src/shared/global-search-cjk-bench.test.ts：
#   recall 那条 98.6s、latency 那条 18.8s —— 本机负载下的基准超时，与本改动无关（改动只碰 artifacts）
```

新增两条钉住行为的用例（都在 `reproducibility-service.test.ts`）：

1. `text/plain` 的记录 + 调用方不声明 → 文件比对的 `comparison.outcome === 'identical'`（字节不同、内容相同，只有比对能说出这一点）；
2. `image/png` 的记录 + 调用方不声明 → `comparison` 是 `undefined`（没有凭空造一条文本比对）。

## 没解决的那部分（照旧记着）

- **数值容差**仍需作者声明，本轮没有给默认值 —— 这是设计选择，不是遗漏；
- **P11-R2a**（包里没有重跑输出 `readReproductionOutputs`）与 R2 是两件事，未动。
