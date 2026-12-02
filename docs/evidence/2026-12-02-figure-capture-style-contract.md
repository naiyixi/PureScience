# 图表面板的 AA：判据定为「判样式」，契约落在捕获侧（#80，2026-12-02）

> 本文件里的数字都是本机现取的读数，命令可复跑；取不到的项写「未测量」并写明原因。
> 环境：macOS 27.0.1（M2/8 核）；Python 环境是应用自己的受管环境
> `~/.purescience-project/runtime/envs/default-python`（Python 3.12.13 / matplotlib 3.11.0），
> 第二个环境 `envs/molsim`（matplotlib 3.11.1）用来确认读数不是单环境巧合。

## 〇 判据（#80 二选一的结论）

**选「判样式」，在捕获侧。** #80 把两条路摆在桌上，本轮按计划档既有的默认（低风险那条）落：

| 判据 | 结论 | 理由 |
| --- | --- | --- |
| 判像素（对位图做连通域 + 字号启发式的对比度分析） | **不做** | 位图里没有「这是正文还是刻度」的语义，只能按尺寸猜；仪器本身要新造，误报口径也得先定，而它能多覆盖的只是用户自己写的颜色 |
| 判样式（matplotlib rcParams 契约） | **做了** | 图形是我们这边渲的，样式来源可枚举；契约可以被读回、被断言、被变异验证，不靠猜 |

覆盖面写清：**应用负责的那条渲染路径**（内核里 matplotlib 的默认样式）由契约担保；
用户单元格里显式写的 `color='#333'`、以及贴进 Markdown 的图片，与用户内容同口径，
不在应用的 AA 契约内（与 #80 正文的「边界」一节一致）。

## 一 先量缺陷：默认 matplotlib 在中文标签上是豆腐块

复跑（不需要应用窗口）：

```bash
PY=~/.purescience-project/runtime/envs/default-python/bin/python
MPLBACKEND=Agg "$PY" scripts/perf/figure-glyph-probe.py            # before
MATPLOTLIBRC=<契约 matplotlibrc> MPLBACKEND=Agg "$PY" scripts/perf/figure-glyph-probe.py   # after
```

（契约 rc 由 `ensureFigureStyleRc` 写入内核 figures 目录；探针只读它，不生成它 —— 免得「读数工具」
自己成为契约的唯一来源。）

同一个 cell（标题「图表示例」、x 轴「时间（小时）」、y 轴「数值」、图例「A 组」，`dpi=144`）：

| 读数 | before（无 rc） | after（契约 rc） |
| --- | --- | --- |
| `missing from font` 警告 | **26** | **0** |
| 缺字形的码点数 | **12** | **0** |
| 图内 5 个汉字在解析出的字体里的 glyph index | 图/表/时/间/值 = **0 / 0 / 0 / 0 / 0** | **2230 / 34093 / 3576 / 7413 / 43466** |
| 解析到的字体文件 | `DejaVuSans.ttf` | `PingFang.ttc` |
| 同一张图 PNG 字节数 | 14,168 | 15,768 |

glyph index（`FT2Font(path).get_char_index(cp)`）这一列是关键：它区分的是「字体里有没有这个字形」，
而不是「有没有警告」。0 就是没有 —— 图上是空框，不是「量不到」。

## 二 契约本身（代码，不是文档承诺）

`src/main/notebook/figure-style-contract.ts` 生成一份 `matplotlibrc`，执行器把它写进本次内核的
figures 目录并以 `MATPLOTLIBRC` 下发（`kernel-executor.ts` 的 `ensureFiguresDir` / `buildEnv`）。
写进 figures 目录是因为那已经是内核的**可写根**（`confineKernelWrites`），不额外开权限；
用 `MATPLOTLIBRC` 而不是启动片段，是为了让纯计算 cell 不付 matplotlib 的 import 成本，且用户
自己的 `MATPLOTLIBRC` 仍然优先（执行器只在没人设的时候补默认）。

| 契约项 | 值 | 判据 |
| --- | --- | --- |
| `font.sans-serif` | `PingFang SC, Hiragino Sans GB, Heiti SC, Microsoft YaHei, SimHei, Noto Sans CJK SC, Source Han Sans SC, WenQuanYi Micro Hei, Arial Unicode MS, DejaVu Sans` | 覆盖 macOS / Windows / Linux 的中文字面，DejaVu 兜底 |
| 文字色 / 图背景 | `#1a1a1a` / `#ffffff` | **17.4:1** ≥ AA 4.5:1（`contrastRatio` 实算，不是抄数） |
| 轴 / 网格 | `#595959` / `#d9d9d9` | 装饰元素，不进 AA 判定 |
| 基准字号 | 10pt | ≥ 应用自己在 `figure_review` 里写的 6pt 可读下限 |

两个坑，都已落进代码与测试：

