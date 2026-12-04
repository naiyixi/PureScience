# 权重下载先问自家镜像：原来这条流式路径把 origin 排在前面，而 origin 在本网络 45 秒连不上

> 2026-12-04（执行器轮）。接 §三百七十九 §四②：清单 `url` 只写 GitHub 资产，客户端会重写到镜像 ——
> 「两者都可用时选谁、镜像 404 时要不要回落」。本单元把答案写进代码，并用真机读数定序。

## 一 缺口：两条下载路径的顺序不一致

仓库里有两条带摘要的回退路径：

| 路径 | 使用者 | 原先的顺序 |
| --- | --- | --- |
| `downloadWithMirrorFallback`（可续传） | 笔记本运行时语言包（~100 MB/个） | 自家镜像 → origin → 第三方 |
| `streamWithMirrorFallback`（流式落地） | **模型权重**（298,662,033 字节） | **origin → 自家镜像 → 第三方** |

`VENDOR_MIRROR_HOSTS` 上方的注释写明口径：「Its bytes are ours, so it may be asked BEFORE the origin…
Third-party mirrors stay strictly after the origin」。流式那条没照这条规则做，于是同一个应用里，
运行时包先问自家、权重先问 GitHub。在中国网络里 GitHub 正是慢的那一跳（`model-weight-cache.ts`
的注释自己记着「a first run spent 30 s of manifest timeout before reaching a proxy」）。

## 二 交付：流式路径改成「自家优先」，并保持「第三方严格在 origin 之后」

`src/main/net/source-mirrors.ts` 的 `streamWithMirrorFallback`：

1. 调用方**带摘要**时，先问 `vendorMirrorCandidatesFor(url)`（即 `purescience.work` 上同一字节），成功就返回
   `via: <host>`；
2. 自家这一跳失败（含 404 —— 新 tag 还没推到镜像）⇒ 删掉残留、**回落 origin**，这才是「镜像没这份文件」的出口；
3. origin 也失败 ⇒ 才轮到第三方代理，且**不再重试自家副本**（它已经问过，重试只会拉长同一次故障）；
4. 不带摘要 ⇒ 只问 origin（与改动前逐字一致；无摘要不问任何人）。

顺序与可续传那条现在一致，两条路径不再对「谁可信、谁在慢的那一跳」给出相反答案。

## 三 读数（真机，2026-12-04 13:2x CST）

同一资产、同一个 1 MiB Range，两台主机：

```
$ curl -r 0-1048575 https://purescience.work/download/models/models-v1/structure-recognition-primary.zip
http=206 bytes=1048576 t=1.768001s speed=593085B/s

$ curl -r 0-1048575 https://github.com/naiyixi/PureScience/releases/download/models-v1/structure-recognition-primary.zip
curl: (28) Connection timed out after 45141 milliseconds
http=000 bytes=0 t=45.153519s speed=0B/s
```

真跑改动后的函数（不是单测桩，是真 `fetch` + 真落盘，摘要取随包清单里那条）：

```
ASSET https://github.com/naiyixi/PureScience/releases/download/models-v1/structure-recognition-primary.zip
VIA purescience.work
ASKED https://purescience.work/download/models/models-v1/structure-recognition-primary.zip
BYTES 1048576
✓ real network: our copy answers first and the origin is never asked 1930ms
```

⇒ 只问了一次，问的是自家那份；origin 一次都没被碰。改动前同一场景会先付 origin 那 45 秒（或 30 秒
停滞守卫），再回落到镜像。

门禁（本机现取）：`src/main/net` + `src/main/engines` **17 files / 180 passed**（含新增四条顺序用例：
自家优先、自家 404 回落 origin 且先删残留、无摘要只问 origin、全失败时顺序为
`purescience.work → github.com → gh-proxy.com → ghfast.top`）；`typecheck:node` **0**、`typecheck:web` **0**；
改动三文件 `eslint --no-cache` **0**。

## 四 边界与具名未办

1. **「自家 404 → origin 成功」没有真网络样本**：本网络到 GitHub 45 秒超时（上面那张表），只能由单测的
   假 streamer 覆盖。真样本要在一个能直连 GitHub 的网络里取。
2. **没有打包版读数**：判据仍是装机版日志里 `via: purescience.work` 且路径含 `/download/models/models-v1/`；
   本机取到的是函数级真调用，不是打包应用的。
3. **非中国用户的代价**：现在他们也会先问我们的主机（298 MB/次）。这与运行时语言包那条早已做的选择一致
   （同一条 `downloadWithMirrorFallback` 顺序），但确实是带宽从 GitHub CDN 挪到了自家主机 —— 记在这里，
   不是「没有代价」。
4. 镜像主机若整体不可达（被墙/DNS 失败），每次下载多一跳失败；origin 仍在后面兜底。
