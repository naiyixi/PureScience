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

## 虚拟化门槛：150/60 → 24/12（打开长会话 −26%）

`WorkspaceMessageScroller` 本来就有「视窗外的条目降级成骨架」的机制，门槛 150 条、左右各留 60 条。
在 80 条消息（40 个 transcript 条目）上，**门槛根本没触发**，于是 40 个 markdown 根一次性挂载——
这就是 3196 ms 与 40 个 `.agent-markdown-root` 的来源。60 条的缓冲对一个 40 条的会话等于「全渲染」。

改成 24 / 12 后同一夹具、同一仪器：

| 指标 | 150/60 | 24/12 |
| --- | --- | --- |
| `spawnToInteractiveMs` | 3196 | **2368**（−26%） |
| `sessionOpenMs` | 3628 | **3208**（−12%） |
| `scrollFps` | 50 | 49（49–56） |

**帧率没动。** 打开变快是因为启动时不再挂载全部 40 个 markdown 根；滚动时条目仍然是一个个进入视窗
才开始渲染，所以 2 秒里 22 帧 >20 ms 的卡顿照旧。要过 55 fps 得让「进入视窗」这件事变便宜
（预渲染 / 缓存解析结果），不是把窗口再缩小。

代价说明白：门槛降到 24 之后，**中等长度的会话也会出现骨架块**（淡灰脉冲方块），快速上滚时会看到。
这是既有设计早就接受的行为（原来只在 >150 条时出现），现在它变成常态，属于需要拍板的取舍。

## 帧率这条判据在这台机器上测不出来（附证据）

上一节报的 `scrollFps 50` 不能当结论用。加了两项对照后：

| 读数 | 值 |
| --- | --- |
| 滚动时的 rAF 帧率 | 48–57 |
| **同一窗口空转的 rAF 帧率** | **43–47** |
| 滚动 2 秒内 ≥50 ms 的主线程长任务 | **0 次** |
| 滚动 2 秒内 >20 ms 的帧 | 21–29 |

三件事同时成立：

1. **空转只有 43–47 fps**，说明这个窗口里的 rAF 本身拿不到 60 Hz（`page.bringToFront()` 之后仍是
   42–44）。所以「>20 ms 的帧」有一半是在数环境自己的节奏，不是应用掉帧。
2. **长任务 0 次**：滚动期间主线程没有任何一次阻塞 ≥50 ms。也就是说滚动不掉输入，`PerformanceObserver`
   层面的卡顿不存在。
3. 把有界渲染窗口从 12 收到 2（几乎只剩视窗内条目）后，长帧数 21–29、帧率 48–50，**没有任何改善**——
   再次说明瓶颈不在条目渲染。

所以「长会话滚动 ≥55 fps」这条判据，**在当前仪器 + 这台机器上无法评估**：天花板 43–47，本身就到不了 55。
要么换到前台真显示器上用同一段脚本测，要么把判据改成可测的东西（滚动期间主线程长任务数 / 总阻塞时间）。
在没有拍板之前，我不会再拿 48–57 这个数去宣称「接近 55」或「达到 55」。

在这台机器上能用的替代读数（同样场景、同一夹具）：

```
blockingMs 0 / longTaskCount 0        （2 秒真滚动，80 条消息）
sessionOpenMs 2789（padding 2）～3208（padding 12）
spawnToInteractiveMs 2150 ～ 2368
```

因此 `padding` 已回退到 12：收到 2 没有换来任何指标改善，只让骨架块出现得更频繁。

## 更正：有界渲染门槛的「−26%」是噪声，门槛已回退

上一节说门槛 150/60 → 24/12 让 `spawnToInteractive` 从 3196 降到 2368（−26%）。用
`scripts/perf/ab-window.sh` 在同一会话里交替 A/B（各 3 次、同一夹具）之后：

