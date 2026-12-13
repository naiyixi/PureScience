# P11-余 收口：三类分析样例走应用自己的 notebook 通道（2026-12-13 真窗口读数）

## 一 结论

`analysis-samples-notebook-channel.spec.ts` 在真 Electron 窗口、真 python 内核、`--workers=1` 下
**1 passed (56.3s)**，三个样例都由**应用自己的内核**跑出，数字与 P11 原先用脚本跑出的基线逐项相等：

| 样例 | 应用内核读数 | 断言 |
| --- | --- | --- |
| 描述统计 | `rows=150`、`setosa petal mean=1.462`、`sd=0.1737`、`n=50` | `dataset.rows===150`、三组各 50、mean/sd/median 逐项 |
| 差异表达 | `significant=27/30`、`top=worst perimeter`、`log2=0.7003` | 27、feature 名、log2 比 |
| 生存分析 | `logrank chi2=10.3267`、`p=0.0013111645203554897`、`cox c-index=0.6371 (n=227)` | chi2 / p / c-index 逐项 |

同趟取到的其余读数（不参与判级，但一起证明这条链是通的）：

```
[samples] bound runtime /private/tmp/ps-p11/runtime/envs/default-python/bin/python3.12
[samples] descriptive re-run byte-identical: 2090 bytes          ← 「无随机种子/无时间戳」在应用内核上实测
[samples] grade=R2 reached=R0,R1,R2 gaps=no-third-party-attestation verdict=reproduced evidence=app-reexecution
[samples] replay execution.state=completed refusal=(none) detail=The replay exited with code 0
[samples] recipe sealed=true unsealed=(none) caveats=environment-inventory-cache-reused
[samples] lock env=default-python gaps=(none)
[samples] counts compared=1 identical=1 withinTolerance=0 mismatched=0 notCompared=0
[samples] compare descriptive.json @ p11-descriptive-stats/outputs/descriptive.json -> identical
[samples] package: 7998 bytes, mode=full, messages=4, files=1
[samples] package carries environment.json: true
```

## 二 为什么这条读数和 12-04 那条不是同一件事

`docs/evidence/2026-12-04-analysis-samples-r2.md` 证明的是**判级链路**：`scripts/run-analysis-samples.mjs`
用环境里的解释器跑三个样例，再由应用判级。执行者是脚本，不是应用。

本条的每一步都走应用自己的入口：

1. 真窗口注册 staged 样例环境 → `runtime.setEnvironmentEnabled` → `notebook.bindRuntime`（与运行时条、面板同样的两次调用）；
2. 每个 `analysis.py` 由**该会话的 python 内核**执行（`notebook.execute`），产出从磁盘回读；
3. 对话里再让 agent 用 notebook MCP 工具跑同一份样例、把产出挂成 Artifact Version，应用自己判级；
4. 会话导出 full 包并回读，证明「案例包带着环境」。

也就是说，「用户打开笔记本、绑样例环境、跑分析」这条路径现在有实机证据，不再只有判级逻辑的单测。

## 三 复跑

```bash
NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e      # 必须；out/main 不是当前源码时读数无效
npx playwright test e2e/certification/analysis-samples-notebook-channel.spec.ts \
  --workers=1 --reporter=line
```

前置：`/tmp/ps-p11/runtime/envs/default-python/bin/python`（staged 样例环境，装 pandas/numpy/lifelines）。
**没有这个环境时 spec 会 skip 并打印原因** —— skip 不是 pass，本机这次是 `1 passed (56.3s)`。

## 四 已知边界（不许读成「全绿」）

- 判级停在 **R2**，`gaps=no-third-party-attestation`：R3 需要第三方存证，设计上没有这条通路。
- `package notes=reproduction-outputs-unavailable`：本趟导出时复现产物副本未随包（`carries environment.json` 为真）。
  这是导出时机造成的，与 R2 的判级读数不是一回事。
- 三个样例的断言值来自样例脚本自身的确定性（`samples/*/analysis.py` + 固定输入），不是与外部实现对照。
- 这次 `build:e2e` 本机耗时 15m33s（机器负载高），不影响读数，但复跑时要留足时间。
