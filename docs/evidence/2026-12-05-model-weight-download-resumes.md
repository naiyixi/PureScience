# 2026-12-05 · 299 MB 权重下载会续传：一次掉线不再从 0 重来

> 对象：M2「本地解析模型资产」里那条一直没兑现的**可续下载**（`docs/plan-2026-09-30-v1.77.0-search-models-skills.md`
> 第 155 行的验收写的是「可下载/校验/卸载；落地后断网可用」）。
> 本笔只改**下载这条路**，不碰设置页与卸载（那两处在会話在制的 `src/main/settings/**` 里）。

## 一 改前的读数：掉一次，从头再来

`src/main/engines/model-weight-cache.ts` 的流式路径有三条各自独立的决定，合起来等于「不可续传」：

| 位置（改前） | 行为 |
| --- | --- |
| `catch` 分支 | `rm(partial)` —— 任何失败都把已有的字节删掉 |
| `streamWithMirrorFallback` | 换源前 `remove(destPath)` —— 这是对的（不能把两台主机的字节拼成一份），但意味着换源必然从 0 开始 |
| 本模块自己的 `streamWithChromium/streamWithFetch` | 每台主机**只尝试一次**，没有 `Range`，也没有重试 |

⇒ 国内网络上 299 MB 的一次中途断流（`net::ERR_CONNECTION_RESET`、30 秒静默、Wi-Fi 切换）等于把已下完的部分全部作废。
这正是「可续下载」在验收里写着、而产品里没有的那一格。

**判据不是读代码得出的**：本项目早就有可续传的共用核心 `src/main/net/resilient-download.ts`（Range + 退避重试 + 停滞守卫 +
流式摘要），装机包更新（`src/main/update/downloader.ts`）与 notebook 运行时（`notebook/provisioner.ts`）都走它；
权重这条路另写了一套，且没有续传。本笔把它接到同一条核心上。

## 二 交付

| 文件 | 内容 |
| --- | --- |
| `src/main/engines/model-weight-cache.ts` | 删掉私有的 `streamWithChromium` / `streamWithFetch` / `createStallGuard`（~150 行）；`streamOnce` 改为调 `resilientDownload`（Range 续传 + 退避 + 停滞守卫），`resolveFetch()` 惰性取 Electron `net.fetch`（保留 Chromium 的代理与系统设置），非 Electron 环境回落全局 fetch；`downloadModelWeightsStreaming` 在开跑前与每个失败出口都删掉 partial **和** 核心的 `<partial>.part` 临时件 |
| `src/main/net/source-mirrors.ts` | `StreamAttempt` 与 `streamWithMirrorFallback` 的 `opts` 增加 `expectedSize` 并原样传给每一次尝试（短读可被判为失败而不是被当成完整件）；三个调用点同步 |
| `src/main/engines/model-weight-cache.test.ts` | 新增 3 例（真 socket）：① 掉线后续传（第二次请求的 `Range` 必须正好从最后一次落盘的字节开始）；② 主机忽略 Range 时从 0 重来且落地字节仍等于公布的那份；③ 上一次运行残留的临时件**不被续传**（来源不明，不能拼接）。删掉 `createStallGuard` 的两例（守卫已归核心，核心自己有覆盖） |
| `src/main/net/source-mirrors.test.ts` | 两条断言补上第三个实参（`opts` 现在会传下去） |

**预算刻意为这条路单独定**（写在代码注释里，不是隐含的）：

- `maxRetries: 2`（共 3 次尝试）—— 299 MB 掉线值得续，但镜像链最多有 4 台主机；核心默认的 5 次重试乘上去会让人等半小时才轮到下一台。
- `stallTimeoutMs: 30_000` —— 这是这条路改前的数字。更新器的 60 s 适合「只有一台主机、没有后备」的场景；有后备链时，一台主机的长静默不该变成长等待。

## 三 读数（本机现取）

