# 定时回归车道的 vitest 作业连红四天：不是不稳定测试，是 Node 默认 2 GB 堆装不下整份套件

日期：2026-12-25（CST） · 基线 `b0de11c65` · 车道 `.github/workflows/scheduled-regression.yml`

## 一 读数（四趟，逐趟现取）

| run | 日期 | Test Files | Tests | 未处理错误 | 逐字 |
| --- | --- | --- | --- | --- | --- |
| `50783430540` | 12-21 | 1627 passed / 38 skipped | — | 1 | `Reached heap limit` + `Worker exited unexpectedly` |
| `51033329118` | 12-22 | 1628 passed / 38 skipped | — | 1 | 同上 |
| `51307574213` | 12-23 | 1611 passed / 39 skipped | — | 1 | 同上 |
| `51566661647` | 12-24 | 1612 passed / 39 skipped (1652) | **20074 passed** / 253 skipped (20362) | 1 | 同上 |

`51566661647` 的 vitest 作业（10:34:15→10:47:08Z）日志逐字：

```
[24285:0x140008000]    38206 ms: Mark-Compact 2048.6 (2085.1) -> 2047.3 (2083.8) MB, pooled: 0 MB, ...
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
...
 Test Files  1612 passed | 39 skipped (1652)
      Tests  20074 passed | 253 skipped (20362)
     Errors  1 error
...
Caused by: Error: Worker exited unexpectedly
```

同一步末尾的判词步骤仍是绿的：

```
node scripts/ci/check-flaky-tests.mjs flaky-tests.json
✓ No unstable tests: report v1, retry budget 1, 1 unhandled error(s).
```

失败来自套件步自己的退出码 1（"The suite run failed; see the log above."），**不是**一条靠重试才过的用例——
这条车道存在的理由（抓「只有重试才过」的用例）在四趟里都没给出任何一条。

## 二 定因：同一条套件，两条车道给了两个堆上限

- `build.yml` 的 `verify` 作业（同一个完整 vitest 套件 + typecheck + package）在作业级 `env` 里写着
  `NODE_OPTIONS: --max-old-space-size=4096`，注释写明就是为了 "Hosted runners give a Node process about
  a 2 GB V8 heap by default" 这件事（10-02 的 `typecheck:node` 同类红）。
- `scheduled-regression.yml` 的 `vitest_stability` 作业**没有**这个 `env`：跑在 Node 默认堆上。
  日志里 `2048.6 → 2047.3 MB` 那两行就是默认上限本身。
- 旁证（同一提交 `83a70f476`）：`Nightly` `51513285532` success、`Windows Full Test` `51513285508` success——
  同一个套件在 Verification 车道（4096）里是绿的。

⇒ 四天连红的形状是「跑完了、全过、一个 worker 撑爆 2 GB 堆」，读起来像不稳定的套件，但它不是；
改的是车道的天花板，不是测试。

## 三 修法

| 文件 | 改动 |
| --- | --- |
| `.github/workflows/scheduled-regression.yml` | `vitest_stability` 作业级 `env: NODE_OPTIONS: --max-old-space-size=4096`（与 `verify` 同一个数，注释写明四天的读数与「同一条套件两个上限」的原因） |
| `scripts/ci/scheduled-regression-workflow.test.ts` | 新增一条契约：从 `build.yml` 的 `verify` 作业读 `NODE_OPTIONS`，断言 `vitest_stability` 的与它逐字相同——两个上限绑在一起，套件长大时两条车道一起抬，而不是只有一条变红 |

变异自证：删掉那行 `NODE_OPTIONS: --max-old-space-size=4096` ⇒

```
❯ scripts/ci/scheduled-regression-workflow.test.ts (6 tests | 1 failed)
AssertionError: expected undefined to be '--max-old-space-size=4096' // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
```

还原后 `Tests  6 passed (6)`。

## 四 门禁（本机现取）

| 门 | 读数 |
| --- | --- |
| `npx vitest run scripts/ci/scheduled-regression-workflow.test.ts` | **6 passed (6)** |
| `npx vitest run scripts/ci` | **32 files / 376 passed** |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false` | **0** |
| `npx eslint --no-cache scripts/ci/scheduled-regression-workflow.test.ts` | 0 |
| `npx prettier --check`（两个改动文件） | 全过 |
| `bash scripts/pre-push-checks.sh` | 退出码 0 |

`typecheck:web` 未跑：本次只动 `scripts/ci/**` 与 `.github/workflows/**`，不在 web 工程收录范围（范围判断，不是省事）。

## 五 边界与具名未办

1. **判据要等 CI 给**：本机不复现（整份套件在本机要 9–10 分钟，且当时 load 16），这一格的定因来自 CI 日志
   里的 2048 MB 行，不来自本机猜测；4096 够不够，下一次 `Scheduled Regression`（03:17 UTC / 本地 11:17）或
   派发一次才是读数。若 4096 仍红，下一步是查「为什么那个 worker 会累积到 2 GB」（日志里崩溃点紧跟在
   `database` 项目 `src/main/acp/runtime.test.ts`（454 例）之后），而不是再抬数字。
2. **另外三格仍是 cancelled**：`transcript_render_budget`、`perf_leak_check`、`e2e_stability` 在 12-21..12-24
   都是 `cancelled`（runner 没抢到，无读数）——这是 issue #89 保持 open 的另一半，与本笔无关。
3. 本笔不改 `--retry=1`：那正是这条车道要量的东西。
