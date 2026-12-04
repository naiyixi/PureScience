# 两个拍板项（W1 开工前）—— M2 的真阻塞是「权重只能从 GitHub 取」，内核回收是真会改用户可见行为

> 日期：2026-12-04（执行器轮）。三轴档 §五 与计划档 §三百七十六 §五② 要求这两条在 W1 开工（12-05）**前**
> 摆到台面上。本档只做三件事：**核实现状（逐条给锚点）**、**给读数**、**把决策收敛到一句话**。
> 不做的事：不改产品行为、不写「等决定」的代码（无消费者的死代码本仓禁止）。

## 一 M2 本地解析模型资产

### 1.0 更正（2026-12-04 06:2x，同日复核）—— 上一版这一节的核心读数量错了路径

本节 1.2 第 3 行写「镜像 `…/download/models-v1/…` → 404 ⇒ 主要市场取不到」。复核发现：客户端
（`src/main/net/source-mirrors.ts`）把 `releases/download/models-v1/<file>` 重写成
`https://purescience.work/download/models/<file>`，**从不用 `models-v1` 作路径**；那条 404 是我把资产 tag 名
直接拼成路径量出来的。按客户端的真路径再量：

| URL | 读数 |
| --- | --- |
| `https://purescience.work/download/models/structure-recognition-primary.zip` | **200**，`content-length: 298662033`，`last-modified: 2026-11-23 14:37 GMT` |
| `…/download/models-v1/…`（上一版量的） | 404 |

并且用**生产入口**（`downloadLocalParsingModel`）真跑了一次：`status=downloaded`，`via=purescience.work`，
298,662,033 B，724 s（≈412 KB/s），`verifiedSha256` 与清单 `8ebc7db1…3b431d2b` 相等（`shasum -a 256` 独立复核同一值）。
⇒ **选项 A（挂镜像）在 11-23 就已经事实上完成了**，M2 不再需要「A 还是 B」的拍板；本档下面的 1.3/1.4 保留为
当时的判断记录，但其中「必失败」的前提已被现取读数推翻。证据：`docs/evidence/2026-12-04-model-weight-reachable-via-mirror.md`。

仍然存在的缺口（不是市场可用性，而是**可重复性**）：镜像里这份字节不是本仓库任何 workflow 放上去的
（`grep -rn "download/models" .github/` 零命中；`mirror-to-website.yml` 只按 `v*` tag 生成 version.json 与 feed），
下一次换权重版本仍得人工上传。这一条降级为「工程债」，排在 S2 之前。

**2026-12-04 08:2x 收口（同一执行器，当轮落地）**：`scripts/push-runtime-mirror.sh` 现在认识 `models-*` 家族 ——
摘要只从这份随包清单取、以**远端重算 sha256** 判「已经在远端」、清单里没有条目的资产具名拒绝、且不写
`version.json`/update feed。对 `models-v1` 真跑：`have … (sha256 matches the manifest)` +
公网 `200 / 298662033`，未重传；读数与命令见 `docs/evidence/2026-12-04-model-weight-mirror-repeatable.md`。

### 1.1 现取事实（与 10-03 那份顺延档已不相同）

| 事实 | 锚点 |
| --- | --- |
| 清单**已随包发布**，一条：`structure-recognition-primary`，298,662,033 B，`sha256=8ebc7db1…3b431d2b`，CC-BY-4.0，`publisher=PureScience`，`publisherMd5=de78c966…`（作者方自己的校验和，作交叉核对） | `resources/model-weights/manifest.json`；`scripts/check-model-weight-manifest.mjs` 在 pre-push 里跑（本轮 EXIT=0） |
| 校验式下载原语**已在生产路径上**（不是无消费者）：无 64 位十六进制摘要即拒、取回后重哈希不符即拒 | `src/main/engines/model-weight-cache.ts`（442 行）；`src/main/engines/local-parsing-models.ts:70` 把清单条目映射成原语 spec |
| 设置面板**有真入口**：清单三态（absent / invalid / usable）、每条的「本机有没有（字节数相等 ≠ 摘要校验，模块头写明）」、同意文案「我明白这会下载 {size}」、下载并校验按钮 | `src/renderer/src/pages/settings/LocalParsingModelsSection.tsx`、`src/main/ipc.ts:2805`、九语 i18n（`settings.localParsingModels*`） |
| 面板自己的诚实声明：「**在这里取一个模型并不会让它开始解析**」 | `settings.localParsingModelsNotParsingYet` |
| S1 判据（本机现取） | `vitest run src/main/engines/local-parsing-models.test.ts src/renderer/src/pages/settings/LocalParsingModelsSection.render.test.tsx` ⇒ **2 files / 13 passed** |
| 引擎权重的另一条闸门仍是空表（引擎目录里的「未发布」状态不是 M2 这条路） | `src/shared/engine-weights.ts` 的 `ENGINE_WEIGHT_SPECS = []` |

⇒ **10-03 档写的阻塞（「没有任何候选资产的已发布校验值」）已经不存在**：清单、发布方摘要、交叉 md5、托管位置都在。
S2（接入解析）仍为零 —— 这是工程量，不是拍板项。