| 组 | `spawnToInteractiveMs` | `sessionOpenMs` |
| --- | --- | --- |
| 150/60（旧） | **1895** [1895, 1979, 1880] | 2724 [2731, 2389, 2724] |
| 24/12（新） | **1879** [1436, 1883, 1879] | 2731 [1840, 2747, 2731] |

两组 indistinguishable。而且这一轮两组的绝对值（~1880–1900）比上一轮（2368–3196）低了 500–1300 ms，
说明**上一轮的高值是机器负载，不是门槛**。所以：

- 那条「−26%」作废，不能写进任何汇报或台账；
- 门槛回退到 **150 / 60**——降门槛没有任何可测收益，只让中等长度会话出现骨架块。

为什么门槛在启动时本来就不起作用：启动恢复会话那一刻 `visibleMessageIds` 还是空的，
`boundedRenderWindow` 直接返回 `null`（「没有可见项就不裁剪」），所以两组启动时都是全量渲染。
这个机制只有在用户开始滚动、视窗里的条目被观测到之后才生效。

## 这一波真正立住的结论

| 结论 | 状态 |
| --- | --- |
| 首包 13.0 → 9.4 MB（workspace + settings + markdown 依次拆出） | 字节可验证，**启动读数无可测变化** |
| 长会话夹具 + 真滚动测量 + 长任务口径 | 新能力，读数可用 |
| 门槛 150/60 → 24/12 | **无效，已回退** |
| 本机能测帧率 ≥55 fps | **不能**（空转 42–44） |
| 打开长会话的耗时 | 1879–1895 ms（安静机器）到 3328 ms（有负载），**跑间波动大于任何一次改动的影响** |

最后一条是这一轮最重要的发现：**这台机器上 `spawnToInteractive` 的跑间波动（1.4–3.6 s）大于
任何单个优化的量级**。在把波动压下来之前（更多次取样、安静机器、或改用进程内时间戳而不是
外部墙钟），任何个位数百分比都会是噪声。下一步先解决测量精度，再谈优化收益。

## 测量精度：安静机器上 7 次的噪声带

优化收益的前提是能分辨噪声。门槛回退后（HEAD `7c7abddbb` 起）同一夹具连测 7 次：

```
spawnToWindowMs      1022   [1017, 980, 1026, 988, 1024, 1031, 1022]   ±2.5%
spawnToTrayMs         947   [942, 912, 952, 920, 951, 947, 948]        ±2%
hydratedMs            973   [970, 936, 981, 944, 977, 978, 973]        ±2.5%
spawnToInteractiveMs 1446   [1896, 1382, 1446, 1392, 1431, 1909, 1449] ±3% 或 +460ms
sessionOpenMs        2291   [2747, 2243, 2311, 1795, 2282, 2759, 2291] ±10%
memoryMb              660   [704, 660, 659, 750, 617, 668, 659]
scrollFps              56   [56, 54, 57, 46, 56, 57, 59]   空转 45 [42,46,45,42,45,45,45]
```

三条可用的判读规则：

1. **`spawnToWindow` / `spawnToTray` / `hydrated` 稳在 ±3%**，可以用作回归哨兵：改动后落到这之外就是真回归。
2. **`spawnToInteractive` 是双峰**：5 次落在 1382–1449，2 次落在 1896–1909（+460 ms）。中位数只报
   一个数会掩盖这一点；判读时看是否落在主簇内。
3. **`sessionOpenMs` 波动 ±10%**，小于 200 ms 的改动在这台机器上无法判读。

对照本轮几次跨时段读数：1446（安静）／1879–1895（A/B）／2368–3328（有负载）。**跨时段比较不可用**，
这也是为什么 `ab-startup.sh`、`ab-window.sh` 都要在同一会话里交替跑。

因此对 P15 的后续要求写死：**任何「提升 X%」必须来自同会话 A/B，且差值要大于 470 ms（interactive 的双峰间距），
否则不写进汇报、不进台账。**

