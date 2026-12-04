# 载入前的权重也核摘要（2026-12-04）

## 一句话

`local-parsing-models.ts` 的头注一直写着「摘要在**取出时**与**载入时**都校验」，但载入这条路只做了
`existsSync`：下载那条早就核了，载入这条没有。298 MB 权重被人改一个字节，引擎照跑。
本单元把第二半补上，并让「不符」成为一次具名拒答，而不是静默继续或回落到引擎自己的私有副本。

## 改了哪三处

| 落点 | 内容 |
| --- | --- |
| `src/main/engines/local-parsing-models.ts` | 新增 `resolveVerifiedLocalParsingWeight()`：读随包清单里这条资产的 `sha256`，对磁盘上的字节**重算**，返回五态 `absent / verified / mismatch / unverifiable / unreadable`。不把「字节数相符」当成「字节正确」。 |
| `src/main/engines/structure-recognition.ts` | 权重解析从同步 `defaultWeights`（只 `existsSync`）改成异步 `planProductWeights()`：`mismatch` ⇒ 该引擎具名拒答（`weight-checksum-mismatch`）、**不跑引擎**、**不回落到引擎私有副本**；`unreadable` ⇒ `weight-unreadable`；`absent` / `unverifiable` 维持原行为（产品没有可比较的字节，替它下结论不是诚实）。摘要计算与图渲染并行；调用方显式给出的路径仍优先（装配/测试缝）。 |
| 同上，清单查找 | `deps.resourcesPath ?? process.resourcesPath` 这一档必须留着：打包版清单在 `<resourcesPath>/model-weights/manifest.json`，与 `app.asar` 平级。少了它，打包版永远 `unverifiable`，校验只在开发机成立。 |

## 真机读数（真 298,662,033 字节资产，本机现取）

夹具：把从自家镜像下完的整份权重按真实缓存布局（`<root>/engine-weights/structure-recognition-primary/weights.bin`）
放好，另一份复制后翻**第 1000 字节**（长度不变，只比字节数的实现会放行），直接调生产函数：

```
REAL-GOOD {"state":"verified","bytes":298662033,
           "sha256":"8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b"} hashMs=356
REAL-BAD  {"state":"mismatch",
           "expectedSha256":"8ebc7db18fffac7e71a2cf8487708053620d124846bc9502eddac1283b431d2b",
           "actualSha256":"d14ab8ffc955d2bff4bce0ed6bdecd98736e7dd3cf2d2c91aa8c4f20b8e23f1d"} hashMs=365
```

- `sha256` 与 `resources/model-weights/manifest.json` 里那条逐字符相同。
- 一次 298 MB 的重算约 **0.36 s**；它跑在渲染并行的那一侧，不额外挡住一次读图。
- 探针文件跑完即删（`__real-weight-probe` 曾以 `.local.test.ts` 命名，但仓库的 vitest 配置**排除**了
  `*.local.test.ts`——用这种名字的探针根本不会被跑到，这是这一轮踩到的坑，记在这里）。

## 门禁读数（本机）

| 环 | 读数 |
| --- | --- |
| `vitest src/main/engines` | 9 files / **87 passed**（新增 14 例） |
| `typecheck:node` / `typecheck:web` | **0 / 0** |
| `eslint --no-cache` 四个改动文件 | 0 error / 0 warning |
| 变异①：摘要比较恒真 | **3 例红**（解析器 mismatch、计划器 mismatch、端到端拒答） |
| 变异②：去掉拒答分支（照旧跑引擎） | **1 例红**（`expected 'read' to be 'failed'`） |

## 边界（具名）

1. **没有打包版读数**。真机判据：装机版点开一张图，日志/上屏出现 `weight-checksum-mismatch`（把缓存里那份
   权重改一个字节即可复现）。本轮的「真机」是真实字节 + 真实缓存布局 + 生产函数，不是真窗口。
2. **JSON 不是「已核验」**：`installed`（设置页那份）仍然只是「字节数相符」，这一轮没有改它的语义 ——
   那是给设置页的读数，写明「presence」，不要与载入闸门混为一谈。
3. **`unverifiable` 不拒**：清单缺失/无条目时没有可比对的摘要，此时拒答等于替一个产品不拥有的资产下结论。
   这是取舍，不是遗漏。
4. 新增的摘要重算每次读图一次；如果将来同一会话反复读图且读数明显变慢，可加按 mtime+size 的记忆化 ——
   本轮没有做，避免先把「每次现算」这条正确性牺牲掉。

## 复跑命令

```bash
npx vitest run src/main/engines
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web
npx eslint --no-cache src/main/engines/local-parsing-models.ts \
  src/main/engines/local-parsing-models.test.ts \
  src/main/engines/structure-recognition.ts \
  src/main/engines/structure-recognition.test.ts
```
