# 2026-12-03 · 笔记本内存压力准入（N27 / W5）：审计说「有」而实际没有的那一格，落实成真窗口里会拦、也会跑

## 〇 开工核对

- 进轮 `origin/main == 63fb1f2c4`（上一轮 docs 收尾）。主检出仍停在 `probe/upgrade-instrument-and-sweep`、
  **138 个路径是会话在制**（`src/main/settings`、`session-package`、`renderer/i18n` 十份、`prisma/schema.prisma`…）
  ⇒ **一个字节没碰**；本轮全部工作在 `/tmp/ps-r237`（`origin/main` 的隔离树）。
- 上一轮（12-03 00:2x）已把 N27 从 ✅ 翻 ❌，并在 `/tmp/ps-r237` 起草了实现、**未提交**；本轮从这里续，
  先补上「真窗口闭环」这条唯一能证明能力的读数（没有它，本轮不许声称完成）。

## 一 缺口是什么

`docs/evidence/2026-12-02-nominal-3.0-audit.md` 把「笔记本内存准入」记成已有。12-03 复核：`runtime-binding.ts`
的 `AdmissionGate` 是**写入/拆除**准入，与内存无关；notebook 运行路径 grep `freemem` / `totalmem` /
`MEMORY_PRESSURE` 零命中。后果不是「少一个提醒」：一台已被内核报告内存压力的机器上，用户点运行会照常起内核，
被 OOM 杀掉时窗口只能显示一句 `failed`。

## 二 读数为什么用「级别」而不是字节比（本机现取，darwin-arm64 / 8 GiB）

| 读数 | 值 |
| --- | --- |
| `sysctl -n kern.memorystatus_vm_pressure_level` | **1**（normal） |
| `vm_stat` Pages free | 12687 × 16384 B = **198.2 MiB**（占 8 GiB 的 **2.42%**） |
| `node -e "os.freemem()/os.totalmem()"` | 0.38 GiB / 8.00 GiB = **4.8%** |

按字节比，这台机器此刻会被判成 `critical`（阈值 <5%），而内核说 normal —— macOS 的空闲页只是干净页，
可回收的文件缓存不在其中。所以每个平台问它能答的那个问题：

| 平台 | 读数来源 | 映射 |
| --- | --- | --- |
| macOS | `kern.memorystatus_vm_pressure_level` | 1 → normal；2 → warn；3/4 → critical；其它 → `unknown` |
| Linux | `/proc/meminfo` 的 `MemAvailable / MemTotal` | <5% → critical；<10% → warn；其余 normal |
| Windows | `os.freemem() / os.totalmem()`（Node 在 Windows 报可用物理内存） | 同上 |
| 无法读取 | — | `unknown` + `detail`（失败开放，**绝不当成 0，也绝不当成拒绝**） |

## 三 拦在哪里、拦谁

| 位置 | 行为 |
| --- | --- |
| `src/main/notebook/execution-owner.ts` | 仅 `source === 'user'` 且未带 `memoryPressureAcknowledged` 时，在 admission **之前**读一次；warn/critical 抛 `NotebookMemoryPressureError`（消息里带 JSON，渲染层不需要第二条 IPC 通道） |
| agent 路径 | **不拦**。没有人在旁边确认；静默拒绝比运行更糟。读数写进日志，留给支持包 |
| 渲染层 | `AlertDialog`（「仍要运行 / 取消」）。确认 = **同一次运行**带上确认位重发（不另起一次、不改脚本） |
| 取消 | 什么都不做：拒绝发生在 admission 之前，没有环境被建、没有内核被起 |

## 四 真窗口读数（本机实跑）

`npx playwright test e2e/certification/notebook-memory-pressure.spec.ts --reporter=list`

```
[n27] dialog says: "This machine reports memory pressure\n\nWarning-level memory pressure (override) —
       a notebook run can stall or be killed while it holds memory.\n\nCancel\nRun anyway"
[n27] cancel: the cell was never sent to the kernel
[n27] confirm: the same cell ran and completed
✓ 1 e2e/certification/notebook-memory-pressure.spec.ts:91:5 › a pressured notebook run waits for the
  reader, and runs the same cell when they say go (53.8s)
1 passed (53.8s)
```

两次跑都是绿的（51.4s / 53.8s），内核是真的（curated pack 硬链 + 离线 `micromamba create`，真跑 python）。

