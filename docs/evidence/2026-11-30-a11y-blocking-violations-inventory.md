# 四个界面的阻塞级 axe 违规：逐条清单与根因（2026-11-30 真机实跑）

> 对应 issue **#73**。本档给的是「哪一条规则、哪个元素、根因在哪、改成什么数字」——
> 即 #73 验收清单第 2 项要的那份记录。**修复已于 2026-11-30 落地**，落地后的真机读数见
> `docs/evidence/2026-11-30-a11y-contrast-fix.md`（含仍然没做的那一半：深色态）。

## 一 取数与仪器

| 项 | 值 |
| --- | --- |
| 代码 | `119b1d780`（origin/main 尖；本轮在 `/tmp/ps-red-1130` 隔离工作树里跑，主树一个字节没碰） |
| 构建 | `npm run build:e2e` → `EXIT=0`（`✓ built in 1m 16s`） |
| 命令 | `npx playwright test e2e/accessibility.spec.ts --reporter=line` |
| 读数 | **3 failed / 3 passed（2.7m）** —— 三条 a11y 断言红，三条键盘焦点用例绿 |
| 裁决口径 | `impact` 为 `critical`/`serious` 且标签落在 `wcag2a/2aa/21a/21aa` |
| 原始日志 | `/tmp/a11y-run.log`（本轮机器；未入库） |

**只出现一条规则**：`color-contrast`（serious）。没有缺 label、缺角色、焦点顺序一类违规 ——
本档不涉及那些，因为这次跑出来的读数里没有。

## 二 逐条清单（元素 → 目标选择器）

### 1. 首页（Home）

| 元素 | 选择器 |
| --- | --- |
| `<p class="mt-2 text-sm text-text-300" data-slot="case-plaza-empty">No project has a session yet …</p>` | `p[data-slot="case-plaza-empty"]` |
| `<p class="mt-1 text-sm text-text-300">Cases published as bundles. …</p>` | `.items-end > div > .mt-1` |
| `<p class="mt-3 text-xs text-text-300" data-slot="case-market-loading">Reading the index…</p>` | `p[data-slot="case-market-loading"]` |

### 2. 新建项目对话框（叠在首页上，因此把首页那几条一并算进来）

| 元素 | 选择器 |
| --- | --- |
| 同上三条（首页仍在窗口里） | 同上 |
| `<p class="mt-0.5 text-xs text-text-300">naiyixi · general</p>` | `.mt-0\.5` |
| `<span class="text-[11px] text-text-300" data-slot="case-market-size">16 files · 2.1 MB</span>` | `span[data-slot="case-market-size"]` |
| `<p class="mt-2 text-xs text-text-300">从多组学异常出发 …</p>` | `li > .mt-2:nth-child(2)` |
| `<span class="text-[11px] text-text-300">MIT</span>` | `.mt-2.gap-3.items-center > .text-text-300` |

### 3. 权限请求卡（**根因不同**）

| 元素 | 选择器 |
| --- | --- |
| `<span class="font-semibold">Allow</span>` | `.text-primary-foreground > .font-semibold` |
| `<span class="font-normal">once</span>` | `.font-normal` |

## 三 根因：两条，不是一类

### 3.1 灰阶层级 `--text-100/200/300` 全都不达 AA（首页 / 新建项目 6 个节点）

`src/renderer/src/assets/main.css` 浅色态现值与实测对比度（本机按 WCAG 公式自算，脚本见文末）：

| token | 现值 | 对 `bg-300` 最差 | 对 `#fff` 卡片 |
| --- | --- | --- | --- |
| `--text-100` | `hsl(43 3% 47%)` = `#7b7974` | **3.73** | 4.32 |
| `--text-200` | `hsl(43 3% 52%)` = `#888681` | **3.13** | 3.63 |
| `--text-300` | `hsl(43 3% 57%)` = `#95938e` | **2.66** | 3.08 |

门槛 4.5（正文 12–14px）。**三级全红**，不是「`text-300` 一个值调深一点」就能收：
若只把 300 压到 41.5%（`#6d6b67`，4.58）它就比 100、200 更深，层级倒挂。
候选整体下移（色相 43、饱和 3% 不变，只动亮度）：

| 方案 | text-100 | text-200 | text-300 | 最差比值 |
| --- | --- | --- | --- | --- |
| 建议 | `hsl(43 3% 36%)` | `hsl(43 3% 38%)` | `hsl(43 3% 41%)` | 5.68 / 5.25 / 4.67 |

