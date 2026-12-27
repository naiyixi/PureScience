# Scheduled Regression `Worker exited unexpectedly` 定因（2026-12-27）

`Scheduled Regression` 里那条 `Unhandled Error: Worker exited unexpectedly` 不是 vitest 的随机抖动，也不是 runner 掉线：**是一个测试用 `toEqual` 比较 9 MB Buffer，把 fork worker 的 2 GB V8 堆撑爆**。已在本机按 2 GB 堆复现、定位到断言、改掉。

## 现场（run `51937160755`，`workflow_dispatch`，`1ebc864a2`）

`Vitest stability (retry budget 1)` 的结论与实际通过数放在一起看很别扭：

```
Test Files  1612 passed | 39 skipped (1652)
     Tests  20086 passed | 253 skipped (20374)
    Errors  1 error
⎯ Unhandled Error: [vitest-pool]: Worker forks emitted error.
  Caused by: Error: Worker exited unexpectedly
⎯ check-flaky-tests: ✓ No unstable tests: report v1, retry budget 1, 1 unhandled error(s).
```

一条测试都没红、retry 预算一次没用，run 却失败 —— 失败来自那个没有任何测试记在它名下的 worker 崩溃。

## 日志里的凶手原话

`/tmp/ps-gate/sr-dispatch-failed.log:20805`（UTC 11:08:39，运行中段）：

```
<--- Last few GCs --->
[28461:0x140008000] 29929 ms: Mark-Compact 2048.6 (2085.4) -> 2047.3 (2084.0) MB ...
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
  ...
  10: ... Runtime_GrowArrayElements ...
```

2048 MB 是 runner 上 Node 的**默认**堆上限（不是我们配的 8 GB，那条只用在 `typecheck:node` / 构建脚本里）。

## 是哪个文件

日志里每个完成的文件都有一行 `✓/↓ <project> <path> (N tests) Xms`，解析出来 **1651 条**；`npx vitest list --filesOnly` 给出 **1652 个**文件。差集只有一个：

```
[database] src/main/artifacts/provenance-repository.test.ts
```

即那个死掉的 worker 正在跑它，结果一行都没来得及上报。

## 本机复现（`NODE_OPTIONS=--max-old-space-size=2048`）

```
$ NODE_OPTIONS=--max-old-space-size=2048 npx vitest run src/main/artifacts/provenance-repository.test.ts
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
  Tests  11 passed (46)         ← 第 12 个测试没跑完
```

`--reporter=verbose` 显示第 12 个是

> `restores an image Version larger than 8 MB from its stored file, without reading it through the caller`

单独跑它同样爆：

```
$ ... npx vitest run src/main/artifacts/provenance-repository.test.ts -t "larger than 8 MB"
FATAL ERROR: Reached heap limit ... (45 skipped)
```

## 堆是在哪一行爆的

在测试里临时插 `process.memoryUsage()` 探针（已在提交前移除）：

| 时点 | heapUsed | rss |
| --- | --- | --- |
| 造完 9 MB PNG | 33 MB | 111 MB |
| `writeAppGeneratedVersion` 返回 | 30 MB | 145 MB |
| finalize 之后 | 30 MB | 144 MB |
| `writeUserEditedVersionFromStoredContent` 返回 | 31 MB | 134 MB |
| **之后** | — | **OOM** |

也就是说产品侧（写入、落盘、SQLite、还原、sha256）全程只有 ~30 MB 堆；爆炸点在还原之后的第一句断言：

```ts
await expect(readFile(restored.version.path)).resolves.toEqual(png)   // 9 MB Buffer
```

Vitest 对 Buffer 做 `toEqual` 会逐元素建匹配树（原生栈里的 `Runtime_GrowArrayElements` 对得上），9 MB 就够把 2 GB 堆填满。

## 修复

```ts
const restoredBytes = await readFile(restored.version.path)
expect(
  restoredBytes.byteLength === png.byteLength && Buffer.compare(restoredBytes, png) === 0
).toBe(true)
```

仍是逐字节等价（先比长度再 `Buffer.compare`，线性、零分配），只是不再走 matcher 的逐元素路径。同文件里另外两处 `toEqual(png)`（746、766 行）是几百字节的小图，未改；`src/main/artifacts/repository.test.ts` 等处同理。

## 修复后读数（同一台机器、同样 2 GB 堆）

| 命令 | 结果 |
| --- | --- |
| `-t "larger than 8 MB"` | `✓ ... 325ms`，`Tests 1 passed | 45 skipped`，堆 31 MB |
| 整个文件 46 条 | `Test Files 1 passed (1)` / `Tests 46 passed (46)` / `4.93s` |

`npx eslint src/main/artifacts/provenance-repository.test.ts`：0 errors。全量回归（`NODE_OPTIONS=--max-old-space-size=2048 npx vitest run --retry=1`，与 CI 那条 lane 同一口径）读数见提交说明与本档末尾追加。

## 顺带把它和另一条失败分开

同一个 workflow 另有一个 `schedule` 触发的 run `51932991012`（同 SHA），它**不是**这个 OOM：

