# P15 基线：首次可交互（仪器修复 + 第一次读数）

日期：2026-12-05
仪器：`scripts/perf/startup-timeline.mjs`
命令：`node scripts/perf/startup-timeline.mjs 3`

## 先说仪器坏了什么

原脚本用 CDP-over-port 抓页面：自己 spawn Electron，带 `--remote-debugging-port`，然后
`chromium.connectOverCDP`。在当前构建上 **3 次全部 90 秒超时**，报 `no page target over CDP`
或等 `[data-slot="app-version"]` 超时，而应用本身是好的（手工起同一份构建，日志走完
session-hydration，窗口正常）。

查证：端口确实在监听

```
$ lsof -nP -iTCP:9411 -sTCP:LISTEN
Electron 75592 totota 32u IPv4 ... TCP 127.0.0.1:9411 (LISTEN)
```

但 `GET /json/list` 既不回包也不拒绝（无代理环境下同样挂住）。也就是说这个应用的调试端口
**只监听不服务**，任何走 CDP-over-port 的测量都拿不到页面。e2e 从来没用过这条路——它用
Playwright 的 `_electron.launch`。仪器改成同一条路。

另一个修正是**一个 profile 跑多次启动**。原来每次启动都新建 profile，于是每次都在测"建库 +
迁移"——读者只付一次的成本，会把渲染层那点差别整个淹掉。现在先跑一次预热（建库、迁移、
写首启状态），预热不计入读数，之后在同一 profile 上量 3 次。

（另：旧脚本 `spawn → interactive` 的判据是首页 `app-version` + `New project` 可见，这个判据
保留——输入框只在会话里存在，首页没有。）

## 第一次读数（暖 profile，中位数）

```
spawnToWindowMs      5052   [5052, 4928, 6613]
spawnToTrayMs        4703   [4703, 4645, 5922]
spawnToInteractiveMs 7589   [7589, 7057, 8681]
memoryMb              490   [639, 490, 435]
failures                0
```

冷 profile（每次新库）同仪器读数对照：`spawnToInteractiveMs` 中位 **16229 ms**
`[16229, 21931, 9888]`。两者差 8.6 秒，全部是建库与迁移——这就是为什么基线必须用暖 profile
量，否则"优化了 30%"可能只是把数据库预热了。

## 由此定下的 P15 判据

| 指标 | 基线 | 目标（−30%） |
| --- | --- | --- |
| `spawnToInteractiveMs`（暖 profile 中位数） | 7589 ms | ≤ 5312 ms |
| 长会话滚动帧率 | 未测（仪器还没做） | ≥ 55 fps |

滚动帧率这一半还没有仪器，**不许按基线 0 处理**：P15 达成前要先补一个真机滚动的 fps 采样器，
再谈 55。

## 复跑

```bash
npm run build
node scripts/perf/startup-timeline.mjs 3
```

读数同时落在 `$TMPDIR/ps-startup-timeline-last.json`，含逐次原始值与 summary；读数不齐时脚本
以退出码 1 结束，不打印"中位数 0"这种假数。
