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

## 五 收口（2026-12-11）：真入口接上，两条真窗口读数到手

上节那三步判据逐条落地，读数在同一棵树（`origin/main` = `0e2e54459`）上现取。

| 判据 | 落点 | 读数 |
| --- | --- | --- |
| ① 真入口：版本页「比对声明」 | `ArtifactReplaySection.tsx`：`exact bytes / text / numbers` 三档 + 相对/绝对两个输入 + 「选择重跑产物文件夹…」；数值档两个都空时界面明说「没声明」 | 九语种键 `ws.grade.comparison.*`（11 键），zh / zh-Hant 值均不等于 en；`src/renderer/src/i18n` **62 passed** |
| ② 声明经 IPC 进 `declaredComparison` | `artifacts:check-reproduction` 先过 `sanitizeDeclaredComparison()`（`src/shared/reproducibility.ts`）：模式只认 `text`/`numeric`，容忍度必须有限且 ≥ 0，形状不对**具名拒绝**（`mode-unknown` / `tolerance-negative` / `tolerance-not-finite`），不降级成「没声明」 | `src/main/artifacts/ipc.test.ts` 新增 3 例（声明透传 + 目录展开 / 形状拒绝 / 超量拒绝）；该文件 **39 passed** |
| ③ 两条真窗口读数 | `e2e/certification/artifact-numeric-tolerance.spec.ts`（新） | **1 passed (13.1s)**：数值档 + 相对 `0.000001` → 该行 `data-outcome="within-tolerance"`、写 `within tolerance`、`largest deviation at #3`；把相对改成 `0` 再点 → `data-outcome="content-mismatch"` + 同一处偏差 |

**同一份产物、同一处差别，两次结局**：这条 spec 的「重跑产物」是测试自己在磁盘上写的同一个文件名，只有一个数从
`48.0000000` 移到 `47.9999999`（**同字节长度**，否则先被尺寸护栏判成 `size mismatched`、容差根本没机会参与）。
相对 1e-6 时差 1e-7 在容差内，0 时就是 `content-mismatch` —— 结论来自声明，不是文件「差不多」。

**变异自证**：删掉渲染层把 `declaredComparison` 放进请求的那一行 ⇒ 同一 spec **2.2 分钟红**在第一条断言
（`unexpected value "content-mismatch"`；没有声明时服务按内容类型推 `text`）⇒ 这条守卫不是空转。还原后 **10.6s 绿**。

**门禁**：`typecheck:node` / `typecheck:web` **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`）；
三套定向 vitest **78 passed**；i18n 六套 **62 passed**；`eslint --no-cache` 全部改动文件 **0 problem**
（先 `prettier --write`，50 条折行 warning 清零）；`build:e2e` ✓。

**边界（具名）**：

1. **产物由测试自己写，不是应用重跑出来的**：这条读数证明的是「声明 + 人选目录 + 主进程列举 → 数值比对 → 结局词」
   这一段；「应用自己重跑再比数值」走的是 `reexecute:true` + `captureContent` 那条分支，本机没有已装 python 运行时，
   本 spec 不覆盖它（那条分支由 `artifact-replay.spec.ts` 的字节比对覆盖，数值半边仍无真窗口读数）。
2. **文件夹由原生对话框选，测试把对话框换成了 stub**（`stubOpenDirectory`，与既有 `stubSaveDialog` 同一道缝）：
   窗口按钮、IPC、主进程列举、比对全是真的，只有「人点对话框」这一步被替换。
3. **法语的 `relative` 与英文同形**（形容词阴性形式本就如此），已登记进 `LATIN_COGNATES`，不是漏翻。