### 1.2 关键新读数：这份权重在本机（主要市场网络）**取不到**

| 测法 | 读数 |
| --- | --- |
| `curl -L -r 0-2097151` 取 `https://github.com/naiyixi/PureScience/releases/download/models-v1/structure-recognition-primary.zip` | **90 s 内 0 字节**（exit 28, `http=000`） |
| 同一台机器取镜像 `https://purescience.work/download/feed/latest-mac.yml` | **200 / 56 ms** |
| 同一台机器取镜像 `…/download/models-v1/structure-recognition-primary.zip` | **404**（镜像里没有模型） |
| `gh release view models-v1` | 资产在（`structure-recognition-primary.zip`，298,662,033 B，与清单逐字节相等）；GitHub 侧 **no digest** ⇒ 清单里的摘要来自我们自己的转录，`publisherMd5` 是作者方的交叉值 |

⇒ S1 的代码与 UI 都成立，但**在主要市场上按清单 URL 下载 = 必然失败**。所以当前的真决策不是
「随包分发还是按需下载」（298 MB 不可能随包），而是 **权重经哪条链分发**。

### 1.3 两个选项（各带代价）

| 选项 | 做法 | 代价 | 收益 |
| --- | --- | --- | --- |
| **A 挂镜像**（建议） | 让 `purescience.work/download` 也承载 `models-v1`，清单 `url` 改指镜像（或镜像优先 + GitHub 回退） | 镜像多 285 MiB 静态文件；`mirror-to-website.yml` **不能直接对 `models-v1` 跑** —— 它按 tag 生成 `version.json` 与 update feed，跑一次就会把「最新版 = models-v1」写进应用更新链。需要一个只拷资产、不写 feed 的窄模式（约 0.5 天） | S1 在主要市场真正可用；与 P4 的 feed 观测同一套机制 |
| **B 保持直连** | 不动分发，只把 UI 文案写成「该模型仅支持直连下载」 | 主要市场点下载必失败（本机实测 0 B/90 s）；S2 排期没有意义 | 零改动 |

**建议 A**，理由：权重不进镜像则整条 M2 在主要市场不可用；镜像已有 2.35 GB 级传输与 30 分钟 sync cron 的现成机制；
局限可逆（不加代码路径，只多一个目录）。

### 1.4 若批准 A，下一单元的顺序

1. `mirror-to-website.yml` 增加只拷资产的窄模式（不生成 `version.json` / feed），对 `models-v1` 跑一次，并回读
   镜像 URL 的 200 + 字节数；
2. 清单 `url` 改指镜像（保留 GitHub 作为回退，二进制内容用同一 sha256 校验）；
3. 再谈 S2：第一类文档＝化学结构图（这份权重的用途就是 image → SMILES），需要本地推理运行时 + 结果入工件 + 引用。

## 二 空闲 python 内核回收

### 2.1 现取（与 11-30 的记事本读数不同，先说清为什么）

- 此刻本机 **0 个内核进程**（DEV 与装机版都在跑，`ps` 里没有任何 `ipykernel` / 托管运行时 python）。
  11-30 记的「11 个内核 / phys_footprint 合计 ≈2,376 MB / 其中 2 个空闲烧 ~100% CPU」**已不成立** ——
  那批随会话退出，且源头（空闲仍烧 CPU）已在源码里修掉，装机版要等下次发版。
- 代码事实：应用按会话保留内核，`DEFAULT_IDLE_MS = 0`（不自动回收）；回收会**丢命名空间**，
  用户下次执行等于新内核（重新 import / 重新加载数据）。

### 2.2 三个选项

| 选项 | 行为 | 代价 |
| --- | --- | --- |
| **A0 现状** | 不回收，随会话退出 | 内存随会话累积（最坏观测：11 内核 / ≈2.4 GB / 15 天） |
| **B 空闲 15 分钟回收**（建议） | 只回收「空闲超时且不在执行中」的内核，回收时写一行可观测日志（空闲时长 + 释放字节） | 用户回来第一次执行变慢（重跑 import）；需保证不打断排队中的执行 |
| **C 关闭会话即回收** | 会话关闭时全部回收 | 省得最多，重开面板/切回会话即重新付一次冷启动 |

### 2.3 为什么不自行拍

B / C 都会改变用户可见行为（「我刚才跑过的变量去哪了」），属于产品决定；A0 是现状、不需要拍。

## 三 需要你回答的一句话（原两条，M2 那条已被现取读数消解）

1. ~~**M2 权重托管**：A（挂镜像）还是 B（保持直连并明说）？~~ —— **不用答了**：镜像 11-23 就已承载权重，
   生产入口本轮真跑通（`via=purescience.work`，摘要相等，724 s）。剩下的是工程债「让下一次换版本可重复」，
   见 §1.0 末尾与计划档 §三百七十八，按低风险路径排进队列，不需要拍板。
2. **内核回收**：A0（现状）/ **B（空闲 15 分钟，建议）** / C（关闭会话即回收）？

回答第 2 句后我按顺序执行：内核 B 的判定与日志 → M2 的窄镜像模式（可重复性）→ 再回 W1。
