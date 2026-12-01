# 发版被一行没有重试的 manifest 请求掀翻（2026-12-01）

## 一 发生了什么

`Release` `46653297859`（tag `v3.1.1` → `8cc82d975`，13:08Z 起）在 `build / Build macos-arm64`
（job `142678023131`）第 14 步 `Prewarm the managed runtime pack` 上 **failure**，第 15 步起的
P0 / 视觉 / a11y / 冒烟全部 `skipped`，最终 `Enforce platform certification` 随之 failure。日志逐字：

```
2026-12-01T13:49:21.0976130Z prewarm: FAILED https://github.com/naiyixi/PureScience/releases/download/runtime-v1/osx-arm64-manifest.json returned HTTP 618
2026-12-01T13:49:21.1906330Z ##[error]Process completed with exit code 1.
```

对照事实（同一 run、几乎同一分钟）：

| 证据 | 读数 |
| --- | --- |
| `build / Build windows-x64` 的第 14 步 `Prewarm the managed runtime pack` | **completed / success** |
| `runtime-v1` 这个 Release 的资产清单 | 24 件齐全，含 `osx-arm64-manifest.json` |
| 重试行为 | **没有**：脚本在第一次非 2xx 就抛，整步 0.5 秒结束 |
| 本笔之前几趟 Release 的红 | 都不是这一处（三趟都红在 `Verify` 的 `Test (with coverage)`，已由 `8cc82d975` 修掉） |

⇒ 这不是「包没发」，也不是「路径写错」：同一个 tag、同一份资产，同一趟里 Windows 取得到、arm64 取不到。
这是 **发布资产 CDN 的瞬时 5xx/6xx**（GitHub 这次回的是非标准的 `618`）。

## 二 真正的缺口：重试只覆盖了归档，没覆盖 manifest

`scripts/verify-runtime-bundle.mjs` 里 `prewarmRuntimePack` 的归档下载有 `maxAttempts = 3` 的重试循环
（每次清 `.part`、核 sha256），但 **manifest 那一次 fetch 是单发的**：

```js
const manifestResponse = await fetchImpl(runtimeManifestUrl(...), { cache: 'no-store' })
if (!manifestResponse.ok) throw new Error(`${...} returned HTTP ${manifestResponse.status}`)
```

于是「一次 CDN 抖动」＝「一个平台的整条发版线死掉」，而且失败点发生在任何归档之前，
`P0`、a11y 车道、视觉回归、冒烟一个都没跑 —— 一个 5xx 把整趟认证全部换成 skipped。

## 三 改法（一个共享的取 manifest 函数，两条调用点都过它）

| 文件 | 内容 |
| --- | --- |
| `scripts/verify-runtime-bundle.mjs` | 新增 `fetchManifestJson`：`5xx/6xx` 与网络级拒绝（fetch 自己抛）**重试 3 次**，退避 `1s × 次数`；`4xx` **第一次就抛**（真没发布必须立刻具名红，不该花三次等待把它说成「偶发」）。`verifyRuntimeBundle` 与 `prewarmRuntimePack` 都改走它，参数 `attempts` / `delayMs` 可注入（测试用） |
| `scripts/verify-runtime-bundle.test.ts` | 新增 3 条：prewarm 遇 `618` → 第 3 次成功（`manifestCalls === 3`）；prewarm 遇 `404` → 只请求 1 次、直接抛 `HTTP 404`；preflight（`verifyRuntimeBundle`）遇 `618` → 第 2 次成功。原「fails closed on an unavailable manifest」补一条 `toHaveBeenCalledTimes(1)`，把「4xx 不重试」钉住 |

判据不变：manifest 仍每次从网络取，仍按它的 `sha256` 决定用不用缓存；没有放宽任何校验。
变的只有「一个瞬时状态码该不该等于整条线失败」。

## 四 本机读数

| 门 | 读数 |
| --- | --- |
| `npx vitest run scripts/verify-runtime-bundle.test.ts` | **10 passed**（改前 7） |
| 变异：把 `MANIFEST_ATTEMPTS` 改回 1 | 重试用例 **1 failed**（`expected 3, received 1`）；恢复 → 10 passed |
| scoped `eslint --no-cache` 两个文件 | 0 problem |
| `typecheck:node` / `:web` | 0 / 0（`NODE_OPTIONS=--max-old-space-size=8192`） |

## 五 边界（具名）

1. **这条改动救不了当前这趟 `v3.1.1`**：tag 指向 `8cc82d975`，那棵树里的脚本还是单发版。当前这趟要
   靠「整条 run 重跑」拿到绿；若重跑仍在同一行 618，那才说明不是瞬时，届时才把 tag 指到带本修复的提交。
2. 重试只覆盖「取 manifest」和原有的「取归档」两处；`Preflight`（`verifyRuntimeBundle`）走的也是同一函数，
   因此它同样不再被一次 5xx 判死 —— 但它在 Release 里跑在 `ubuntu-latest`，本次并没有红，属于同类预防而非本次证据。
3. `618` 是 GitHub 自己的非标准码，含义没有官方文档；这里按「≥500 即可重试」处理，不针对某个具体码写分支。
4. 没有把重试次数调高到 5 次以上：manifest 只有几百字节，3 次 ×（1s,2s）足够覆盖一次 CDN 抖动，
   再多只会拖长一条真正缺失的路径的失败时间。
