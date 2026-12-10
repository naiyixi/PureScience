# P20b「升得动」：v3.1.1 原地升到 v3.2.0（真机读数，x64 已取；arm64 见 §四）

> 2026-12-10 执行器轮。这一格在台账里一直是 ⛔「需一个已签名且版本更高的真安装包 + 真升级」。
> v3.2.0 于 2026-12-09T20:42:33Z 发布 ⇒ 阻塞前提消失；发布流水线自己在那一刻把演练派发了起来
> （`release.yml` 的 `Arm the macOS upgrade drill for this release`，`simulate_tag=v3.2.0` ⇒ 双架构）。
> 本档记的就是那一趟的读数，**不是**在本机重放的模拟。

## 一 样本是谁派发的（决定这个读数能证明什么）

`release.yml:556-575` 在 `publish` 完成后用 `gh workflow run macos-upgrade-smoke.yml -f previous_tag=$PREVIOUS
-f next_version=$VERSION -f simulate_tag=v$VERSION` 叫醒演练。`PREVIOUS` 取 `gh release list --limit 2` 的第二位
（此刻是 `v3.1.1`）。

- 因此 run `48400786196` 的 `event = workflow_dispatch`、`actor = github-actions[bot]`、`head_branch = main`、
  `headSha = 9f7a1554a152878ddd980c3e8fa772ebc480475c`（发版那一笔）。
- 工作流头注自己的口径：这条通道的样本**不计入**「演练晋升为硬门」的连续绿计数（那个只认 `release: published`
  的非手工样本）。**本读数据此只用于 P20b 的「升得动」，不用于晋升计数。**

## 二 x64 那一半：passed（作业 `148684388502`，21:33:35Z → 21:52:21Z，18.8 分钟）

逐行（`gh run view 48400786196 --log --job 148684388502`）：

```
[mac-upgrade] previous bundle /Users/runner/work/_temp/upgrade/previous/PureScience.app (3.1.1)
[mac-upgrade] previous app reports {"name":"PureScience","version":"3.1.1","copyright":"© 2026 ZEROLINK. All rights reserved."}
[mac-upgrade] download() -> {"state":"ready","latest":"3.2.0",…,"totalBytes":313372841,"current":"3.1.1","applyKind":"restart","progress":100,"downloadedBytes":313372841}
[mac-upgrade] apply() -> {"state":"applying","latest":"3.2.0",…,"downloadedBytes":313372841}
[mac-upgrade] on disk now: 3.2.0 (was 3.1.1, check saw 3.1.1)
[mac-upgrade] relaunched reports {"name":"PureScience","version":"3.2.0","copyright":"© 2026 ZEROLINK. All rights reserved."}
[mac-upgrade] update feed: offers 3.2.0
[mac-upgrade] Gatekeeper: /Users/runner/work/_temp/upgrade/previous/PureScience.app: accepted
macOS upgrade reading: passed from=3.1.1 to=3.2.0 relaunched="3.2.0" data=userData:kept storage:kept feed=offers 3.2.0
```

三处数字彼此对齐，没有一处是「差不多」：

| 判据 | 读数 | 交叉核对 |
| --- | --- | --- |
| 起点是**已发布**的 v3.1.1 安装包（不是本机开发树） | `gh release download v3.1.1 -p "*mac-x64.zip"` → `zerolink-purescience-3.1.1-mac-x64.zip` **312,692,404 B** | v3.1.1 发布页资产 |
| 下载只认镜像 feed 给的那一份 | `downloadedBytes = totalBytes = 313,372,841` | 同刻 `https://purescience.work/download/feed/latest-mac.yml` 的 x64 zip `size: 313372841` 逐字节相等 |
| 换包后跑起来的确实是新版 | `on disk now: 3.2.0` / `relaunched 3.2.0` | `plutil` 读的是 Finder 显示的那个版本 |
| 用户数据没被换包吃掉 | `data=userData:kept storage:kept` | 演练在换包前写入两个标记，换包后回读（反向对照见 `2026-11-22-macos-in-place-upgrade-drill.md`） |
| 换包后的包仍过 Gatekeeper | `accepted` | 评估的是同一路径上的包，日志里这一行在 `on disk now: 3.2.0` 之后 |

## 三 arm64 那一半：没有读数，原因是 runner（不是演练，也不是产品）

作业 `148684388512`：`started_at 21:33:32Z`、`completed_at 21:48:33Z`（**15 分 01 秒**）、`conclusion = cancelled`、
`steps = []`、`runner_name = ""`、`runner_group_name = ""`。

