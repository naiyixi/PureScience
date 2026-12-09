# P11-R2：`re-execution-failed` 到底是什么（2026-12-08）

## 之前的状况

台账只写着 `gaps=re-execution-failed`，没人能说这是产品行为还是 spec 缺陷。原因是取证日志自己读错了层级：

- 判级读的是 `report.replay.execution.state`（`shared/reproduction-grade.ts` 的 `reexecutionOf`）；
- 而 spec 打印的是 `report.replay.state / .refusal / .detail` —— 这三个字段**在报告里根本不存在**。

所以日志长期显示 `state=(none) refusal=(none) detail=(none)`，看起来像「没重跑」，判级却说「重跑失败」，
两条读数互相矛盾，谁也没法下结论。

## 修了两处

1. **spec 打印到正确层级**（`e2e/certification/analysis-samples-notebook-channel.spec.ts`）：
   改读 `report.replay.execution.{state,refusal,detail}`。
2. **产品侧：失败原因不再只剩退出码**（`src/main/artifacts/reproducibility-replay-runner.ts`）：
   `detail` 原本恒为 `The replay exited with code N.`，而 stderr 其实就在同一份返回值里（`stderrTail`），
   从没进过那句话。现在会带上 stderr 的最后一行（截到 240 字符；stderr 为空就保持为空，不粉饰）。

## 真窗口读数（改全之后，`build:e2e` 重建，3.9m，1 passed）

```
[samples] grade=R1 reached=R0,R1 gaps=re-execution-failed verdict=inconclusive evidence=app-reexecution
[samples] replay execution.state=failed refusal=(none)
          detail=The replay exited with code 1. The run said: ModuleNotFoundError: No module named 'pandas'
```

三条样例的分析读数与上一轮逐字一致（`rows=150, petal mean=1.462, sd=0.1737`；`significant=27/30`；
`logrank chi2=10.3267, p=0.00131, c-index=0.6371`），`descriptive re-run byte-identical: 2090 bytes`。

## 判定

**这是产品行为，不是 spec 缺陷**：应用真的做了隔离重跑，重跑真的因 `No module named 'pandas'` 退出 1，
所以 R2 门槛没有达成，台账继续如实留缺。

## 由此暴露的新问题（下一步，未修）

同一份报告里还写着 `lock env=default-python gaps=(none)`：环境锁自称没有缺口，而锁定的环境里跑起来
**没有 pandas**。这两句话不可能同时为真，可能是：

- 重跑用的解释器不是锁里记的那个（隔离重跑绕过了锁定的环境）—— 那是产品缺陷；
- 或者锁只记了环境名、没记这个环境里实际装了什么 —— 那是环境锁的保真度缺口，`gaps=(none)` 报早了。

定案方法：读 `replayEnvironment()` 与 `environmentLock` 的生成两端，看「锁里记的解释器」和「重跑实际用的解释器」
是不是同一个；不是同一个就是前者，是同一个但没有 pandas 就是后者。这一条已写进 audit 待办。

## 后续：`No module named 'pandas'` 的根因是**取证环境**，不是产品（2026-12-08 收尾）

按上面「定案方法」读了两端：

- 重跑的解释器由 `resolveReplayInterpreter({ dataRoot, kernelKind, environmentName })` 算：
  `runtimeRoot(dataRoot)/envs/<name>/bin/python`（`runtimeRoot = join(storageRoot,'runtime')`，macOS 上
  `envDirectoryName` 就是原始名字）。
- **`dataRoot` ≠ `storageRoot`**：本会话的笔记目录在 `<storage>/PureScience-DEV/notebooks/...`，也就是真实
  data root 是 `<storage>/PureScience-DEV`。而这条 lane 里内核被显式绑到 `~/.purescience/runtime/envs/default-python/bin/python`
  （应用根之外），重跑则老老实实读了应用自己的（空的）`default-python`。

于是「锁说 gaps=(none) 却没有 pandas」不是矛盾，是**取证搭建**的问题：内核与重跑用了两个不同的解释器，
重跑那一侧本来就没有 pandas。真机上用户只有一个装好的环境，不会出现这种错配。

### 修法（只改 spec，不改产品）

在 onboarding 之后（provisioning 拥有 `runtime/envs`，之前放会被覆盖）把**两个 root** 的
`runtime/envs/default-python` 都指向内核用的那个真环境：
`<storage>/runtime/...` 与 `<storage>/PureScience-DEV/runtime/...`。

### 读数（重跑 20.5s，1 passed）

```
[samples] replay env seeded: …/storage/runtime/envs/default-python -> ~/.purescience/runtime/envs/default-python
[samples] replay env seeded: …/storage/PureScience-DEV/runtime/envs/default-python -> 同上
[samples] descriptive: rows=150, petal mean=1.462, sd=0.1737, n=50
[samples] differential-expression: significant=27/30 …
[samples] survival-analysis: logrank chi2=10.3267, p=0.00131, c-index=0.6371
[samples] grade=R1 reached=R0,R1 gaps=bytes-match-is-not-a-re-run verdict=inconclusive evidence=app-reexecution
[samples] replay execution.state=completed refusal=(none) detail=The replay exited with code 0
```

**`re-execution-failed` 消失了**：应用自己的隔离重跑真的跑通（`exit 0`）。现在留下的缺口叫
`bytes-match-is-not-a-re-run` —— 一个自我解释的码：spec 自己那次「逐字节一致」的重跑不被当作 R2 的证据。
这一格与「重跑能不能成」是两件事，尚未判定，留作下一项。

## 教训（值得写进任何「真机取证」的做法里）

一条认证 lane 如果**内核与重跑读的不是同一个解释器**，它测到的是取证搭建的分歧，不是产品行为。
这次的表现形式极像产品缺陷（锁说没缺口、跑起来缺 pandas），实际是 `dataRoot` 与 `storageRoot` 两个根的区别。