## 首帧按尾部渲染：配对 A/B 判定无效，已回退

思路是对着真因去的：启动恢复会话那一刻 `visibleMessageIds` 为空 → `boundedRenderWindow` 返回 `null`
→ 全量渲染 40 个 markdown 根。改成首帧假定可见的是尾部 24 条，然后交给观察器修正。

第一次 A/B（成组跑）作废：机器负载 1 分钟内从 1 跳到 8（Finder 90% CPU、另一个 PureScience 实例在跑），
`without_tail` 组出现 14465 ms 离群值，两组不可比。

改用**配对**（`scripts/perf/ab-tail-paired.sh`，每对里 A、B 各跑一次，紧邻同一分钟）：

| 对 | without_tail interactive / open | with_tail interactive / open | Δ interactive | Δ open |
| --- | --- | --- | --- | --- |
| 1 | 2627 / 3070 | 2935 / 3366 | **+308** | +296 |
| 2 | 3043 / 3828 | 2965 / 3441 | **−78** | −387 |
| 3 | 2868 / 3293 | 3039 / 3491 | **+171** | +198 |

Δ 均值：interactive **+134 ms（更差）**、open **+36 ms（无差别）**，方向在三次配对里正负摇摆。

结论：**这个改动没有可测收益，回退**。它在原理上说得通（少挂 16 个 markdown 根），但在这台机器上
收益落在 ±300–400 ms 的跑间波动里，说明启动成本不在这些条目上——或者根本不在渲染层。

同时暴露了新问题：**同一天里 `spawnToInteractive` 从 1446 漂到 3039**（三对里最慢的一组都在 3000 上下，
而 7 次连测那次中位 1446）。在用同样的代码、同样的夹具的情况下，唯一变化的是机器环境（本机同时跑着
Hermes、Finder、另一个 PureScience 实例）。在这种条件下继续做「再拆一个包/再省一帧」的优化，
得到的全是噪声。

下一步的顺序应当是先解决测量环境（跑测时关掉其它实例、或用固定数量的重复采样报中位与分位），
再谈 P15 的百分比。

## 主进程启动被拆开了：787 ms 花在「加载应用模块」上，窗口在这之后才出现

主进程自己的诊断日志（`~/Library/Logs/PureScience (DEV)/main.log`，`phaseDurations` 一行）把
`spawn → 建窗口` 的 1095 ms 拆成：

```
load-bootstrap-modules=4ms      single-instance-lock=0ms     prepare-runtime=1ms
crash-reporting=0ms             load-application-modules=787ms   ← 72%
electron-ready=69ms             compose-runtime=206ms
ipc-handlers-registered=2ms     unread-task-runtime-bound=2ms    icon-variant-ready=2ms
remote-access-ready=0ms         web-controller-created=5ms       external-mcp-started=0ms
web-service-started=1ms         initial-window（elapsedMs 1095）
```

也就是说：**窗口要等 23 个 `await import(...)` 全部评估完才被创建**，渲染层才由此开始加载。
这解释了为什么之前所有「切首包」的努力都没用——它们优化的是渲染层字节，而这里 787 ms 花在主进程
评估模块上，渲染层还没开始。

### 逐模块归因失败（重要）

我在 `index.ts` 里给 23 个 import 各加了计时（临时改动，已回退），结果 24 个模块**全部报 ≈1093 ms**：
`ipc`、`windows`、`tray`、`storage-root`、`prisma-client`……没有一个更小。原因看产物就清楚：

```
5.1 MB  out/main/ipc-DfVBFApJ.js     ← 所有 import 共享的同一个 chunk
1.4 MB  out/main/task-runner-*.js
0.1 MB  out/main/index.js
```

动态 import 确实分出了 chunk，但 `ipc` 这一个 chunk 5.1 MB，其它模块都从它里面取符号，
于是第一个 import 就触发整块评估，其余全部排队等它——计时相同，归因不可得。