| job | 结论 | 原因（check-run 注解原文） |
| --- | --- | --- |
| `Vitest stability (retry budget 1)` | cancelled（10:12:25Z → 10:27:26Z，steps=0） | `The job was not acquired by Runner of type hosted even after multiple attempts` |
| `Per-turn IPC growth (leak assertion)` | cancelled（10:31:43Z → 10:46:43Z，steps=0） | 同上 |

即 macOS 托管 runner 容量不足、排队超时（见 `docs/evidence/2026-12-27-ci-macos-runner-capacity.md`），与代码无关。两条失败长得像（都读作 failure），成因完全不同。

## 没做的

- 没有把 1652 文件的完整套件在 CI 上重跑验证；本机 2 GB 堆的全量回归读数见下。

## CI 侧复测（run `52052122680`，`workflow_dispatch`，`14d21289c`）

读的是 `Vitest stability (retry budget 1)` 这一 job（id `160945402680`，`04:03:46Z` 完成，success）：

```
Test Files  1613 passed | 39 skipped (1652)
✓ No unstable tests: report v1, retry budget 1, 0 unhandled error(s).
```

修前同一条是 `1612 passed | 39 skipped (1652)` + `1 unhandled error(s)`（那一个文件的结果随 worker 一起没了）；现在是 1613 + 0 —— 全部 1652 个文件都报了结果，`Worker exited unexpectedly` 消失。

同一 run 后面两条 job 是另一个问题：`Transcript render budget` 在 `04:03:46Z → 04:18:47Z`（15 分 1 秒）`cancelled`、`Per-turn IPC growth` 在 `04:18:47Z → 04:33:48Z`（15 分 1 秒）`cancelled`，注解都是 `The job was not acquired by Runner of type hosted even after multiple attempts`（macOS 托管 runner 容量，见 `2026-12-27-ci-macos-runner-capacity.md`）；`Playwright journey stability` 从 `04:33:48Z` 起排队。这两条都没跑起来，不是测试红。

`Per-turn IPC growth` 的本机读数（同一脚本 `npm run test:e2e:perf-leak -- --workers=1`，`13ec66786` + `a5434fd1e` 的构建，`build:e2e` RC=0）：`1 passed (15.3s)`，`[ipc] leak check (broadcast acp:event): per-turn=13KB/12KB/12KB/12KB/13KB allowance=27KB`。

### 重跑一次（run `52058505379`，`workflow_dispatch`，`0d5fc81ee`）：五条 job 全绿

上一次 run 剩下的两条被容量取消的 lane，这次都拿到了机器、跑完并 success：

| job | 时间（UTC） | 结论 | 读数 |
| --- | --- | --- | --- |
| Vitest stability (retry budget 1) | 04:45:14 → 04:57:13 | success | `Test Files 1613 passed | 39 skipped (1652)`；`No unstable tests: report v1, retry budget 1, 0 unhandled error(s)` |
| Transcript render budget (deterministic counters) | 04:57:16 → 05:00:33 | success | `1 passed (30.4s)`；`[chunks] 40 turns: total=40 (1.0/turn) committed=40 | row renders per chunk: 3.00`；`[turn-cost] LayoutCount=12 RecalcStyleCount=23 LayoutDuration=3ms RecalcStyleDuration=7ms TaskDuration=98ms` |
| Per-turn IPC growth (leak assertion) | 05:00:35 → 05:03:39 | success | `1 passed (25.0s)`；`[ipc] leak check (broadcast acp:event): per-turn=13KB/12KB/12KB/13KB/13KB allowance=27KB` |
| Playwright journey stability (zero flake tolerance) | 05:03:42 → 05:08:09 | success | `6 passed (1.2m)`，`--fail-on-flaky-tests` |
| Track the result in an issue | 05:08:15 → 05:08:29 | success | `[scheduled-regression] lanes={"vitest":"success","e2e":"success","perf_leak":"success","transcript":"success"} action=close` |

整条 run `completed/success`（05:08:29Z），总耗时 23 分 23 秒，无一条 cancelled。上一次（`52052122680`）的两处 cancelled 由此确认为 runner 容量排队，与测试无关。

## 本机全量回归（同一 lane 口径：`NODE_OPTIONS=--max-old-space-size=2048 npx vitest run --retry=1`）

```
Test Files  2 failed | 1614 passed | 36 skipped (1652)
     Tests  2 failed | 20126 passed | 247 skipped (20375)
   Duration  1600.72s
```

- 日志里 `FATAL` / `heap out of memory` / `Worker exited unexpectedly` **一次都没有**（`grep -c` = 0）—— 原崩溃点消失。
- 那 2 条红都与本条无关，是本机满载下的超时：
  - `src/main/agent-framework/hermes-certification.test.ts` › `answers a prompt turn…`：`Error: initialize timed out`（244 s，retry 后仍超时）
  - `src/main/storage/ipc.test.ts` › `rejects a concurrent migrate call…`：`Test timed out in 60000ms`（121 s）
  这两个文件在 CI 的 Scheduled Regression 里是过的（`1612 passed | 39 skipped`，0 failed）；本机这次跑满了 26 分钟、并发抢 CPU，时长本身就是不稳的信号，不作为结论采信，如实记在这里。