`--muted-foreground`（`#646762`，最差 4.96）本来就是达标的那个语义 token，这也是「新写界面该用哪个」的答案。

### 3.2 品牌主色上的白字天花板是 4.33（权限请求卡 2 个节点）

`--primary` = `oklch(0.5915 0.2202 269.6)`（= 品牌蓝 `#4D6BFE`，实测画成 `rgb(77,107,254)`），
`--primary-foreground` ≈ `#f8fafe`：**4.14:1**；前景换纯白也只有 **4.33:1** —— 这是该背景的**天花板**，
换前景色这条修法**已被证明不可行**（`docs/plan-2026-10-03-v1.81.0-queue.md` V9 / IC4，证据
`docs/evidence/2026-10-03-primary-contrast.md`）。

**这一条是用户拍板项，执行器不代拍**（品牌色是用户拍过的决定）。两条路：

| 选项 | 做法 | 实测对比度 | 连锁 |
| --- | --- | --- | --- |
| A | `--primary` 加深到 `oklch(0.56 0.2202 269.6)` = `#4561f3` | **4.95** | 1 个 token；所有 `bg-primary text-primary-foreground` 的按钮一起达标 |
| A′ | 只给「承载文字的面」另立 `--primary-strong`（同一色相、深一档），图标/装饰仍用 `#4D6BFE` | 同上 | 新 token + 逐处替换，比 A 大 |
| B | 接受并记录为可访问性欠账（现状） | 4.14 | 0；权限请求卡的 a11y 断言保持红 |

推荐 **A**（连锁最小、一次收一整类）。**在拍板之前，权限请求卡那条 axe 断言不可能转绿**——
这不是没修，是修法要用户点头。

## 四 为什么本轮没有落代码

落色值会同时改到**视觉基准**：`e2e/visual-regression.spec.ts` 的 `maxDiffPixelRatio = 0.002`（darwin），
首页/新建项目/设置/工作区的四张基准图（`*-ci-darwin.png` / `*-local-darwin.png`）里就画着这些灰字。
基准只能在认证车道的同一台 runner 上重生成（`.github/workflows/visual-baseline.yml`，本机生成的
基线实测差 4% / 1% 两次），所以正确顺序是：改 token → 在工作分支上 dispatch 该工作流 → 下载 artifact
→ 连同 PNG 一起合进 main（一次推送）。否则 main 的 P0 认证会先红一次。

## 五 下一轮第一步（可直接照做）

1. **等你一句话**：主色选 A 还是 B（见 3.2 表）。选 A 则两处改动一起做。
2. 建分支 `fix/a11y-contrast`：改 `main.css`（浅色 text-100/200/300，若选 A 再加 `--primary`）；
   `npm run build:e2e` → `npx playwright test e2e/accessibility.spec.ts` 三条全绿。
3. dispatch `Visual baseline (macOS)` 到该分支 → 下载 `visual-baselines-darwin` → 把 8 张 PNG 加进分支。
4. 一次性合进 main（一个提交，含色值 + 基线），Nightly 的 P0 认证应当同时绿 a11y 与视觉。
5. 深色态**本轮没改也没测**（axe 只在浅色窗口跑）：深色 `--text-300` 对 `bg-300` 实测 3.01、
   对 `bg-400` 2.36，同样不达 AA —— 已具名，别把它算成已修。

## 六 复算脚本（可复核）

对比度按 WCAG 2.x 公式自算（sRGB 相对亮度 + `(L1+0.05)/(L2+0.05)`），
`oklch → sRGB` 用 OKLab 矩阵，未引用仓内任何实现：

- 本文件里所有比值都由同一支脚本 `contrast.py` / `contrast2.py`（`/tmp`，未入库）算出，
  输入是上面表里逐字抄下来的 token 值与背景色（`--background #fafaf8`、`--card #ffffff`、
  `bg-200 hsl(60 11% 95%)`、`bg-300 hsl(45 12% 93%)`）。
- 交叉核对：脚本对 `#4D6BFE` 算出 `rgb(77,107,254)`，与 2026-10-03 真机画布读数**逐通道相等** ⇒
  换算链路可信；对主色的对比度算出 4.147，与该日实测 4.144 一致（差 0.003 来自取整）。