### 由此得出的下一步（不是继续切渲染层）

把窗口创建提前到 `load-application-modules` 之前：只等 `./windows`（小）就开始建窗、让渲染层先跑，
主进程随后并行完成 ipc/tray/web-service 的评估。理论上 `spawn→window` 可从 ~1095 ms 降到 ~300 ms 量级，
`spawn→interactive` 也能把 787 ms 的重叠掉。

代价与风险（必须先说清）：
- 渲染层启动就会调 IPC，而 handler 还没注册 → 需要在 preload 里做「等 main-ready 再放行 invoke」的排队，
  否则渲染层会拿到 rejection 并进入错误态；
- 这是主进程装配顺序的改动，回归面覆盖设置、托盘、单实例、更新回滚，不是一处小改；
- 验证可以用两个稳定的指标：`spawnToWindowMs`（±2.5%）与 `spawnToTrayMs`（±2%），它们比 interactive 更可靠。

## 「提前建窗口」实测：窗口早了 850 ms，可交互反而晚了 2 s，已回退

按上一节的思路做完了：把 `windows.ts` 拆成「造壳」与「接线」，`index.ts` 在评估应用模块之前先
`createWindowShell()`；`app-lifecycle` 通过 `initialWindow` 认领这个壳（实测只有 1 个窗口，认领成功）；
preload 里加了 `main-ready` 握手，handler 注册完之前把所有 invoke 排队，避免渲染层撞上
"No handler registered"。

主进程日志给出壳的真实时刻与 handler 就绪时刻：

```
spawn → 壳存在            shellMs          240 / 329 ms     （改前：窗口要等到 ~1025 ms）
spawn → handler 就绪      handlersReadyMs  1788 / 1971 ms   （改前 ~1025 ms 时窗口已出）
spawn → 可交互            interactive      3268–3413 ms     （改前 1465 ms）
```

**比改前差了一倍多。** 原因不是实现错，而是这个思路的物理限制：

1. 主进程是单线程的。评估 5.1 MB 的 ipc chunk 期间它无法响应任何 IPC——壳再早，渲染层的每一个
   invoke 都只能排队等到 1788 ms。
2. 而且评估本身变慢了（~900 → ~1800 ms）：同一时刻渲染层正在解析 9.4 MB 的首包，两个进程抢 CPU。
   改前两者是串行的（先主进程评估，再渲染层解析），总时长 1025 + 440 ≈ 1465 ms；
   改后是并行的，但主进程被拖慢到 1788 ms，再叠加排队释放后的重放，反而要 3400 ms。

所以「让壳先出现」只对**看到窗口**这件事有效（240 ms vs 1025 ms），对**能用**没有帮助，甚至更糟。

真正能压缩的是主进程那 900 ms 的模块评估本身，或者把 handler 注册拆成「先注册渲染层启动必需的
那部分、发出就绪、其余继续」。后者需要拆分 `registerIpcHandlers`，是另一件事，且同样有单线程上限。

改动已全部回退（`git checkout` 五个源文件），只保留仪器的 `mainPhases` 读数，它现在仍能报
`handlersReadyMs` 与 `lifecycleWindowMs`。回退后同机复测：窗口 1025、可交互 1465、打开长会话 2328、
滚动 55 fps（`suspectRuns 3`，与改前同量级）。

## V8 编译缓存：同分钟配对 A/B 显示 chunk 求值快 260–670 ms（已接进主进程）

前三次尝试（切首包、调门槛、提前建壳）都打在「运行多少代码」上，这次换了维度：**同一份字节码不要每次重新编译**。
Node 22 的 `module.enableCompileCache()` 在 Electron 43 主进程里可用。

### 隔离测量（不受整机负载漂移影响）

用 `ELECTRON_RUN_AS_NODE` 单独 require 那个 5 MB 的 ipc chunk，冷缓存与热缓存交替、同分钟内各三次：

