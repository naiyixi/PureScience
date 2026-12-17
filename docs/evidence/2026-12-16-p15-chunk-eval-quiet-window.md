# P15 / N24 最后一格读数：主进程 chunk 求值 ≤350 ms（安静窗口，2026-12-16）

波 C（3.2.2「工作台面」）的 P15 判据三项里，前两项（启动闭包字节、长任务与 DOM 上限）12-09 已有读数；
只剩「主进程 chunk 求值 ≤350 ms」拿不到可用数（当时 load 7.6–14，读 800–1404 ms）。

## 读数

```
$ sysctl -n vm.loadavg
{ 2.13 3.86 8.00 }
$ PAIRS=4 bash scripts/perf/ab-chunk-eval.sh
chunk=ipc-B3mxLfqG.js size=5512003
warming cache…
pair1 cold=500 warm=282
pair2 cold=497 warm=288
pair3 cold=495 warm=288
pair4 cold=484 warm=290
$ sysctl -n vm.loadavg
{ 3.08 4.03 8.03 }
```

| 项 | 读数 | 判据 | 结论 |
| --- | --- | --- | --- |
| warm chunk 求值（四对） | 282 / 288 / 288 / 290 ms（max 290） | ≤350 ms | ✅ 过 |
| 测前 loadavg（1m） | 2.13（基线当时 load 2.3） | — | 与基线同期工况可比 |
| 测后 loadavg（1m） | 3.08 | — | 测量期间没有额外负载进来看 |
| chunk | `ipc-B3mxLfqG.js`，5,512,003 B | — | 与 12-09 同一 chunk 名 |

四对一致（极差 8 ms），cold 484–500 ms 与 12-09（517 量级）同量级。

## 此前为什么读不到

- 13:35（load 15.60）与 12:46（load 15.96）两次试测：warm 571–1385 ms，全部是负载污染，**不判通过也不判回归**；
- 40 分钟 + 3 小时两个看护只在 **14:41:45 首次**出现 load1 ≤3.5 且 load5 ≤4.0，才跑出上表；
- 负载来源（会话内读数）：Finder 65%、WindowServer 42%、Hermes 渲染进程 40%、`ms-playwright/chromium_headless_shell` 36–41%（已 kill 两个 pid 24532/42080）、`/Applications/PureScience.app` 24%。

## 判据三项到此齐

1. 启动闭包字节单向下降：17,665,205 ≤ 17,784,106（`docs/evidence/2026-12-09-p15-remeasure.md`，`startup-closure.mjs --check` exit 0）
2. **主进程 chunk 求值 ≤350 ms：282–290 ms @ load 2.13（本档）**
3. 长任务数与 DOM 节点上限：`smoothness.spec.ts` 1 passed（滚动最长 0 ms / p50 18 ms、重会话 IPC p95 1 ms，同日档）

→ N24 由 `partial` 改 `verified`，限制表移出 N24（13 → 12 条：9 未变 · 3 收窄 · 0 已修）。
