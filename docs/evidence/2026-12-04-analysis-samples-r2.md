# 三类分析样例：跑到 R2 的读数（P11 / N20）

日期：2026-12-04
环境：macOS 27.0.1 / arm64；隔离运行根 `/tmp/ps-p11/runtime`（`default-python` 的克隆 + 其 lock 命名的全部 tarball），
未改动用户的 `~/.purescience`

## 1. 结论一句话

三个样例（描述统计 / 差异表达 / 生存分析）在同一台机器上各跑两遍、输出**字节一致**，用应用自己的
`gradeReproduction` 判定为 **R2**（R0→R1→R2 全达），唯一缺口是 `no-third-party-attestation` —— 即
R3 没有被声称。

## 2. 怎么跑出来的

```bash
bash scripts/stage-sample-runtime.sh default-python /tmp/ps-p11/runtime   # 克隆环境 + 从本机两处缓存 stage tarball
bash scripts/fetch-sample-tarballs.sh                                     # 补 11 个本机确实没有的，按 lock 的 md5 校验
node scripts/run-analysis-samples.mjs --runtime-root /tmp/ps-p11/runtime
```

harness 走的是应用自己的模块（esbuild 打包后 import，electron 打桩）：`exportEnvironmentLock`
读已装 prefix 出 lock、`listCachedPackageFiles` 数与 lock 对得上的缓存文件、`gradeReproduction`
按事实判级。脚本只负责**执行**——用该环境的解释器把样例跑两遍。

## 3. 读数

环境：`default-python`，lock **498 包**，本机缓存 **498**，缺 **0**。

| 样例 | 输入 | 运行 | 两遍一致 | 级别 | 缺口 |
| --- | --- | --- | --- | --- | --- |
| 描述统计 | iris 150 行、3×50 | 34.6 s（首跑含 numpy/pandas 冷启动） | 是 | R2 | `no-third-party-attestation` |
| 差异表达 | WDBC 569 行（212 恶性 / 357 良性）、30 特征 | 1.1 s | 是 | R2 | 同上 |
| 生存分析 | NCCTG 肺癌 228 行、165 事件 | 1.8 s | 是 | R2 | 同上 |

样例读数（真解释器算出来的，不是复述文档）：

- 描述统计：setosa 瓣长 mean **1.462**、sd **0.1737**、median **1.5**；ANOVA 与两两 Welch t（BH）全部输出
  在 `outputs/descriptive.json`
- 差异表达：q<0.05 共 **27 / 30** 个特征；最强 `worst perimeter`（恶性 141.3703 vs 良性 87.0059，
  log2 比值 **0.7003**）
- 生存分析：女性中位 **426 天**（365 天生存率 0.5265，CI 0.4036–0.6353）、男性中位 **270 天**（0.3361，
  CI 0.2527–0.4213）；log-rank χ² **10.3267**、p **0.00131**；Cox sex HR **0.5754**（CI 0.4142–0.7994）、
  c-index **0.6371**（n=227，`ph.ecog` 有缺失）

## 4. 本轮修掉的真缺陷：缓存只数了顶层

第一版 harness 对 `default-python` 报：

```
env default-python: 498 packages, cached 0, missing 498
grade R0   gaps environment-capture-incomplete
```

而本机 `pkgs/` 下实际有 **1168 个 `.conda`**。根因在 `src/main/notebook/environment-lock-export.ts`
的 `listCachedPackageFiles`：它只 `readdirSync` 顶层，而顶层只有 `cache`、`https`、`urls.txt` 三项 ——
micromamba 把 tarball 存在 `pkgs/https/<host>/<channel>/<subdir>/<name>.conda`，应用自己 seed 的才在顶层。

这个列表正是 `offlineRestorable` 的唯一依据，所以后果是：**一台包全在的机器被判成"无法离线还原"**。
修法：同一函数改为有界遍历（深度 7、不跟软链、任一层读不到就放弃该分支）。修完同一台机器读数为
`cached 466 / 498`（差的 32 个是真缺），再由 `fetch-sample-tarballs.sh` 按 lock 里的 URL 与 md5 补齐到
**498 / 498**。

不修这一处，P11 的 R1 会永远拿不到，而原因与样例、与环境都无关。

## 5. 边界（这份证据不说明什么）

- **R3 没证**。三个样例都是同一台机器重跑一致；换一台机器重跑一致的证词不存在，缺口如实报
  `no-third-party-attestation`。
- **没有重跑 498 包的断网 `create`**。R1 读的是 lock 里有没有欠账（已 498/498），断网重建的机制在
  `docs/evidence/2026-12-04-lock-export-offline-rebuild.md` 里对 84 包的环境验过；把这个 498 包环境
  再解一遍会再占约 4.5 GB 且耗时十几分钟，本轮没做，不声称做过。
- **执行者不是应用的 notebook 通道**。harness 用环境里的解释器跑样例；应用内 bind runtime →
  `notebook:execute` → 导出案例包那条链路尚未接线，是 P11 之后的一段。
- 描述统计首跑 34.6 s 是冷启动（numpy/pandas/lifelines 首次 import），不是分析本身慢；复跑在 1–2 s。