⇒ 排到队以后**一次都没被分配 runner**，GitHub 的 15 分钟作业排队上限把它取消了。它没有跑过任何一步，
因此既不算绿也不算红；`steps: []` 就是这个意思（本仓对这条形状的既有判据：`docs/evidence/…windows-gate…`
与排期档里的「runner 容量取消」条）。

同一 run 的 `readiness`（`148649609713`）**success**：20:42:48Z → 21:33:31Z（50.7 分钟）—— 等的是镜像 cron
把 3.2.0 同步过去，正是这条闸门该等的东西。

## 四 arm64 补跑（本轮派发，见下方结果）

`gh workflow run macos-upgrade-smoke.yml --ref main -f previous_tag=v3.1.1 -f next_version=3.2.0 -f arch=arm64
-f require_feed_version=true` ⇒ run **`48447217225`**（2026-12-10T01:18:06Z，head `33d008edb`）。

派发前现取镜像 feed：`version: 3.2.0`，`arm64 zip size: 296870891` ⇒ `require_feed_version` 的等待应当立即成立。

**结果：run `48447217225` success**（两个作业：`Wait for the mirror to serve the release` 4 秒 success；
`Upgrade macOS app in place (arm64)` 01:18:45Z → 01:38:50Z，**20 分 05 秒** success）。作业日志逐字：

| 判据 | 读数（逐字出自 arm64 作业日志） |
| --- | --- |
| 起点是**已发布**的 v3.1.1（镜像那份） | `[mac-upgrade] check() -> {"state":"available","latest":"3.2.0",…,"totalBytes":296870891,"current":"3.1.1","applyKind":"restart"}` |
| 下载只认镜像 feed 给的那一份 | `download() -> {…,"progress":100,"downloadedBytes":296870891}`，与同刻 `latest-mac.yml` 的 **arm64 zip `size: 296870891`** 逐字节相等 |
| 换包后跑起来的确实是新版 | `on disk now: 3.2.0 (was 3.1.1, check saw 3.1.1)` / `relaunched reports {"version":"3.2.0"}` |
| 换包后的包仍过 Gatekeeper | `Gatekeeper: …/previous/PureScience.app: accepted`（评估的是换包后同一路径上的包） |
| 用户数据没被换包吃掉 | `data=userData:kept storage:kept` |
| 结论行 | `macOS upgrade reading: passed from=3.1.1 to=3.2.0 relaunched="3.2.0" data=userData:kept storage:kept feed=offers 3.2.0` |

⇒ **「升得动」在 x64 与 arm64 上各有一条真读数**，起点都是已发布的 v3.1.1 安装包、终点都是镜像 feed 的 3.2.0。
样本性质：x64 那条由发布流水线**自动**派发，arm64 这条是**手动** `workflow_dispatch` 补跑（首发那趟被 15 分钟
排队上限取消，见 §三）—— 两半不能混写成「两条自动样本」。

这条读数**没有**证明：跳版升级、预发布通道、下载中途断流、以及把 `.app` 拷到离线机那条路径（见 §五）。

## 五 这个读数没证明的事（具名）

1. **断网安装**（P20b 的第一条）不在本读数里：演练的 runner 有网络，它测的是「从镜像 feed 下载并换包」。
   断网首启那一格仍是 `2026-12-08-p20b-offline-launch.md` 的形状 —— 断网成立，但无票据 `.app` 被判 accepted
   是 syspolicyd 缓存，**不能归因于票据**，因此那一格仍是 ⚠️ 不是 ✅。
2. **票据在 dmg 上、`.app` 本身没有**（`2026-12-08-p20b-signed-artifact-tamper.md`）：本读数证明「从 dmg 装出来的
   3.1.1 能自更新到 3.2.0」，不证明「把 `.app` 拷到离线机」那条路径。
3. **只覆盖 3.1.1 → 3.2.0 这一对**：跳版升级、预发布通道、以及「下载中途断流」都不在本读数里（后者的重下逻辑
   由单测与真 socket 用例覆盖，见 `2026-11-23-update-download-retry-on-reset.md`）。
4. **不计入演练晋升硬门的连续计数**（§一）。
5. x64 那一半是**发布流水线自动派发**的样本；轮内若 arm64 只拿到一次手动派发，则 arm64 的样本性质是「手动」，
   两者不能混写成「两条自动样本」。
