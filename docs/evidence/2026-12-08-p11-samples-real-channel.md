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

原因是结构性的，不是这次的偶发。读代码定位到**两处彼此独立的缺口**（不是"外部解释器没锁"这么笼统）：

**缺口 1：锁已经存在，但永远不会进包。** `src/main/ipc.ts:4033` 组装的 `sessionPackageOwnerDeps`
里没有 `readEnvironment` 这一项，而 `src/main/session-package/service.ts:109` 只是
`await ports.readEnvironment?.(…)`——可选调用、没人提供。于是 `export.ts:203` 永远走
`notes.push('environment-lock-unavailable')` 分支。这是一条"读侧字段没有生产者"的典型形态：
面板里能导出 lock（P8 那半边），但会话导包这条路径从来没接上去。

**缺口 2：锁自己带着两个 gap。** `src/main/notebook/environment-state-tracker.ts:851-860` 把
`complete` 钉成 `inventorySource === 'full-scan'`，而一个会话里的第二次及以后的捕获都是
`cache-reused`（`prepareRun` 发现缓存 clean、指纹稳定就不再重扫）。也就是说**同一个环境跑第二个样例，
捕获就必然降级为 partial**，判级因此永远到不了 R1。缓存本身是上一轮 full-scan 写的、指纹也没变，
"复用已验证的清单"比"再扫一遍"证据不弱——这条规则把保守写成了自锁。
`package-version-missing` 则来自 lock 里存在版本未知的包（外部解释器的 pip 包），要单独看。

**所以 P11 的判据只能记成这样**：三类样例端到端真读数 ✅；`R1`（可复现分级）❌ 未达，因为案例包不带环境，
且这是产品侧缺口而非环境前置。

## 立案（不留在汇报里）

| 项 | 内容 | 下一步判据 |
| --- | --- | --- |
| ~~P11-R1a~~ | ✅ **已修（2026-12-08）** 见下 | 复跑读到 `package carries environment.json: true` |
| ~~P11-R1b~~ | ✅ **已修（2026-12-08）** `environment-state-tracker.ts` `captureCompletedRun`：已验证缓存复用算 full-scan 证据 | 复跑读数见下 |
| ~~P11-R1c~~ | ✅ **已修（2026-12-08）** `shared/environment-lock.ts`：内核加载的模块不算"版本未知的包" | 复跑读数见下 |

## R1b / R1c 修完后的实机复跑（2026-12-08）

```
npx playwright test e2e/certification/analysis-samples-notebook-channel.spec.ts
[samples] descriptive: rows=150, setosa petal mean=1.462, sd=0.1737, n=50
[samples] differential-expression: significant=27/30, top=worst perimeter log2=0.7003
[samples] survival-analysis: logrank chi2=10.3267, p=0.0013111645203554897, cox c-index=0.6371 (n=227)
[samples] descriptive re-run byte-identical: 2090 bytes
[samples] grade=R1 reached=R0,R1 gaps=re-execution-failed verdict=inconclusive evidence=app-reexecution
[samples] recipe sealed=true unsealed=(none) caveats=environment-inventory-cache-reused
[samples] lock env=default-python gaps=(none)
[samples] package carries environment.json: false
  1 passed (4.4m)
```

- **`grade=R0` → `grade=R1`**，`lock gaps=(none)`：R1 判据达成；
- 剩下的 `re-execution-failed` 是 **R2 的门槛**（应用自己隔离重跑没有复现出同一结果），如实记录，不掩盖；
- `caveats=environment-inventory-cache-reused` 仍在：复用了已验证清单这件事实照样写在记录里；
- `package carries environment.json: false` **仍未修**（R1a）。

### 两处代码改动（带单测）

1. `src/main/notebook/environment-state-tracker.ts` `captureCompletedRun`：`complete` 原先要求
   `inventorySource === 'full-scan'`，导致同一会话里第二个捕获必然 partial。现在改为
   `inventorySource === 'full-scan' || inventoryReusedFromVerifiedCache`，并新增
   `inventoryBackedByFullScan` 同时决定 `validation` 与 `inventory-cache-best-effort` 警告；
   `installedInventory.source` 仍如实写 `cache-reused`（复用这件事不隐藏）。
   单测 `environment-state-tracker.test.ts` 的"reuses immutable installed inventory…"随之从
   `complete:false/partial/best-effort` 改为 `complete:true/full-scan`，并保留"环境在运行中变化 ⇒
   强制重扫 + partial"那条（没有放宽成谁都算完整）。