读数的口径（写在这里，免得读成更强）：

1. **`override` 是受控测试缝**：健康机器无法真的 OOM，所以读数由 `PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE=warn`
   强制。它证明的是「main 拒绝 → 弹窗 → 带确认重发 → 真执行」这条路，**不是**「真低压机器上的读数」。
2. **取消的断言按脚本过滤**：夹具自己的 agent run 已在历史里，所以判据是「同脚本的 run = 0」，不是「没有任何 run」。
3. **确认的断言读 app 自己的 run 记录**：同一脚本 `status=completed`，不是「弹窗消失了」。

## 五 一个被真机抓到的缺陷（本轮自纠）

第一次跑 notebook 全量（110 文件 / 1729 例，并行）时 **3 例红**在 `src/main/notebook/runtime-service.test.ts`，
逐字：

```
Serialized Error: { refusal: { level: 'warn', reading: { level: 'warn', signal: 'macos-vm-pressure' } } }
```

不是代码坏：那台机器当时真的在内核 **level 2**（同批在跑 `build:e2e` + 两个 e2e）。单跑该文件 **189 例全绿** ⇒
判据是「测试依赖宿主内存」，不是产品回归。

修法（两处，都是产品自己的命名缝）：

| 位置 | 改动 |
| --- | --- |
| `test/setup-host-signals.ts`（新）| 单测进程把读数钉在 `normal`，并写明为什么（测试机有多忙不该决定无关套件的红绿） |
| `src/main/notebook/memory-pressure.test.ts` | 平台用例一律传**空 env**，于是这个默认值不进入它们 |
| `e2e/fixtures/electron-app.ts` | 每个 lane 启动应用时同样钉 `normal`（显式给值的 spec 优先）；`launch-environment.spec.ts` 新增 1 例守住「钉住 + spec 可覆盖」 |

为什么必须钉：Windows runner 在负载下 `freemem` 比值低于 10% 是常态，P0 里所有「用户点运行」的用例（终端、
重跑）都会撞上弹窗 ⇒ 一条与产品无关的红。这条风险是本轮实现自带的，不是既有问题。

## 六 门禁（本机实跑）

| 门 | 读数 |
| --- | --- |
| 定向 vitest（`notebook-memory` / `memory-pressure` / `notebook-memory-copy` / `translation-quality`）| 4 文件 **58 例全绿**；提交前复跑 4 文件 **59 例**（i18n 文件按 prettier 规范化后重跑，取 59） |
| notebook + i18n 全量 | **110 文件 / 1625 passed / 104 skipped / 0 failed**（58.9s） |
| e2e（本机源码构建） | **6 passed (54.5s)**：新 spec 1 例 + `launch-environment` 5 例 |
| `typecheck:node` / `typecheck:web` | **EXIT=0** / **EXIT=0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| `eslint --no-cache`（16 个改动/新增文件） | **0 error**；1 warning 为既有：`NotebookPreview.tsx:624` 的 `useCallback` 缺 `t` 依赖（对 `HEAD` 版本单独跑同一行同样报，非本笔引入） |
| `scripts/pre-push-checks.sh` | 全过（品牌零命中、README 双语、CHANGELOG、脚本入口、lint） |
| 构建 | `npm run build:e2e` EXIT=0（即 e2e 用的就是这棵树的构建产物） |

i18n：5 键 × 9 语言；`zh` 值不与 `en` 同值（「笔记本」「仍要运行」），`translation-quality` 绿。

## 七 边界与具名未办

1. **真低压没有作为断言**：本机只在并行构建时偶遇过内核 level 2（§五），没有把它做成稳定的读数。
2. **Linux / Windows 读数只有注入单测**，没有真机读数；且 P0 的读数被钉在 `normal` ⇒ 这条路径在 CI 上不被执行。
   要在 Windows 上取真读数，得单独造一条「不钉」的 lane —— 属于具名未办。
3. **agent 路径不拦**是设计边界，不是缺口：无人可确认。
4. **弹窗只覆盖用户自己的运行**；终端与重跑两条入口共用同一确认-重试闭包（一处实现，两处入口）。
5. `NotebookPreview.tsx:624` 的 `useCallback` 缺 `t` 依赖是既有 warning，本笔未处理：把 `t` 纳入依赖会改变
   回调身份，语言切换时的重复加载需要单独验证，不宜夹带在本笔。