```
cold（每次删缓存）  1859 / 1220 / 1452 ms
warm（缓存已就绪）  1192 /  957 /  829 ms
配对差值            −667 / −263 / −623 ms      （中位约 −600 ms）
```

缓存落盘 15 MB，键为 `userData/v8-compile-cache/<app version>`，升级不会读到旧字节码。

### 端到端 A/B 这次没有结论（并已修掉脚本缺陷）

第一版配对脚本把缓存**关**的一侧固定排在每对第一位，而机器负载在同一次运行里从 3 涨到 12，
结果每组都是「后跑的那一侧」吃亏，得出 `+735 ms` 这种与隔离测量相反的数。
脚本已改为逐对交替顺序并记录每对的负载；端到端复测要等一个安静窗口，**这轮不做数**。

### 开关

`PURESCIENCE_DISABLE_V8_CACHE=1` 关掉缓存（既不读也不写），用于 A/B 与排查字节码陈旧问题；
失败（只读盘、配额满）只记一条日志，不影响启动。

### 更正与补测（安静窗口，load ≈ 2.3）

前面那组 `−667/−263/−623` 是在负载 12 时取的，幅度偏大。安静窗口用专门脚本
`scripts/perf/ab-chunk-eval.sh`（同一分钟内冷/热交替，各 4 次）复测：

```
chunk=ipc-DfVBFApJ.js size=5429289
pair1 cold=517 warm=321      pair3 cold=499 warm=309
pair2 cold=536 warm=302      pair4 cold=506 warm=284
```

冷 ≈ 515 ms、热 ≈ 305 ms，**四组一致 −205 ms（−40%）**，方向与幅度都稳定——这是本机唯一可重复的启动侧收益。

确认缓存是**命中**而不是空转：同一 profile 第二次启动后，缓存目录仍是 1757 个文件 / 15 MB，
新增文件 0 个。

端到端（`ab-compile-cache.sh`，逐对交替 + 记录负载）在 load 3.4–4.3 下跑三对，差值
`+203/+810/+238 ms`，全是正值，与隔离测量相反——因为主进程模块评估只占端到端 ~1400 ms 里的一部分，
而端到端噪声带是 ±800 ms：**这 205 ms 的收益在这台机器上测不出来**。脚本本身没有缺陷（已逐对交替、
每对记录负载），结论就是"低于可测门槛"，不写成"更快"或"更慢"。

于是这条改动的诚实说法是：主进程那个 5.4 MB 的 chunk 求值少 205 ms（-40%，四对一致、缓存确认命中），
但它落在端到端指标的噪声带以内，因此不计入 P15 判据。

## 更正（2026-12-06）：那 5.4 MB 里没有第三方依赖

前面「5.18 MB 的真实大头是 `js-tiktoken` ranks（≈3.26 MB）与 `jsdom`/`cssstyle`（≈2.4 MB）」
这条归因**是错的**，错在测量对象：它来自 `npx esbuild src/main/ipc.ts --bundle --metafile=…`
的 metafile，而那条命令把一切都打进来，测的是**源码图**，不是应用真正加载的产物。

对**已构建产物**的核对：

```
$ grep -o 'require("[^"]*"' out/main/ipc-*.js | grep -E 'js-tiktoken|jsdom|openchemlib'
require("js-tiktoken/lite")
require("jsdom");                # 在改动之前就已经是 external require
```

二次确认：把 `context-usage-tracker.ts` 里的两个 `js-tiktoken/ranks/*` 默认导入换成空对象后重建，
ipc chunk **5,439,868 → 5,439,694 字节（−174 B）**。也就是说 ranks 根本不在这块产物里
（`electron-vite` 默认把包依赖外部化）。同理，把 `jsdom` 改成 `await import()` 后再建，
chunk 只多出 10 KB（那是同期新增的图像生成代码），**改动已回退**——它省的不是这块产物的字节。

