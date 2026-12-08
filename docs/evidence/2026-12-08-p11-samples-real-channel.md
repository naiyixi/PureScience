# P11 三类分析样例：走应用自己的 notebook 通道（2026-12-08 实机）

上一轮这条 spec 是 **skip**（`/tmp/ps-p11/...` 样例运行时不在）。这一轮把环境换成机器上真实的
`default-python` 后跑通，读数如下——**通过的是"样例真的在应用内核里跑出数"，不是"判级到 R1"**。

## 命令

```
PURESCIENCE_E2E_SAMPLE_PY=/Users/totota/.purescience/runtime/envs/default-python/bin/python \
  npx playwright test e2e/certification/analysis-samples-notebook-channel.spec.ts --reporter=list
```

```
  ✓  1 … the analysis samples run through the app’s own notebook channel, and the package carries them (4.8m)
  1 passed (4.8m)
```

## 真读数（应用内核跑出来的，不是脚本旁路）

```
[samples] bound runtime /Users/totota/.purescience/runtime/envs/default-python/bin/python3.12
[samples] descriptive: rows=150, setosa petal mean=1.462, sd=0.1737, n=50
[samples] differential-expression: significant=27/30, top=worst perimeter log2=0.7003
[samples] survival-analysis: logrank chi2=10.3267, p=0.0013111645203554897, cox c-index=0.6371 (n=227)
[samples] descriptive re-run byte-identical: 2090 bytes
```

- 三类样例（描述统计 / 差异表达 / 生存分析）各一条真数，且三份 `analysis.py` 由会话内核执行；
- 描述统计在同一内核里重跑一次，输出 **2090 bytes 逐字节一致**（"无随机种子、无时间戳"这条在应用内核上被量过）。

## 但判级是 R0，不是 R1——原因是可命名的

```
[samples] grade=R0 reached=R0 gaps=environment-capture-incomplete verdict=inconclusive evidence=app-reexecution
[samples] recipe sealed=true unsealed=(none) caveats=environment-inventory-best-effort,environment-inventory-cache-reused
[samples] lock env=default-python gaps=capture-incomplete,package-version-missing
[samples] package: 4196 bytes, mode=full, messages=4, files=1,
          notes=environment-lock-unavailable,reproduction-outputs-unavailable
[samples] package carries environment.json: false
```

即：导出的是**完整包**（mode=full），但包里 **没有 `environment.json`**，应用自己把原因写成
`environment-lock-unavailable` / `environment-capture-incomplete`，判级因此停在 **R0**（重跑证据在，
环境证据缺）。

原因是结构性的，不是这次的偶发：被绑定的解释器是**隔离实例之外**的（用户自己的
`~/.purescience/runtime/envs/default-python`），应用把它当外部解释器，会话导包这条路径没有为外部
解释器捕获锁。应用本身是有锁导出能力的（Settings → Runtimes 的 lock 导出/导入，P8 那半边），
缺口在于"导包时把外部解释器的锁也带上"这一段没接。

**所以 P11 的判据只能记成这样**：三类样例端到端真读数 ✅；`R1`（可复现分级）❌ 未达，因为案例包不带环境，
且这是产品侧缺口而非环境前置。

## 立案（不留在汇报里）

| 项 | 内容 | 下一步判据 |
| --- | --- | --- |
| P11-R1 | 会话导包为**外部解释器**捕获锁：`environment.json` 落包，`gaps` 不再是 capture-incomplete | 同一 spec 复跑读到 `grade=R1`（或更高）且 `package carries environment.json: true` |

可选的两条路（择一）：让样例环境落在实例自己的 runtime 根下当 app-managed 名字环境；或让
`sessions.exportPackage` 对外部解释器走一遍 `exportLock`（面板已有的那条实现）。
