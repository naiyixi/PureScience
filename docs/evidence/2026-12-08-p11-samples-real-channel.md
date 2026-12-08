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
| P11-R1a | `sessionPackageOwnerDeps` 补 `readEnvironment`（把会话绑定的环境锁读出来交给导包），`environment.json` 落包 | 复跑读到 `package carries environment.json: true` |
| P11-R1b | `complete` 不再因为 `cache-reused` 就判 partial：缓存来自上一轮 full-scan 且指纹稳定时算 complete，`installedInventory.source` 仍如实写 `cache-reused` | 同一会话里第二个样例捕获读到 `captureStatus=complete`，`gaps` 不含 `capture-incomplete` |
| P11-R1c | lock 的 `package-version-missing`：外部解释器的 pip 包版本要能读出来 | lock gaps 为空 |

三项都落之后，同一 spec 应读到 `grade=R1`（或更高）。在此之前 R1 不算达成，`grade=R0` 就是当前真值。