结论修正：**5.4 MB 的启动 chunk 基本上是首方代码**（此前按模块统计：约 958 个首方模块、
单文件最大 148 KB、平均 5.7 KB）。所以「把某个库改成懒加载」这条路在启动时间上不成立；
剩下的杠杆只有对首方功能域做代码分割（整块推迟），或依赖 V8 编译缓存（已落地，隔离 −205 ms）。
按 958 个模块的分布估算，逐个功能域推迟每组只省 50–150 ms，全做完约 300–400 ms——
仍低于本机 ±800 ms 的端到端噪声带。这也是「P15 判据（可交互 −30%）在模块层面不可达」这一结论的实测依据。

## 下一步的唯一候选：渲染进程入口 chunk 里的重型依赖（尚未动手）

主进程那条线已经穷尽（见上）。渲染进程不同：入口 chunk `out/renderer/assets/index-*.js`
**9.88 MB**，逐项核对过的重型依赖都在里面：

```
pdfjs 63 处 · mermaid 88 处 · katex 40 处 · three 25 处 · cytoscape 1 处
```

而 `WorkspacePage`（2.4 MB）、`aiden0z-pptx-renderer`、`3Dmol`、`sheet.worker` 都已单独分块——
说明分块机制是好的，问题在这几个库被**入口**静态拖进去了。渲染进程的解析/求值正在
「首次可交互」的关键路径上（`hydratedMs ≈ 976 ms`），所以这条比主进程那 500 ms 更值得动。

`mermaid` 与 `katex` 只经 `components/streamdown/*`（`install-streamdown.ts`、
`streamdown-config.ts`）进来，且 `mermaid.render()` 本身是异步的——这两条具备懒加载条件
（改成首张图/首条公式时再 `await import()`），`pdfjs` 需要先确认预览面是否已按需挂载。

**未做**：这里只记了入口 chunk 的构成与可行边界，没有改代码；判据仍按上面那条——单库 300–600 KB
的推迟，折算到端到端大概率仍在 ±800 ms 噪声带内，需成组处理才可能越过。

### 已落一笔：mermaid 插件改为挂载后加载（2026-12-06）

`AgentMarkdown` 原先静态 `import { mermaid } from '@streamdown/mermaid'`，把这个模块的整条依赖链
（mermaid 运行时 + d3 + 布局引擎）拖进渲染进程入口。现在改为挂载后再 `await import()`，到达前
mermaid 代码块走既有 fallback，到达后把插件换进 `plugins`；两张插件表都是模块常量，
重渲染不会给出新的对象身份。

构建产物读数（同一台机器、同一条 `npm run build`）：

```
入口 index-*.js      9,884,984 → 8,636,036   （−1,248,948 B，−12.6%）
新增 mermaid-*.js        29,550
新增 index-Dl4K3OWX.js 1,230,252   （mermaid 的运行时依赖，按需加载）
```

测试：`components/streamdown` 36 passed，其中新增一例断言「插件换入后确实交给了 Streamdown」
（防止懒加载把图形渲染悄悄丢掉）；`tsc -p tsconfig.web.json` = 0。

**没有做的事**：没有量端到端首次可交互。渲染进程入口少解析 1.25 MB，方向是对的，
但这台机器的端到端噪声带是 ±800 ms，单这一笔大概率仍测不出来——按协议不写「提升 X%」。
katex（经 `katex/dist/katex.min.css` 与 `@streamdown/math`）与 pdfjs 仍在入口，是下一笔。

## 判据改判与守卫（2026-12-06，已拍板）

原判据「首次可交互 −30%（≤1979 ms）」与「长会话滚动 ≥55fps」在本机不可测：前者噪声带 ±800 ms，
后者空转就 42–47 fps。用一个比被测量还大的尺子验收，得到的永远是「测不出来」。改为三项可测量：

