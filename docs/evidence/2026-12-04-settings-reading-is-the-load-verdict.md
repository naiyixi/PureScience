# 设置页的「在不在本机」现在问的是同一个判决（2026-12-04）

## 一句话

`installed` 一直是「缓存里有一个字节数正好相等的文件」，而上一轮之后**载入**那条路会对同一份字节核摘要、不符就具名拒答。
两个面各说各话的结果是：权重被改坏时，设置页写着「在本机」、因此不给下载按钮，读图却报 `weight-checksum-mismatch` ——
用户手上**没有任何一条恢复路径**。本单元让设置页读的就是载入的那个判决。

## 改了哪三处

| 落点 | 内容 |
| --- | --- |
| `src/main/engines/local-parsing-models.ts` | 抽出 `verifyCachedWeightBytes({ path, expectedSha256 })`：五态 `absent / verified / mismatch / unverifiable / unreadable`，**字节数只读不用作短路**。`resolveVerifiedLocalParsingWeight`（载入路径）改为调它，manifest 只查一次。 |
| 同上，`readLocalParsingModels` | 视图由「字节数相符」改成载入判决：`installed = state === 'verified'`，并新增具名字段 `state`（五态之一）。行仍然无 url、无路径。 |
| 同上，类型与头注 | `LocalParsingModelView.installed` 的语义改写；模块头注第三条从「字节数是存在性证据」改成「设置页与载入问同一个问题」。删掉只剩 size 比较的 `installedBytesFor`。 |

界面文案与交互**零改动**：`installed` 为假时，既有的「未安装」徽标与下载控件本来就会出现 —— 这正是恢复路径。

## 真机读数（真 298,662,033 字节资产，本机现取）

资产来自自家镜像 `https://purescience.work/download/models/structure-recognition-primary.zip`（`http=206`，
约 0.55 MB/s），落盘后 `shasum -a 256` = `8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b`，与随包清单逐字符相同；
缓存布局按生产路径 `<root>/engine-weights/structure-recognition-primary/weights.bin`，直接调生产函数
`readLocalParsingModels({ cacheDir, override: <随包清单> })`：

```
GOOD {"installed":true,"state":"verified","bytes":298662033} ms=321
BAD  {"installed":false,"state":"mismatch","bytes":298662033} ms=242
```

- GOOD = 镜像下完的原样字节；BAD = 同一份复制后翻**第 1000 字节**（长度 298,662,033 **不变**）。
  改前那种实现（只比字节数）对 BAD 会答 `installed: true`。
- 一次读表约 **0.24–0.32 s**（含 298 MB 的 sha256 重算）；面板每次打开读一次，不随每次渲染重复。

## 门禁读数（本机）

| 环 | 读数 |
| --- | --- |
| `vitest src/main/engines` | 9 files / **89 passed**（替换 1 例、新增 3 例：同长翻字节、非常规文件、坏字节→下载修复→verified） |
| 同次加上 `LocalParsingModelsSection.render.test.tsx` | 10 files / **93 passed** |
| 全量 `vitest run` | **1582 files / 19,740 passed / 232 skipped / 0 failed**（EXIT=0，549.9 s） |
| `typecheck:node` / `typecheck:web` | **0 / 0** |
| `eslint --no-cache` 两个改动文件 | 0 error / 0 warning |
| `bash scripts/pre-push-checks.sh` | EXIT=0（敏感词零命中、脚本入口全可解析） |
| 变异①：`installed: true` 恒真 | **2 例红**（同长翻字节、非常规文件） |
| 变异②：摘要比较换成 `bytes <= 0`（等于只认「非空」） | **3 例红**（同长翻字节、修复回路、载入路径那条既有用例） |

## 边界（具名）

1. **没有真窗口读数**：本轮「真机」是真实字节 + 真实缓存布局 + 生产函数，不是点开设置页看到徽标翻转。
   装机版判据：把缓存里那份权重改一个字节 → 设置页该行应从「在本机」变成「未安装」且出现「下载并校验」。
2. **界面不说「为什么」**：徽标只有两态（在本机 / 不在本机），`mismatch` 与 `absent` 在屏幕上同一句话。
   五态已在 `state` 字段与 `data-*` 之外可读，但写进文案要动 9 语文案（会话当前正占着 `i18n/**`），本单元没动。
3. **代价是每次读表每条已缓存模型一次哈希**：298 MB 约 0.24–0.32 s（本机）；多条模型并行，暂未加 mtime+size 记忆化。
4. `unverifiable` 在这个视图里取不到（行只来自可用清单的条目，摘要必然存在）；类型上仍保留，因为 `verifyCachedWeightBytes`
   的两个调用方共用同一个类型。

## 复跑命令

```bash
npx vitest run src/main/engines src/renderer/src/pages/settings/LocalParsingModelsSection.render.test.tsx
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web
npx eslint --no-cache src/main/engines/local-parsing-models.ts src/main/engines/local-parsing-models.test.ts
```
