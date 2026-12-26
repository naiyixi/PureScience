# CI 阻塞读数：GitHub 托管 macOS runner 抢不到（2026-12-27）

不是代码问题，也不是「重跑就能过」的偶发 —— 本轮连着三次 mac job 以 `cancelled / steps=0 / 恰好 15 分钟` 收场，check-run **注解里有 GitHub 自己的原文**。

## 注解原文（两次 mac job 相同）

```
failure: The job was not acquired by Runner of type hosted even after multiple attempts
notice:  Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.
```

`gh api repos/naiyixi/PureScience/check-runs/<job_id>/annotations` 读出，job `160724117279`（Nightly rerun 的 `Build macos-arm64`）与 job `160724777409`（`3d284f8b2` 的 `build / Verify`）文字一致。

## 两次事件

### 1. Nightly `51965824924`（`bb5f8b7c5`），attempt 2 = `gh run rerun --failed`

| job | 结论 | 起止（UTC） | steps |
| --- | --- | --- | --- |
| `build / Verify (lint + typecheck + test + package)` | success | — | — |
| `build / Build linux-x64` | success | — | — |
| `build / Build windows-x64` | success | — | — |
| `build / Build macos-x64` | success | — | — |
| `build / Build macos-arm64` | **cancelled** | 17:32:53 → 17:47:54（15 分 1 秒） | 0 |
| `publish` | skipped | — | 0 |

attempt 1（15:39:33 → 15:54:34）是同一个 job 同一种 `cancelled / steps=0 / 15 分`。**两次尝试、同一个 job、同样 15 分钟、零 step**。

### 2. Nightly `51983375708`（`3d284f8b2`），attempt 1

| job | 结论 | 起止（UTC） | steps |
| --- | --- | --- | --- |
| `build / Verify (lint + typecheck + test + package)` | **cancelled** | 17:34:36 → 17:49:37（15 分 1 秒） | 0 |
| `build / Resolve platform matrix` | success | 17:34:42 → 17:34:45 | 3 |
| `build / Build ${{ matrix.name }}` | skipped | 17:49:37 | 0 |
| `publish` | skipped | 17:49:37 | 0 |

这次连 `Verify`（`runs-on: macos-15`，无 job 级 `timeout-minutes`，默认 360 分）都没拿到机器 —— 15 分钟是 GitHub 侧放弃的，不是工作流自己的超时。

## `fa1806e84` 没有任何 run 是设计如此

`nightly.yml:12` 与 `windows-full-test.yml:9` 都有

```yaml
paths-ignore:
  - '**/*.md'
  - 'docs/**'
```

`fa1806e84` 只改 `docs/evidence/2026-12-25-v3.2.5-fixes.md`，所以两个 push 触发的工作流都不跑 —— 不是丢触发，也不需要 `workflow_dispatch` 补跑（文档不门禁）。

## 结论与下一步

- 三个 push 触发的工作流里，macOS 侧此刻 **拿不到托管机器**，与仓库内容无关；Linux / Windows / macos-x64 都健康通过。
- 处理方式仍是 `gh run rerun <id> --failed`（**不重跑单个 job**：同名产物会让 `publish` 报 missing），等 runner 池缓过来；连续失败就间隔一段再试，不必改代码、不必重推。
- 措辞校准：这类读数此前只在会话里被叫作「runner 掉线」（未验证的推测，未写进任何证据档，`docs/evidence/2026-12-26-v3.2.5-real-window-recheck.md` 与 `docs/known-limitations.md` 里都没有这条）。注解给出的是**容量排队超时**（`not acquired by Runner ... even after multiple attempts`），以后按「macOS runner 容量不足、排队超时」记。