| 项 | 读数 |
| --- | --- |
| `npx vitest run src/main/engines src/main/net` | **17 files / 194 passed** |
| 新增 3 例（真 socket、真 `Range`） | 全绿；断言里第二次请求的 `Range` 分别是 `bytes=1048576-`（掉线续传）与 `bytes=524288-`（忽略 Range 的主机） |
| 变异 ① 把 `maxRetries` 置 0（即回到「一次尝试」） | 掉线用例 **红**：`TypeError: terminated / UND_ERR_SOCKET`，bytesRead 1,048,744 —— 改前的形状就是这条红 |
| 变异 ② 去掉开跑前对残留临时件的清理 | 「残留件不被续传」用例 **红**（第一次请求带上了 `Range`） |
| `eslint --no-cache` 四个文件 | 0 error / 0 warning |
| `tsc --noEmit -p tsconfig.node.json` | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 真机（真镜像、真字节，见 §四） | **通过**：第一趟 8,404,541 字节处断，第二趟 `206` + `range: bytes=8388157-`，落地 298,662,033 / 摘要一致 / 线路 1.0001× |

## 四 真机读数：真 298,662,033 字节，第一趟在 8 MiB 处掉线

脚本（跑完即删，不入库）：`src/main/engines/model-weight-resume.real-machine.test.ts`。
它把全局 `fetch` 包一层：**第一趟**把正文交到约 8 MiB 才让流失败（模拟掉线），之后原样放行。
下载的 URL 是随包清单里那条 `https://github.com/naiyixi/PureScience/releases/download/models-v1/structure-recognition-primary.zip`，
应用自己的镜像规则会先问 `purescience.work/download/models/models-v1/…`（真机现取：该镜像对 `Range` 回 **206 +
`content-range: bytes 100000000-100000099/298662033`**，代理 `gh-proxy.com` 同样回 206；GitHub 直连 302 之后也回 206）。

真实读数（`/tmp/mw-resume-reading.json`，2026-12-05 03:16–03:29 CST，本机 macOS + 国内网络）：

| 项 | 读数 |
| --- | --- |
| 第一趟（模拟掉线） | `200`，无 `Range`；正文交到 **8,404,541** 字节后流被销毁 |
| 第二趟（续传） | **`206`**，请求头 **`range: bytes=8388157-`**，交 **290,273,876** 字节 |
| 落地 | `298,662,033` 字节（= 清单 `bytes`） |
| sha256 | `8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b`（与清单逐字符一致） |
| 全程耗时 | **723,278 ms**（12 分 3 秒，≈413 KB/s，这条链路本轮的实测速率） |
| 线路字节 | 298,678,417 = 载荷的 **1.0001 倍**（从 0 重来会是 ≈2 倍） |

读数的两条细节，都是「磁盘是权威」的证据而不是巧合：

- 第一趟**交接**了 8,404,541 字节，而续传起点是 **8,388,157** —— 差 16,384（一个 chunk）。掉线那一刻最后一个 chunk 还没被 write 确认，
  所以核心按 `.part` 在磁盘上的实际尺寸续传，而不是按它在内存里数过的字节。这正是 `offset !== hashSeededTo`
  那条重播种分支存在的理由。
- 第一趟只花了 1 秒级的时间就断（`cutAfter` 8 MiB），第二趟把剩下的 290 MB 一口气跑完；两趟的 `handed` 相加恰好等于载荷
  （8,404,541 + 290,273,876 = 298,678,417，多出的 16,384 就是上面那一个未确认 chunk）。

这个用例原先只断言「落地字节与摘要对 + 至少两次请求」——**从 0 重来也能过**。已改成同时断言
「某次后续请求的 `Range` 起点 > 0」与「线路总量 < 载荷 + 2×切点」，否则这条读数证明不了续传。

边界（具名）：

- 续传的范围是**同一来源的重试链内**（最多 3 次尝试）。换源一律从 0 开始：两台主机的字节拼在一起，即使摘要能把它抓下来，
  也已经白付了一整趟带宽；这是镜像回退代码里原有的规矩，本笔没有放松。
- 进程崩溃留下的临时件**不被续传**（没有记录它来自哪台主机），下一次尝试会先删掉它 —— 代价是崩溃那一次要重下，
  收益是永远不会把两台主机的字节拼成一份权重。
- `expectedSize` 让「提前关流」被判成短读并重试；如果某个 CDN 去掉了 `Content-Length`，这条判据失效，此时只有摘要能兜住。
- Windows 未测：逻辑在共用核心里，但本机只有 macOS。

## 五 下一步

1. 设置页的真窗口读数（③卸载保留派生结果 / ④重装零下载 / ⑤断网复跑）仍卡在会话在制的 `src/main/settings/**`，不在本笔范围。
2. 「跨进程续传」若要成立，得在临时件旁边记下来源（URL/主机），并且只对同一来源续 —— 这是产品取舍，不是本笔能顺手加的。
