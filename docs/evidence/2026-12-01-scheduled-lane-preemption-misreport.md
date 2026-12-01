# 排期车道把「没抢到机器」报成了测试不稳定（issue #77）

2026-12-01，执行器。读数全部是现取的 GitHub API / 脚本实跑，不是从别处抄的。

## 一 现象与读数

issue #77 的正文（自动生成）写着：

```
The scheduled regression lane reported 2 unhealthy jobs:
- `e2e`: **abandoned**
- `perf_leak`: **abandoned**
Run: https://github.com/naiyixi/PureScience/actions/runs/46432986879
```

同一 run 的作业读数（`gh api repos/…/actions/runs/46432986879/jobs`）：

| job | status | conclusion | steps |
| --- | --- | --- | --- |
| Playwright journey stability (zero flake tolerance) | completed | **cancelled** | **0** |
| Transcript render budget (deterministic counters) | completed | success | 9 |
| Vitest stability (retry budget 1) | completed | success | 12 |
| Per-turn IPC growth (leak assertion) | completed | success | 10 |

`steps=0` 是关键：这个作业**一次都没跑过**（17:01:28Z 入队，17:16:29Z 被撤，整 15 分钟等机器）。
它没有产出任何关于测试的证据。而 issue 的措辞（"这是唯一能看见不稳定的地方"）把这种结局说成了
测试稳定性问题——这是一句该 run 支撑不了的话。

## 二 为什么会这样

`scripts/ci/report-scheduled-failure.mjs` 的分类是二分的：`failure` 与「其余非 success」。后者既包括
「跑了但被撤/超时」，也包括「根本没轮到自己」。`scheduled-regression.yml` 的 track 作业原样把
`needs.<job>.result` 传进来，于是 `abandoned` 与 `failure` 落在同一段文案里。

## 三 改法（两个文件 + 两个测试）

| 文件 | 内容 |
| --- | --- |
| `scripts/ci/report-scheduled-failure.mjs` | 导出 `classifyScheduledLanes`（`failed` vs `unmeasured`：`abandoned`/`cancelled`/`skipped`/`neutral`/`stale`）与 `shouldRedispatch`；issue 正文把两类分开说，复现命令块只在真有 `failure`/`timed_out` 时出现；主路径把 `redispatch=<bool>` 写进 `$GITHUB_OUTPUT`（false 也写，缺失不许读成「也许」） |
| `.github/workflows/scheduled-regression.yml` | track 作业补 `--lane transcript=…`（此前这个作业红了也不进 issue）与 `--event`；新增「Ask once more when the lane never got a runner」，`if: steps.track.outputs.redispatch == 'true'`；track 作业加 `actions: write`（`gh workflow run` 需要） |
| `scripts/ci/report-scheduled-failure.test.ts` | 补分类/重跑四例，以及「只在真有 failure 时给复现命令」 |
| `scripts/ci/scheduled-regression-workflow.test.ts`（新） | 钉住四 lane 全报、`--event` 透传、`redispatch` 输出与步骤顺序、`actions: write` |

## 四 重跑的边界（这是本改动换来的东西）

- **只从 `schedule` 重跑一次**：重跑产生的是 `workflow_dispatch` run，它自己不会再派 → 每个排期日至多两趟。
- **真有 `failure` 时不重跑**：失败需要人看，再花 90 分钟 runner 只会把红推后。
- 因此代价是：若首趟被抢占、重跑又被抢占，当天仍然没有读数——issue 会照旧开着，但措辞是
  「没有读数」，不是「测试不稳定」。

## 五 读数（本机现取）

- `npx vitest run scripts/ci scripts/windows-release-workflows.test.ts` → **24 files / 292 passed**（改动前 23 / 281）
- `npx eslint --no-cache` 三文件 → **0 error**
- `tsc -p tsconfig.node.json` → **0**
- 主路径用假 `gh` 实跑三例（`/tmp/ps77-harness`，未提交）：

| 输入 | issue 动作 | `redispatch` |
| --- | --- | --- |
| `e2e=abandoned perf_leak=abandoned --event schedule` | create（正文含两段式说明） | `true` |
| `e2e=abandoned --event workflow_dispatch` | create | `false` |
| `e2e=failure perf_leak=abandoned --event schedule` | create（含复现命令块） | `false` |

## 六 具名边界

- 未在真 runner 上验证「被抢占 → 自动重跑」这一整条链：本机无法制造抢占。首份真读数要等下一个
  排期日（03:17 UTC）或一次人为的 workflow_dispatch。若那时仍红，看的是 `redispatch=` 那行日志。
- `abandoned` 是 GitHub 在 `needs.<job>.result` 上给的实际取值（issue #77 的正文逐字带着它），
  不是本档推出来的名字；`cancelled`/`skipped` 一并按「没有读数」处理，理由同上（`steps=0`）。
- issue #77 本身：本改动落地后下一趟 track 作业会按新文案刷新或关闭它，本档不改 issue 状态。