1. **matplotlibrc 里 `#` 是注释**。第一版契约写 `text.color: #1a1a1a`，matplotlib 逐行报
   `Bad value in file … Key text.color: '' does not look like a color arg`，然后**静默保留自己的默认**
   —— 也就是契约看着写了、其实一个字没生效。现在颜色一律用 matplotlib 能读的写法（灰度 `0.1`、
   `white`），并且有一条测试专门断言「值行里不许出现 `#`」。
2. **警告不在响应的 stderr 里**。图形捕获（`_capture_figures`）在每请求的 stderr 重定向之外跑，
   matplotlib 的缺字警告落在**内核进程自己的 stderr**上。只看响应 stderr 会得到「干净」的假象；
   集成测试因此收集子进程 stderr。

## 三 变异与阴性对照（证明仪器不是空转）

| 验证 | 结果 |
| --- | --- |
| 契约生效后同一 cell | 响应 `error: null`、figures ≥ 1、PNG 魔数正确、进程 stderr **无** `missing from font` |
| **不给** rc 的同一 cell（阴性对照） | 进程 stderr **有** `missing from font` ⇒ 缺陷真实存在，且仪器能看见「有文字但画不出来」 |
| 把 `text.color` 改成 `#777777`（4.48:1） | `figureStyleViolations` 返回 `figure_text_contrast`，消息里带 `4.48:1` ⇒ 判定器不是恒真 |
| `#767676`（4.54:1）对照 | 通过，说明 4.5 这条线是真的在算 |

复跑：

```bash
RUN_KERNEL=1 PURESCIENCE_TEST_PY_ENV=~/.purescience-project/runtime/envs/default-python/bin/python \
  npx vitest run src/main/notebook/figure-style-contract.integration.test.ts   # 3 passed
npx vitest run src/main/notebook/figure-style-contract.test.ts                  # 17 passed
```

## 四 深色窗口里的真读数（#80 最后一格，已取）

`e2e/certification/notebook-figure-dark-contrast.spec.ts`：深色主题**走应用自己的 Theme 控件**切，
通过应用自己的 notebook MCP 起**真 python 内核**（`managed-runtime-seed.ts` 的 curated pack 离线播种，
零下载），画两张只有标题的图（`axis("off")`，所以每个非背景像素都是字形），再把窗口**真正显示的**
`<img>` 画进 canvas 逐像素采样 —— 读数不是从 rc 推出来的，是从像素上读回来的。

| 图 | 背景（占比） | 墨色 | 墨像素 | 图文对比度 | 相邻面板 | 面板对比度 |
| --- | --- | --- | --- | --- | --- | --- |
| 契约图 | `#ffffff`（98%） | `#1a1a1a` | 908 | **17.40:1** | `rgba(40, 39, 37, 1)` | **14.92:1** |
| 阴性对照（同一张图，文字 `#777777`） | `#ffffff`（98%） | `#777777` | 875 | **4.478:1** | 同上 | 14.92:1 |

四个断言就是这条 lane 的判据：契约图 `inkPixels > 200`（位图里**确实有字**，所以「0 个不达标」
不等于「什么都没画」）、`ratio ≥ 4.5`、对照图 `ratio < 4.5`（仪器能区分 `#777777` 与契约色，
不是把背景量了两遍）、`panelRatio > 3`（不透明图与深色面板的边界是真的，不是 1:1）。

**变异（证明常量真的到达像素）**：把 `FIGURE_TEXT_COLOR` 改成 `gray(0.47)`（理论 4.43:1）重建后，
同一条 spec 的窗口读数 **4.4151:1 → 转红**（断言 `>= 4.5` 处失败）。这条变异同时揪出一处真缺陷：
上一版的 rc 里颜色是字面量 `0.1 / 0.35 / 0.85`，与导出常量是两份 —— 改常量不改变 matplotlib 实际
读到的颜色，第一次变异时窗口读数纹丝不动（仍 17.4）。现已改为 rc 的每条颜色行都由常量派生
（输出字节不变），并新增守卫用例 `serves the exported palette rather than a copy of it`，
把 rc 的值行解析回来与常量逐条比对。

复跑（本机现取 **1 passed / 1.2 m**）：

```bash
npx playwright test e2e/certification/notebook-figure-dark-contrast.spec.ts --workers=1
```

CI 上这条 spec 会因没有 curated pack 而 skip（与 IC13/14/15 同口径），它的读数是本机读数。

## 五 边界（具名未办）

- 本次窗口读数是 **macOS arm64、深色、契约图**；浅色窗口下的同一条读数未取（深色是 #80 点名的那一面）。
- 用户显式指定的颜色与字号不被契约覆盖（用户内容，同 Markdown 贴图口径）。
- R 内核没有 matplotlib，本契约只对 python 内核下发。
- §一–§三 的读数来自受管 Python 环境 + 真实 `python_loop.py` 进程；§四 才是**真窗口**读数。
