# 镜像 feed 指针：从「发版时手查一次」变成「一直在看」

- 日期：2026-12-02
- 车道：`.github/workflows/mirror-feed-check.yml`
- 读数器：`scripts/check-feed-pointer.sh`（同日 `5dac0b25b` 入库，发版清单第 14 条也用它）
- 守卫：`scripts/ci/mirror-feed-workflow.test.ts`（9 例）

## 为什么需要这条车道

客户端更新走的是自建镜像 `https://purescience.work/download/feed/`，只有**查询失败**时才回退
GitHub。镜像**成功但过期**时，客户端会得到一个合法的旧 manifest，然后安静地说「已是最新」。

事实：`v3.1.0` 与 `v3.1.1` 都发布之后，feed 仍停在 `3.0.0` 多日。没有测试会红，因为指针不在观测面上。

`5dac0b25b` 已经把「回读指针」做成可执行判据，但只在发版清单里**手点一次**——发布当天的检查是对的，
之后没人再看。这条车道补的是后半段：每次发版后等它切，并且每 6 小时量一次长期漂移。

## 读数（2026-12-02 21:11 CST / 13:11Z，真网络）

最新稳定 Release（`gh release list --exclude-pre-releases`）：`v3.1.1`，`2026-12-01T16:54:51Z`。

| 检查 | 命令 | 读数 |
| --- | --- | --- |
| 三份 manifest 版本 | `bash scripts/check-feed-pointer.sh 3.1.1` | ✓ ✓ ✓ 全是 `3.1.1`，三个归档 HEAD 200；`EXIT=0` |
| 指向的归档可下载 | 同上 | `zerolink-purescience-3.1.1-mac-arm64.zip` / `-win-x64-setup.exe` / `-linux-x86_64.AppImage` 均 200 |
| 反向对照 | `bash scripts/check-feed-pointer.sh 3.2.0` | 三份逐条 `version: 3.1.1 (want 3.2.0)`；`EXIT=1` |
| 等待循环（可达） | 步骤体抽出跑 `wait-step.sh 3.1.1 0` | 第 1 轮即通过，`pointer reached 3.1.1 after 1 attempt(s)`，`EXIT=0` |
| 等待循环（不可达） | `wait-step.sh 3.2.0 0` | 第 1 轮失败即收尾，注出 `::error::the feed still does not serve 3.2.0 after 1 attempt(s) in 0s`，`EXIT=1` |

`v3.1.1` 发布 → 指针切换实测 `16:54:51Z → 17:33:18Z` = **38.5 分钟**（30 分钟一轮的 sync cron 加上
2.35 GB 传输）。所以计划里「发版后 5 分钟内切指针」在当前通道上物理不可达；本车道按 90 分钟预算等，
并把真实耗时写进 job 摘要——这是读数，不是承诺。

## 这条车道不做什么

- **不另写一份 feed 解析**。本轮起草过一个独立的 Node 读数器（含版本比大小、`--wait`），发现与
  `scripts/check-feed-pointer.sh` 是同一件事的两份实现——正是当天在别处修掉的「一个字面量写两处」
  缺陷的形状，遂删除，车道改为调用那份脚本，本车道只管「多久问、等多久、告诉谁」。
- **不解析这个 checkout 的 `package.json`**：它大多时候领先于上一版；目标版本取 GitHub 的最新稳定
  Release，或事件里的 tag。
- **不量 Nightly 的滚动预发布**：它从不上镜像，量了只会制造假红。
- **不取消上一轮**：`cancel-in-progress: false`，被取消的读数不算通过。

## 门禁

| 项 | 结果 |
| --- | --- |
| `vitest run scripts/ci/mirror-feed-workflow.test.ts` | 9 passed |
| `vitest run check-ci-integrity / ci-integrity-workflow / mirror-feed-workflow` | 50 passed |
| `eslint --no-cache`（新测试文件） | 0 problem |
| `npm run typecheck:node` / `typecheck:web` | 均 `EXIT=0`（`--max-old-space-size=8192`，否则 node 会 134 中止） |

## 真跑过一次（Actions，不是本地）

推送后 `gh workflow run mirror-feed-check.yml` → run **46890309261**（`8b9cebd72`，`13:19:49Z` 起）
`completed / success`，7 秒结束。日志里的实际读数（带时间戳，不是脚本体）：

```
13:19:55  checkout 8b9cebd72
13:20:00  target: version=3.1.1 wait=5400s (event workflow_dispatch)
13:20:00  --- attempt 1 (13:20:00Z) ---
13:20:02  ✓ latest-mac.yml     version: 3.1.1 → zerolink-purescience-3.1.1-mac-arm64.zip 200
13:20:04  ✓ latest.yml         version: 3.1.1 → zerolink-purescience-3.1.1-win-x64-setup.exe 200
13:20:06  ✓ latest-linux.yml   version: 3.1.1 → zerolink-purescience-3.1.1-linux-x86_64.AppImage 200
13:20:06  OK: the client will see 3.1.1.
13:20:06  pointer reached 3.1.1 after 1 attempt(s)
```

未验证的部分：失败分支（开 issue / 关 issue）还没在 Actions 上真发生过——它需要一次真的指针落后。
`gh issue list --label ci-mirror-feed` 目前为空，说明没误报。

## 未办（具名）

1. **服务器侧 cron 收紧**：`purescience-sync.sh` 仍是 30 分钟一轮，改成 `*/3` 才能把 38.5 分钟压到
   传输时间；需要部署机访问，本机做不了。脚本本身有 `flock` 与在飞检查，收紧是安全的。
2. **`MIRROR_SYNC_HOOK` 未配置**：配了就是「发版后立刻同步」，没配则等 cron；车道对两种情况都不红，
   只在摘要里提示。
3. **报警分支未真跑**：开/关 issue 两段只在本地按形状 pin 过，没有一次真实的指针落后去触发。
