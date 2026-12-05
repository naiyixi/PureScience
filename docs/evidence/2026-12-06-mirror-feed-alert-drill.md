# 镜像 feed 的告警路径：开 issue、去重、追平后自动关 —— 在 Actions 里真走了一遍

- 日期：2026-12-06（CST）
- 车道：`.github/workflows/mirror-feed-check.yml`
- 读数器：`scripts/check-feed-pointer.sh`
- 触发方式：`workflow_dispatch`（`version` + `wait_seconds` 两个输入本就在车道里，不是为本轮新加的）

## 为什么补这一趟

P4 的验收判据写着「超预算**去重**开 issue」。这条车道的代码里有这条路径（`gh issue list
--label ci-mirror-feed --state open` → 有就 comment、没有就 create；转绿后 close），
但**它从来没真跑过红的**：2026-12-02 起的 8 次运行全是 `success`（指针正常）。
没跑过红 = 「会开 issue」只是代码读出来的，不是量出来的。

于是用一个**不可能的版本号** `9.9.9` 造红：`wait_seconds=0` 让等待循环第一轮就收尾，
不必真等 90 分钟。

## 读数（2026-12-06 02:02–02:05 CST / 18:02–18:04Z，真 Actions）

| # | run | 输入 | 结论 | 读数 |
| --- | --- | --- | --- | --- |
| 1 | 47551294336 | `9.9.9` / 0s | **failure**（17 s） | 开 **issue #81**；正文贴的是真读数：三份 manifest `version: 3.1.1 (want 9.9.9)`，`FAILED: 3 problem(s)` |
| 2 | 47551354994 | `3.1.1` / 0s | success（18 s） | 自动 **close #81**，评论 `The pointer caught up: this run read OK: the client will see 3.1.1..` |
| 3 | 47551423033 | `9.9.9` / 0s | failure（18 s） | 开 **issue #82**（#81 已关，不算重复 ⇒ 新开是对的） |
| 4 | 47551474421 | `9.9.9` / 0s | failure（15 s） | **没有开第三张**：`gh issue list --state open` 命中 #82 ⇒ 只加一条评论（`comments = 1`） |
| 5 | 47551536954 | `3.1.1` / 0s | success（19 s） | **close #82**，评论数变 2 |

去重的判据是被数出来的，不是读代码读出来的：第 3、4 两步同一输入，open 状态的
`ci-mirror-feed` issue 始终只有 **1** 张。

## 顺手修掉的一个真缺陷

关单评论原本是 `...this run read OK: the client will see 3.1.1..` —— 尾句多一个句点：读数行
自己已经以 `.` 结尾，模板又补了一个。这张 issue 的关单评论是**永久公开文本**，每一轮真报警都会带上它。
改法是把读数行的尾点剥掉再接句号（`reading="${reading%.}"`），不是改脚本输出。

## 边界（具名）

1. `9.9.9` 是**人造的不可能版本**，不是一次真实发版落后；本趟量的是**告警路径**，不是镜像健康度。
2. 这 4 次 dispatch 的 run 挂在 `bd22f03e1` 这个 SHA 上（dispatch 用 main 的 HEAD 作 head_sha），
   其中 2 次红是**故意的**。以后按 SHA 读这条 commit 的 run 列表时，不要把
   `mirror-feed-check` 的两条红读成代码回归 —— Nightly / Windows Full Test 的两条是另一回事。
3. 定时车道（`cron '41 */6 * * *'`，`wait=0`）本轮**没有改**，它的绿读数见
   `docs/evidence/2026-12-02-mirror-feed-pointer.md` 与 run 47539048849。
4. 关单评论的句号修复在推送后**再跑一次红→绿**复读（见计划档本轮 §三），本档按复读结果补记。

## 复读：句号修复在推送后的真跑

推送 `e4f318758`（修复上车）后再走一次红→绿，用的是 main HEAD 上的新车道：

| run | 输入 | 结论 | 读数 |
| --- | --- | --- | --- |
| 47551867483 | `9.9.9` / 0s | failure | 开 **issue #83** |
| 47551920294 | `3.1.1` / 0s | success | 自动 close #83 |

#83 的关单评论（`github-actions` 写的，原文照录，含逐字句号）：

```
The pointer caught up: this run read OK: the client will see 3.1.1.
```

改前是 `...see 3.1.1..`（两个句点），现在是**一个**。这一步是复读，不是推断。

