# `release: published` 在本仓库从不发生 —— 两条车道因此从未在发版当天被叫醒（2026-12-05）

P4 的验收句是「发版后指针在预算内 = 新版本；超预算开去重 issue；6 小时漂移采样」。车道本身
（`.github/workflows/mirror-feed-check.yml`）早已存在，三条也都写着，但它的**发版触发是哑的**：
本仓库从来没有一条 `release` 事件的 run。

## 一 判据（现取，2026-12-05 19:0x CST）

```
$ gh api "repos/naiyixi/PureScience/actions/runs?event=release&per_page=100" --jq '.total_count'
0
```

```
mirror-feed-check.yml 的 run 历史：3 条 schedule（47460918578 / 47344186932 / 47190934133）+ 1 条 dispatch
macos-upgrade-smoke.yml 的 run 历史：workflow_dispatch 与 2026-11 的 push，无一条 release
```

原因只有一个：本仓库的 release 由 `release.yml` 的 `softprops/action-gh-release` 用 `GITHUB_TOKEN`
创建，而 GitHub 不为 **token 引起的事件**启动工作流（`workflow_dispatch` 与 `repository_dispatch`
是例外）。`macos-upgrade-smoke.yml` 的注释还写着「The assets exist from the moment this fires」，
可它一次都没这样被叫醒过 —— 「每次发版都演练一次原地升级」从未发生。

影响正好落在老缺陷的形状上：3.1.0 / 3.1.1 发布后镜像 feed 仍停在 3.0.0，客户端安静地说「已是最新」。
车道若只在 6 小时采样里撞见，90 分钟预算就永远没有被执行过。

## 二 改法

1. `release.yml` 的 `publish` 末尾各派发一次（`gh workflow run`，三次重试，失败写明**手动派发、勿重跑本作业**
   —— 资产已发出，重跑只会重传）：
   - `mirror-feed-check.yml`：`-f version=<ver> -f wait_seconds=5400`（90 分钟预算，D5）
   - `macos-upgrade-smoke.yml`：`-f previous_tag=<上一稳定版> -f next_version=<ver> -f simulate_tag=v<ver>`
     （上一版从仓库取；`simulate_tag` 让它走 tag 通道自己的解析，双架构）
2. `publish` 的作业权限加 `actions: write`（dispatch 需要它；作业级权限会整体覆盖工作流级，所以原有
   `contents/id-token/attestations` 三行保留）。
3. 指针车道的读数补两件东西：发布时刻（`publishedAt`）与「本次运行开始后多少秒追上」，job summary 与
   issue 正文都带上。读不到发布时刻写 `unknown`，不写 `0`（0 会被读成「同一秒追上」）。
4. 判据仍只有一份：`scripts/check-feed-pointer.sh`，车道不新写第二份 feed 解析。

## 三 真机读数

| 项 | 读数 |
| --- | --- |
| 本机直跑判据 | `bash scripts/check-feed-pointer.sh 3.1.1` → `latest-mac/win/linux` 三份全 3.1.1、三个归档 **200**、`OK: the client will see 3.1.1`、EXIT=0 |
| 第一趟 dispatch（修前，run **47512940755**） | `target: version=3.1.1 wait=5400s published=unknown`；`pointer reached 3.1.1 after 1 attempt(s), 6s into this run (published: unknown)` |
| 第二趟 dispatch（修后，run **47513115959**） | `target: version=3.1.1 wait=300s published=2026-12-01T16:54:51Z`；`pointer reached 3.1.1 after 1 attempt(s), 5s into this run (published: 2026-12-01T16:54:51Z)`；run completed/success |
| 演练 dispatch（同一形状的命令，run **47513395714**） | readiness job completed/success，日志 `Drilling v3.0.0 -> 3.1.1`；`Upgrade macOS app in place (arm64/x64)` 两作业已起 |

第一趟的 `unknown` 是真缺陷不是网络问题：dispatch 的版本输入按约定不带前导 `v`（`3.1.1`），而 tag 带
（`v3.1.1`），`gh release view 3.1.1` 找不到。改成两种写法都试之后第二趟读到了真实时刻。

## 四 边界（具名，不当作已验收）

1. **两处 arming 步骤尚未被任何一次真实发版执行过** —— 下一次发版（v3.2.0）才是它们的第一次。
   它们执行的命令本身已按同一形状真跑过两次（上面两条 dispatch 与一条演练 dispatch）。
2. `MIRROR_SYNC_HOOK` 仍未配置（`gh secret list` 里没有这一项）：指针依旧由部署机 30 分钟 cron 推动，
   车道只**观测与报警**，不搬字节。所以「发版后自动切指针」的准确含义是「发版作业立刻叫醒观测者，并在
   预算内等它追上」，不是「工作流自己上传镜像」。
3. 演练这一跑的事件名仍是 `workflow_dispatch`。口径要从「事件名」改成「谁派的」（发版流水线派的，
   不是人手点的）；docs 里「非手动样本」的旧定义尚未按这条改写，避免与排期档口径打架。
4. 演练这趟的最终成败属于演练自己的问题（3.0.0→3.1.1 是否真的装上新版并重启到新版本），不属本单元。

## 五 复跑

```bash
# 判据
bash scripts/check-feed-pointer.sh "$(gh release list --exclude-pre-releases --limit 1 --json tagName --jq '.[0].tagName' | sed 's/^v//')"
# 车道（立即量一次，不发版也能跑）
gh workflow run mirror-feed-check.yml -f version=<ver> -f wait_seconds=300
# 演练
gh workflow run macos-upgrade-smoke.yml -f previous_tag=<prev> -f next_version=<ver> -f simulate_tag=v<ver>
# 事件是否从不发生
gh api "repos/naiyixi/PureScience/actions/runs?event=release&per_page=100" --jq '.total_count'
```

门禁：`npx vitest run scripts/ci` = **26 files / 305 passed**；`scripts/ci/mirror-feed-workflow.test.ts` 单跑 12→13 条；
`eslint --no-cache scripts/ci/mirror-feed-workflow.test.ts` = **0**；双 typecheck **0 / 0**；`scripts/pre-push-checks.sh` 全过。
