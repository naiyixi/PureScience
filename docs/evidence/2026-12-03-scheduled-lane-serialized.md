# 2026-12-03 · 排期车道一次要四台 macOS runner：改成串行 + 首趟真读数

## 一 现象（现取，作业级）

`Scheduled Regression` 的三趟红全是同一个形状：**作业一次都没跑过**。

| run | 事件 | 作业 | conclusion | runner_name | steps | 入队→被撤 |
| --- | --- | --- | --- | --- | --- | --- |
| `46432986879` | schedule | Playwright journey | cancelled | （空） | 0 | 17:01:28Z → 17:16:29Z（15:01） |
| `46748043216` | schedule | Playwright journey | cancelled | （空） | 0 | 21:22:06Z → 21:37:07Z（15:01） |
| `46752289818` | workflow_dispatch | Playwright journey | cancelled | （空） | 0 | 21:45:01Z → 22:00:03Z（15:02） |
| `46752289818` | workflow_dispatch | Vitest stability | cancelled | （空） | 0 | 21:45:01Z → 22:00:03Z（15:02） |
| `46752289818` | workflow_dispatch | Per-turn IPC growth | cancelled | （空） | 0 | 21:45:01Z → 22:00:03Z（15:02） |

同一 run 里拿到机器的那一个（`46752289818` 的 Transcript render budget）在 21:50:08Z 起跑——**池子当时能给的只有一台**，
其余三台在队列里待满 15 分钟被取消。GitHub 的作业注解原文是
`The job was not acquired by Runner of type hosted even after multiple attempts`，附一条 macOS 容量提示。
⇒ 那不是「测试不稳定」，是**一次向池子要了四台、池子只给一台**；读数取决于一个本仓控制不了的池子。

## 二 改法

`.github/workflows/scheduled-regression.yml`：四个 macOS 作业按 `needs` 串成一条链

```
vitest_stability → transcript_render_budget → perf_leak_check → e2e_stability
```

- 同一时刻最多**一个**请求在等机器（不再有四台一起排队）；
- 每个后续作业带 `if: always()`：前面那个没跑成（含被撤）不会掩盖后面的读数；
- 顺序按「最宽的信号先取」：vitest 的 `--retry=1` 覆盖全量单测，先量它。

## 三 真读数（run `46926953742`，dispatch，head `1e8b0bf60`，本仓新工作流）

| 作业 | 结论 | runner | 起→止 | 距上一段落定 |
| --- | --- | --- | --- | --- |
| Vitest stability | **success** | `GitHub Actions 1000024347` | 16:35:55Z → 16:46:52Z（10m57s） | —（dispatch 后 5 秒拿到机器） |
| Transcript render budget | **success** | `1000024348` | 16:46:55Z → 16:49:54Z（2m59s） | **3 秒** |
| Per-turn IPC growth | **success** | `1000024349` | 16:50:00Z → 16:52:58Z（2m58s） | **6 秒** |
| Playwright journey（`--fail-on-flaky-tests`） | **success** | `1000024350` | 16:53:05Z → 16:56:20Z（3m15s） | **7 秒** |
| Track the result in an issue | **success** | `1000024351` | 16:56:22Z → 16:56:39Z（16s） | 2 秒 |

整趟 **20 分 49 秒**；作业级结论 `completed/success`，`run_attempt = 1`。
跟踪作业把 issue **#77 自动关掉**（16:56:34Z 评论「Back to green: every scheduled lane job succeeded.」）
—— 这是这条车道自 2026-11-29 以来第一次**四个套件全部量到**。

## 四 边界（不许读成更强）

1. **这趟不能证明「串行解决了饥饿」**：今天 16:3xZ 池子是健康的（同一时段 `Nightly` 的多个 macOS 作业也在跑），
   所以四个作业无论串行还是并行都可能拿到机器。这趟证明的是**串行本身没有引入排队等待**（每段在上一段落定后
   3–7 秒拿到 runner），以及整条链与跟踪作业的接线是通的。
2. **池子真的空了的时候串行也救不了**：第一个作业照样会在队列里待满 15 分钟被撤。串行能保证的是
   「不会同时把四台押在一个池子上」，以及第一个失败不掩盖后面三个 —— 不是「一定有读数」。
3. 车道仍然只在**拿到机器**的时候才有读数；拿不到时 `classifyScheduledLanes` 会把它记成 `abandoned`／`cancelled`
   （不是 failure），issue 正文会写明「这一格没有读数」。这条口径由 `057c5a759` 落地，本轮没改。
4. 串行的代价是总时长：四段相加 ≈ 21 分钟（并行时 ≈ 13 分钟）。对一条每天一次的稳定性车道，这个交换是值的；
   对 PR 车道不适用，本轮也没动它们。

## 五 复跑

```bash
gh workflow run scheduled-regression.yml --ref main
gh api repos/naiyixi/PureScience/actions/runs/<id>/jobs \
  --jq '.jobs[] | "\(.name)\t\(.status)/\(.conclusion)\t\(.runner_name)\t\(.started_at)->\(.completed_at)"'
```