2. `src/shared/environment-lock.ts` `buildEnvironmentLock`：可安装候选 = 有版本，或由**已安装清单扫描**
   （`python-importlib-metadata` / `r-installed-packages`）报出来的条目；内核加载的模块
   （`python-kernel-modules` / `r-session-info`，无版本）不再制造 `package-version-missing`。

   **这条改动第一版差点写成假修**：`ReproducibilityRecipeEnvironment.packages` 的类型里没有
   `evidenceSources`，配方映射时把它们丢掉了，于是"区分模块与包"的依据在锁里根本不存在——那样一来
   任何无版本条目都会被当成模块，缺口永远不再报，等于把缺口删了。`tsc` 立刻报错（`TS2353`）才露出来。
   改成：`ReproducibilityRecipeEnvironment.packages` 补可选 `evidenceSources`，`reproducibility.ts`
   映射时透传；旧记录（没有这个字段）按"不知道来源"处理，**继续报缺口**，只有明确写着"只被内核模块列表
   见过"的条目才不算包。三条单测分别锁住：模块不算缺口 / 清单也见过的照旧算 / 老记录照旧算。

最终实机复跑（改全之后，`build:e2e` 重建）：

```
[samples] grade=R1 reached=R0,R1 gaps=re-execution-failed verdict=inconclusive evidence=app-reexecution
[samples] recipe sealed=true unsealed=(none) caveats=environment-inventory-cache-reused
[samples] lock env=default-python gaps=(none)
[samples] package carries environment.json: false
  1 passed (5.1m)
```

即：缺口消失不是因为看不见，而是因为那些无版本条目确实只是内核加载过的模块。

## R1a：环境锁进包（同样是"两层都没接"，不是一层）

第一版只在 `ipc.ts` 的 `sessionPackageOwnerDeps` 里加了 `readEnvironment`，实机复跑**仍然**
`environment-lock-unavailable`。原因：`SessionPackageOwnerDeps` 这个类型里本来就没有这个字段，而
`owner.ts` 拼 `ports` 时也从不转发它——`ipc` 多给的那个键被当作无关属性丢掉了（对象字面量赋给未标注
的变量，TS 的 excess-property 检查不触发，所以编译期也不报）。**同一个"读侧字段没有生产者"在配方层和
owner 层各出现了一次。**

改动：
1. `session-package/owner.ts`：`SessionPackageOwnerDeps` 增加 `readEnvironment?`，并在拼 `ports` 时
   `...(deps.readEnvironment ? { readEnvironment: () => deps.readEnvironment!(fileRequest) } : {})`；
2. `ipc.ts`：提供真实生产者——读会话文档里**最近的、带 artifactId/versionId 的工件版本**，取它的
   provenance 重建 sealed recipe，再用 `buildEnvironmentLock` 建成锁；返回体在锁上附
   `producedBy: { artifactId, versionId, versionNumber }`，让接收方知道这份环境是从哪个版本来的。
   会话还没有可指的版本时返回 `undefined`，包照旧记 `environment-lock-unavailable` —— 不编一个环境。
3. spec 收紧：从"有就带、没有就要有 note"改成 **必须带**，并读归档文件本身
   （`archiveBytes.includes('environment.json')`，zip 中央目录里就是明文），不再只看 note。

实机：
```
[samples] grade=R1 reached=R0,R1 gaps=re-execution-failed verdict=inconclusive evidence=app-reexecution
[samples] lock env=default-python gaps=(none)
[samples] package: 7845 bytes, mode=full, messages=4, files=1, notes=reproduction-outputs-unavailable
[samples] package carries environment.json: true
  1 passed (4.9m)
```
包体积 4081 → **7845 字节**（锁真的进去了），note 只剩 `reproduction-outputs-unavailable`。

## 还剩的同族缺口（下一个）

`reproduction-outputs-unavailable`：`SessionPackagePorts.readReproductionOutputs` 同样没人提供
（owner 与 ipc 两层），所以包里不含重跑输出。它和 R2 的证据是同一批材料，单独立案，不混进 R1a。

回归：`vitest run src/main/notebook src/main/artifacts src/shared/environment-lock.test.ts src/shared/reproduction-grade.test.ts`
→ **1908+ 通过**（notebook 全量 129 文件 / 1908 用例）。
