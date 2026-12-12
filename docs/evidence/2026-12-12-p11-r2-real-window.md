# P11-R2 在真窗口里第一次取到（2026-12-12）：产出写在子目录，被判成「没有这个文件」

## 一 结论先说

`analysis-samples-notebook-channel.spec.ts` 在真窗口、真内核、`--workers=1` 下现在读到：

```
[samples] grade=R2 reached=R0,R1,R2 gaps=no-third-party-attestation verdict=reproduced evidence=app-reexecution
[samples] counts compared=1 identical=1 withinTolerance=0 mismatched=0 notCompared=0
[samples] compare descriptive.json @ p11-descriptive-stats/outputs/descriptive.json -> identical
1 passed (21.5s)
```

也就是说：**应用自己**把那次运行的配方重跑了一遍、在自己的工作目录里找到产出、逐字节比过，判定
`reproduced`。唯一还缺的级别是 R3（第三方存证），这是设计上的缺口自述，不是本轮能修的。

## 二 为什么会停在前一级：两处「两层各说各话」，先后各挡了一次

1. **没人声明比对规则**（上一阶段，`P10-余` 已修）：`verdict='reproduced'` 要求
   `request.declaredComparison` 有值，而它在全应用没有一处赋值 ⇒ 每个版本都只能 `not-compared`。
   现在由 `content_type` 派生成 text/numeric 比较，这一层不再挡路。
2. **产出只在工作目录顶层找**（本轮修的那一处）：样例把结果写进
   `p11-descriptive-stats/outputs/descriptive.json`，而 `reproducibility-replay-runner.ts` 只
   `join(workDir, 'descriptive.json')` 然后 `stat` 一次。文件明明在，报告却说
   `reproduction-file-missing` ⇒ `notCompared>0` 恒成立 ⇒ R2 对任何「把结果写进子目录」的配方结构上不可达。

第 2 条是本轮修的东西。它与 2026-12-08 那两条（`readEnvironment` 没人提供、`readReproductionOutputs`
没人提供）是同一族：**产出方和读取方对「东西在哪」各写一份**，两边都不报错，只是结论永远比实际低一级。

## 三 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/artifacts/reproducibility-replay-runner.ts` | 新增有界查找 `locateOutput`：顶层优先；否则深度 ≤ 4、条目数 ≤ 2000、跳过点目录与软链地遍历，找到唯一命中即返回相对路径；同名多处 ⇒ `ambiguous`（**不替用户挑**）；条目上限截断时也说 `ambiguous`（「搜索没找完」和「没有这个文件」不是一件事） |
| 同上 | `ReplayObservedOutput` 增 `relativePath`（只在嵌套时写，顶层省略以免每条读数多个冗余字段）；`ReplayRunResult` 增 `ambiguousOutputs`，`detail` 里具名 `found 2: a/x, b/x` |
| `src/shared/reproducibility.ts` | 不可读原因增 `ambiguous`；缺口码增 `reproduction-file-ambiguous`（映射由三元式改成分支） |
| `src/main/artifacts/reproducibility-service.ts` | 观测路径用 `relativePath`（嵌套不再被拍平）；`ambiguous` 映射成不可比原因，不再冒充 `missing` |
| `e2e/certification/analysis-samples-notebook-channel.spec.ts` | 级别从「只断言是 R0/R1/R2 之一」改成**显式断言 R2**（`reached` 逐项、`gaps` 恰为 `no-third-party-attestation`）；并把 `counts` 与逐文件 `compare` 行打进日志，供证据引用 |

## 四 读数（本机现取）

### 4.1 真窗口：同一棵树、同一个样例、只差这一处查找

| 环 | 读数 |
| --- | --- |
| 变异（把 `locateOutput` 退回只查顶层，重建 `build:e2e` 后跑同一份 spec） | `grade=R1 reached=R0,R1 gaps=bytes-match-is-not-a-re-run verdict=inconclusive`；`counts compared=0 identical=0 notCompared=1`；`compare descriptive.json @ descriptive.json -> not-compared (reproduction-file-missing)`；**spec 红**（就是本轮新加的那条 R2 断言） |
| 恢复后（同一棵树重建再跑） | `grade=R2 reached=R0,R1,R2 gaps=no-third-party-attestation verdict=reproduced`；`counts compared=1 identical=1 notCompared=0`；`compare descriptive.json @ p11-descriptive-stats/outputs/descriptive.json -> identical`；**1 passed (21.5s)** |
| 同一份 spec 的另一趟（不同 e2e 根目录） | `1 passed (22.6s)` / `1 passed (24.3s)`，三趟级别一致；`descriptive re-run byte-identical: 2090 bytes` |

同一趟里的其余读数（与级别无关，但一起取到）：`replay execution.state=completed detail=The replay exited with code 0`、
`recipe sealed=true unsealed=(none) caveats=environment-inventory-cache-reused`、`lock env=default-python gaps=(none)`、
`package: 8106 bytes, mode=full, messages=4, files=1, notes=reproduction-outputs-unavailable`。

### 4.2 单测与门禁

| 环 | 读数 |
| --- | --- |
| `reproducibility-replay-runner.test.ts` | **15 passed**（11 旧 + 4 新：嵌套命中并回读内容 / 顶层优先 / 同名不猜 / 点目录不搜） |
| `reproducibility-service.test.ts` | **24 passed**（新增 2：嵌套路径进报告 / ambiguous 说成 ambiguous） |
| `npx vitest run src/main/artifacts src/shared/reproducibility.test.ts src/shared/reproduction-grade.test.ts` | **27 files / 384 passed** |
| 变异（单测层：`locateOutput` 只查顶层） | **2 failed**（嵌套命中、同名不猜两条例用当场红）；恢复后 **39 passed** |
| `typecheck:node` / `typecheck:web` | exit 0 / exit 0 |
| `eslint --no-cache`（5 个改动文件） | 0 error / 0 warning |
| `npm run build:e2e` | exit 0 |
| `bash scripts/pre-push-checks.sh` | EXIT=0 |

## 五 边界（具名）

1. **R3 仍不可达**：`gaps` 恰为 `no-third-party-attestation` —— 别人机器上重跑一致的证词没有，属设计缺口，
   不由本轮补齐。
2. **分级仍不落库**（N16 保持 ⚠️）：本笔只让 R2 变得可达，没有给 Prisma 加列。
3. **`reexecute:true` 自身跑完即删工作目录**，所以这条路径下包的 `notes` 仍是
   `reproduction-outputs-unavailable`；包里带上重跑输出靠的是「人在窗口里选的重跑产物文件夹」（P11-R2a）。
4. **同名产出只报不猜**：`ambiguous` 是一个不可比原因，不是自动择优。搜索有界（深度 4 / 2000 条目、不跟软链），
   深于 4 层的布局会得到「搜索没找完」的 `ambiguous`，而不是「文件缺失」。
5. 真窗口读数在**本机**取得，依赖暂存的样例环境（`/tmp/ps-p11/runtime/envs/default-python`）；CI 上没有该环境时
   这条 spec 以原因具名 skip，`skip ≠ pass`。
6. 只覆盖「产出写在会话工作区子目录」这一种位置差异；配方里若记的是工作目录**之外**的文件，本轮没有取读数，
   也没有断言它的行为 —— 不作结论。