| 新判据 | 量具 | 当前读数 |
| --- | --- | --- |
| 启动闭包字节单向下降 | `scripts/perf/startup-closure.mjs`（CI：`Build` 作业 linux-x64 一步） | **17,608,026 B**（main 可触达 7.70 MB / renderer 闭包 8.24 MB / 静态资源 0.86 MB） |
| 主进程 chunk 求值 ≤350 ms | `scripts/perf/ab-chunk-eval.sh` 隔离 A/B，逐对交替 | 冷/热 517→305 ms（四对一致，缓存命中已核） |
| 长任务数 / DOM 节点上限 | 既有 `blockingMs` / `longTaskCount` 探针 + `boundedRenderWindow` 不变式 | 见各波实机读数 |

定义上的两个要点：

- **两个进程两个定义，因为它们的接线方式不同，合成一个数就是说谎。**
  - **main = 可触达字节**：进程能加载的全部模块，不管懒不懒。它的入口是个启动器——`index.js` 里 **55 个
    `require` 全在 `.then(() => require(...))` 里**（构建把 `await import()` 编译成这个形状），
    所以没有任何静态信息能说出"冷启动到底拉了什么"。这条是**代码体积上限**：想加代码，要么删点东西，
    要么在可评审的 diff 里抬高上限。
  - **renderer = 闭包字节**：入口 chunk 加静态 ESM 边。渲染进程的产物把 `import()` 保持为动态，
    所以这一个**确实**量的是冷启动要解析的东西，用 `import()` 推迟一个库会实打实让它下降
    （mermaid 那一笔的 −1.25 MB 就落在这条上）。
- **两条都看不见「首屏必需的东西被挪进懒块」**。这是发版清单里"每波一次真机首屏实跑"存在的理由。

守卫自检：把预算改小 1 字节 → `--check` 退出码 1 并报 `+1 B`；恢复后退出码 0。当前余量 176,080 B。

守卫第一次在 CI 里跑（Nightly run 47673272370，`Build linux-x64`）：

```
2026-12-06T16:55:28Z  startup closure 17607979 B <= ceiling 17782331 B (headroom 174352 B)
```

同一提交本机读 **17,607,969 B**，CI 读 **17,607,979 B**——差 10 B，说明跨机器产物不是逐字节一致
（构建里带了随机器不同的小字符串）。所以上限必须留余量，不能设成"今天多少就是多少"；
容差 1%（176 KB）同时覆盖这条和普通功能增长。

**仍未做的事**：每波发版前必须有一台真机的首屏实跑记录，确认懒块没有把首屏必需的东西挪出去
（字节好看、首屏变慢是这种守卫的已知盲区）。


### 静态分析在主进程走不通（2026-12-06 实测结论）

顺着「启动到底拉了哪些 chunk」往下查，三条证据一致指向同一件事：**主进程的启动成本无法从产物里读出来**。

1. `src/main/index.ts` 里 17 个 MCP server 是 `void import()`，但它们在 `if/else if` 链里——正常启动一个都不执行，
   只有带对应 CLI 参数时才跑（外部客户端的 stdio 模式），所以它们进"可触达"却不进启动。
2. 真正 `await` 的只有 `./single-instance` 与 `./app-startup`，而这两个文件只有 **447 B / 1,437 B**：
   `app-startup` 是个接收注入依赖的编排器，重量全在注入进来的东西上，不在它自己。
3. `index.js` 里 55 个 `require` 全在 `.then(() => require(...))` 里（构建把 `import()` 编译成这个形状）。

结论：**主进程唯一的诚实量具是运行时探针**——在应用达到可交互时刻 dump `require.cache`，
按文件累计字节。静态图只能做体积上限（已做），不能回答"启动拉了什么"。
这一步没做；它需要接到 `scripts/perf/startup-timeline.mjs` 的启动链上（该链已经能解析
`[startup-step]` 与首窗口、可交互时刻），是波 C 里 P15 的下一件事。
