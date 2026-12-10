# P10 复核：比对引擎与界面都在，缺的是「谁来声明数值容差」

日期：2026-12-10（执行器，`origin/main` = `9867f54c9` + `e365db669`）
方式：读代码取通路（`grep` 生产者），不跑单测当读数。

## 一 已在的部分（都能指到文件）

| 层 | 落点 | 事实 |
| --- | --- | --- |
| 引擎 | `src/shared/reproduction-comparator.ts` | 三种模式 `bytes / text / numeric`；四种结论 `identical / within-tolerance / different / not-comparable`；没声明容差就 `not-comparable('tolerance-not-declared')`；遇到非数字 token 也 `not-comparable` 并给位置 |
| 服务端接线 | `src/main/artifacts/reproducibility-service.ts` | `declaredComparison` 缺省时按记录内容类型推导（`declaredComparisonFromContentType`，`eb44e2bfa`），只推 `text` |
| 界面 | `src/renderer/src/pages/workspace/ArtifactReplaySection.tsx` | 展示 `comparison.outcome`、`maxDeviation{index,expected,observed,delta}`；`within-tolerance` 与 `identical` 用不同词（`ws.grade.files.within`） |
| 单测 | `src/shared/reproduction-comparator.test.ts`、`reproducibility-service.test.ts` | 覆盖容差内外、缺声明、非数字 token、PNG 不造比对 |

## 二 缺的部分（本轮的结论）

`declaredComparison` 的**唯一生产者**是 `declaredComparisonFromContentType`（`reproducibility-service.ts:176`），
它只产出 `{ mode: 'text' }`。`numeric` 分支要求 `tolerance{relative,absolute}`，而：

- `src/renderer` 零引用 `declaredComparison`（`grep -rn declaredComparison src/renderer` 无命中）；
- 没有任何 IPC/对话框让人为某个版本声明容差；
- 于是 `numeric` 模式在产品里**不可达**，队列 P10 判据里的「容差内/外的判定各有实机样例」当前拿不到 ——
  不是没跑，是没有入口可以跑。

## 三 所以 P10 不判 ✅

判据原话是「差异出报告，容差内/外的判定各有实机样例」。前一半成立（引擎 + 报告面 + 文本类自动比对），
后一半缺一条生产通路。已把这条写成队列档 §6 的具名余项（P10-余），下一步判据：

1. 一个真入口（版本页上的「比对声明」：模式 + 相对/绝对容差，九语种）；
2. 声明经 IPC 进 `ArtifactReproducibilityCheckRequest.declaredComparison`；
3. 真窗口两条读数：容差内 → `within-tolerance` 且报告写「差别在声明的容差内」；容差外 → `different` 且给出
   `maxDeviation`；两条都要有截图/日志可回读。

## 四 边界

`session-replay-steps.spec.ts`（19.0s）验的是**步骤回放**，不是输出比对；把两者混为一谈会得到一个假的 ✅，
所以本档不引用它来支撑 P10。
