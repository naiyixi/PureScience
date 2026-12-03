# 权重在镜像上，而且真的下载并校验通过 —— 上一轮那个 404 量错了路径

日期：2026-12-04（执行器轮）
起因：计划档 §三百七十七 / `docs/plan-2026-12-04-two-decisions-before-w1.md` 把 M2 的真阻塞写成
「权重只能从 GitHub 取」，依据是「镜像取模型 = 404」。本轮复核发现那个 404 量的是**客户端从不使用的路径**。

## 一 三条 URL（本机现取，2026-12-04 06:06 CST）

| URL | 读数 |
| --- | --- |
| `https://purescience.work/download/models/structure-recognition-primary.zip` | **200**，`content-length: 298662033`，`last-modified: 2026-11-23 14:37:16 GMT` |
| `https://purescience.work/download/models-v1/structure-recognition-primary.zip` | **404**（上一轮量的是这一条） |
| `https://purescience.work/download/runtime/osx-arm64-manifest.json` | 200 / 1,510 B（同一套 `/download` 机制，已知可用） |

客户端重写规则在哪：`src/main/net/source-mirrors.ts` 把
`github.com/naiyixi/PureScience/releases/download/models-v1/<file>` 重写成
`https://purescience.work/download/models/<file>`（runtime 同理走 `/download/runtime/<file>`）。
即**应用要的是 `models/`，不是 `models-v1/`** —— 上一轮把资产 tag 名直接拼成了 URL 路径，所以看到 404。

## 二 生产路径真跑一次（不是 curl，也不是单测）

夹具：把 `downloadLocalParsingModel`（生产入口）用 esbuild 打包后在 Node 里跑，`cacheDir=/tmp/ps-model-cache`，
`consent: true`，清单用仓里那份 `resources/model-weights/manifest.json`（`override`）。

```
{
  "status": "downloaded",
  "modelId": "structure-recognition-primary",
  "verifiedSha256": "8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b",
  "message": "已下载并校验通过（经镜像 purescience.work），可在本机离线使用。",
  "path": "/tmp/ps-model-cache/engine-weights/structure-recognition-primary/weights.bin",
  "bytes": 298662033,
  "seconds": 724
}
```

独立复核（不经过模块的校验器）：

```
$ shasum -a 256 …/weights.bin
8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b
$ stat -f %z …/weights.bin
298662033
```

⇒ 字节数与清单相等、摘要与清单 `sha256` 逐字符相等，且 `via = purescience.work`：**字节是镜像给的**。
按「下载 + `modelWeightPath` 落盘 + 重哈希等于 `8ebc7db1…`」这条判据，M2 的 S1 在本机（主要市场网络）
**已经走通**。

## 三 网络读数的窗口性（别把一次坏窗口读成永久事实）

| 时间 | 目标 | 读数 |
| --- | --- | --- |
| 12-03 23:xx（上一轮） | GitHub range 2 MiB，90 s | 0 字节（exit 28） |
| 12-04 06:17（本轮） | GitHub range 2 MiB | **206**，2,097,152 B / 3.11 s ≈ 674 KB/s |
| 12-04 06:06（本轮） | 镜像 range 5 MiB | 206，5,242,880 B / 11.84 s ≈ 443 KB/s |
| 12-04 06:08–06:20（本轮） | 生产路径整包 | 298,662,033 B / 724 s ≈ 412 KB/s，`via=purescience.work` |

同一个 URL 一天之内从「0 字节」到「674 KB/s」，说明那是**窗口**而不是通道性质；而整包 724 s 里 origin
那一段只占几秒（字节在进程启动约 20 s 内就开始增长，且最终 `via` 是镜像）⇒ 现有的
「origin → 自家镜像 → 三方代理」顺序在这台机器上是可用的，**不需要改顺序**。

## 四 仍然没解决的那一格（具名）

镜像里这份字节**不是本仓库任何 workflow 放上去的**：`grep -rn "download/models" .github/` 零命中，
`mirror-to-website.yml` 只按 `v*` tag 生成 `version.json` 与 update feed（对 `models-v1` 直跑会把
「最新版」写成模型 tag）。11-23 那次上传是人手工做的 ⇒ **下一次换权重版本没有可重复的发布路径**。
这是「可重复性」缺口，不是「市场不可用」缺口；处置见计划档 §三百七十八。
