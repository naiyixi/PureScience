# P15 基线：首次可交互（仪器修复 + A/B 读数）

日期：2026-12-05
仪器：`scripts/perf/startup-timeline.mjs`；A/B 脚本 `scripts/perf/ab-startup.sh`
命令：`bash scripts/perf/ab-startup.sh`（内部：build A → 5 次 → build B → 5 次）

## 仪器坏在哪（两个，都不在应用里）

**一、CDP-over-port 拿不到页面。** 原脚本自己 spawn Electron 带 `--remote-debugging-port`，再
`chromium.connectOverCDP`。当前构建上 3 次全部 90 秒超时：

```
run1: 等 [data-slot="app-version"] 90s 超时   … 应用本身日志走完 session-hydration，窗口正常
run2: no page target over CDP within 90s
```

端口确实在监听，但 `GET /json/list` 既不回包也不拒绝：

```
$ lsof -nP -iTCP:9411 -sTCP:LISTEN
Electron 75592 totota 32u IPv4 ... TCP 127.0.0.1:9411 (LISTEN)
```

e2e 从来走的是 Playwright 的 `_electron.launch`，仪器改成同一条路后一次跑通。

**二、仪器自己漏进程，读数被自己污染的。** `application.close()` 之后渲染/GPU 辅助进程留下，
几轮下来机器上堆了 10+ 套 Electron 树。同一份构建：有僵尸时 `spawnToInteractive` 10635 ms，
清理干净后 2610 ms。**这不是优化效果，是仪器在和自己抢机器。** 现在结束时会 `pkill -P` +
`kill -9` 主进程并等它死透。

因为第二个问题，先前报的「基线 7589 ms」**作废**——那是带僵尸的读数。

## 干净基线（A/B，同一次会话，各 5 次）

| 侧 | 构建 | spawnToInteractive（中位数 / 逐次） |
| --- | --- | --- |
| A | `WorkspacePage` 静态 import（改动前） | **2827** / [3874, 3439, 2827, 2628, 2537] |
| B | `WorkspacePage` 改 `lazy` + `Suspense` | **2596** / [2884, 2771, 2596, 2495, 2522] |

同轮其它读数（A / B 中位）：window 1554 / 1486 ms、tray 1446 / 1398 ms、RSS 树 637 / 821 MB。

**结论：把 workspace 拆出首包只买到 −231 ms（−8.2%）。** 构建层面确实动了：主 chunk
13.0 MB → 10.6 MB，`WorkspacePage` 2.3 MB 独立成块；但主 chunk 还有 10.6 MB，30% 拿不到。

## 由此改判据（原判据是拿污染数算的）

原判据「≤5312 ms（相对 7589 −30%）」作废。按干净基线重立：

| 指标 | 干净基线 | −30% 目标 |
| --- | --- | --- |
| `spawnToInteractiveMs`（暖 profile 中位） | 2827 ms | ≤ **1979 ms** |
| 长会话滚动帧率 | 未测（仪器未做） | ≥ 55 fps |

现在 2596 ms，距 1979 ms 还差 ~620 ms。剩下的时间在渲染层：主 chunk 仍 10.6 MB，
`SettingsPage`、markdown/高亮之类仍在首包内——这是 P15 下一步要拆的对象，不是"顺手优化"。

滚动帧率那半仍然**没有仪器**，达成前必须先写真机 fps 采样器；不按 0 处理。

## 复跑

```bash
npm run build
node scripts/perf/startup-timeline.mjs 5      # 单侧读数
bash scripts/perf/ab-startup.sh               # A/B（自己 build 两侧）
```

读数落在 `$TMPDIR/ps-startup-timeline-last.json`；读数不齐时脚本以退出码 1 结束，不打印假中位数。

## 后续更正：把「水合是瓶颈」这句收回

上一节写完后又量了一轮（仪器已能读出会话水合完成的时刻）：

```
spawnToWindowMs      1459   [2000, 1459, 1434, 1628, 1400]
spawnToTrayMs        1375   [1882, 1375, 1346, 1540, 1313]
hydratedMs           1396   [1884, 1396, 1365, 1571, 1315]
spawnToInteractiveMs 2341   [2519, 2341, 2326, 2524, 2253]
```

`hydratedMs` 几乎等于 `spawnToTrayMs`，也就是说**空 profile 上水合在窗口出现前后就结束了**，交互还
要再等约 880 ms。先前那 1103 ms 的 `session-hydration` 是**冷 profile 建库**的读数，被我错当成
暖 profile 的水合成本。所以「首屏等待主要在水合、切包无效」这句话不成立，收回。

同时也不能反过来说「切包有效」：把 settings + markdown 栈移出首包（主 chunk 10.6→9.4 MB）后，
读数 2651 ms，与只拆 workspace 的 2596 ms 无差别。真实情况是：**在空 profile 上，这点字节差异落在
噪声里，而剩下的 880 ms 渲染层启动时间没有被任何一次改动触及。**

结论：P15 的判据不能再用「空 profile 的启动时间」来代表。长会话才是它要解决的场景，而现在的
仪器没有长会话 profile。下一步必须先造一个长会话 profile（N 条会话 / 一条长对话），在它上面量
「进会话可交互」与滚动帧率，再谈优化——空 profile 的 2341 ms 只说明仪器现在测的是另一件事。

## 长会话夹具与第一次双指标读数（P15 真正的场景）

空 profile 只量到渲染层启动。要谈 P15，得有一个长会话。夹具：

```bash
node scripts/perf/seed-long-session.mjs --profile /tmp/ps-long40 --turns 40
# {"profile":"/tmp/ps-long40","turns":40,"sessionFiles":2,"messages":80}
```

40 轮全部**由应用自己跑**（fake agent 走 `opencode` CLI，provider 指到死端口以防偷偷走网络），
不是手写 session 文件——手写的话就是把我对会话图结构的猜测当成基线。产物：一个 80 条消息的会话。

测量（同一 profile，3 次）：

```
spawnToInteractiveMs 3196   [3217, 2892, 3196]
sessionOpenMs        3628   [3628, 3754, 3621]     ← 含启动；打开会话约 430 ms
scrollFps              50   [50, 56, 49]           ← 2 秒内 98 帧，其中 22 帧 >20 ms
scrollHeight        11662   （80 条消息，40 个 markdown 根）
memoryMb              569   [569, 504, 595]
```

帧率采样是真滚：从顶滚到底（`scrolledTo 11017 / scrollHeight 11662`），不是拿一个
`scrollHeight 660` 的侧栏假装滚动（上一版就犯过这个错，指标看着有数其实没动）。

**对着 P15 的两条判据**：

| 判据 | 目标 | 现在 |
| --- | --- | --- |
| 打开长会话后滚动帧率 | ≥ 55 fps | **50（49–56）** |
| 首次可交互 −30%（干净基线 2827） | ≤ 1979 ms | 2942–3196（长会话启动反而更慢） |

所以 P15 现在有两条真读数、都未达标，仪器与夹具齐了，接下来的虚拟化/懒加载可以对着同一台仪器
判成败，而不是靠感觉。
