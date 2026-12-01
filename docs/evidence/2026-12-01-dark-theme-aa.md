# 深色态的灰阶落到 AA —— 改前/改后都是真窗口量出来的（#76）

日期：2026-12-01 ｜ 基线：`origin/main` = `c1dade302`（3.0.0）｜ 只动深色态的灰阶 token，浅色态一个字节没改。

## 一 一句话

浅色态在 `ad9abc313` 收口后，深色态的灰阶**没有读数**：`text-300` 对 `bg-300` 只有 **3.01**，对 `bg-400` 只有
**2.36**，而 axe 在深色窗口里**一条都不报**。本单元把三级灰阶抬到 AA 正文门槛，并把「深色也真的在跑 axe」和
「深色窗口里逐块正文的实测比值」两件事都固化成用例。

## 二 改前 / 改后（token 层，按 `main.css` 的 `.dark` 块算出来的）

`bg` 系列这次没动：`bg-10` 10% / `bg-000` 15% / `bg-200` 18% / `bg-300` 22% / `bg-400` 28%。

| token | bg-10 | bg-000 | bg-200 | bg-300 | bg-400 |
| --- | --- | --- | --- | --- | --- |
| 改前 `text-100` = hsl(45 5% 62%) | 6.69 | 5.74 | 5.17 | **4.44** | **3.49** |
| 改前 `text-200` = hsl(45 5% 56%) | 5.56 | 4.77 | **4.30** | **3.69** | **2.90** |
| 改前 `text-300` = hsl(45 4% 50%) | 4.53 | **3.88** | **3.50** | **3.01** | **2.36** |
| 改后 `text-100` = hsl(45 5% 73%) | 9.14 | 7.84 | 7.06 | 6.07 | 4.77 |
| 改后 `text-200` = hsl(45 5% 68%) | 7.96 | 6.83 | 6.16 | 5.29 | **4.16** |
| 改后 `text-300` = hsl(45 4% 64%) | 7.06 | 6.06 | 5.46 | **4.69** | **3.68** |

加粗 = 低于 AA 正文门槛 4.5。门槛取 **bg-300**（22%）而不是 bg-400：把 `text-300` 与 `bg-400` 配在一起的
三处（`HomePage.tsx:93`、`ProjectFilesView.tsx:1779/1791`）在同一个状态里都把字色切成 `text-000`，`bg-400`
底下没有小字正文。浅色态的既有口径相同（浅色 `text-300` 对 `bg-300` 4.67、对 `bg-400` 4.17）。

## 三 为什么「axe 在深色跑一遍」不算读数

第一版用例只做了这件事：真实 UI 切到深色 → 六个面跑 axe。**它在改前的 token 上也是绿的**（六面 0 violations），
而那时 `text-300` 的比值是 3.01。axe 的 `color-contrast` 对「背景解析不出来」的元素（半透明层、渐变、合成过的
浮层）给的是 incomplete / 不报，恰好是这套界面的形状。⇒ 这条绿不能当 #76 的证据。

所以用例里补了一个**逐块正文采样器**（`expectNoLowContrastText`）：遍历画了文字的节点，读 computed `color`，
向上找第一个真正不透明的祖先背景，按 WCAG 公式算比值；<24px 且非 18.66px+粗体的按 4.5 判，大字按 3.0 判。
背景是 `background-image`、元素 `opacity < 0.35`、或 computed 颜色不是 rgb 形态的，**具名跳过**（不静默当通过）。

**变异验证（同一棵树，只把三级灰阶换回改前的值，重新构建再跑）**：

```
[a11y-contrast] Home (dark): 0 text node(s) below AA
[a11y-contrast] New project dialog (dark): 0
[a11y-contrast] Workspace (dark): 0
[a11y-contrast] Settings (dark): 0
[a11y-contrast] Permission request (dark): 0
[a11y-contrast] File preview dialog (dark): 7 text node(s) below AA
[a11y-contrast]   4.3  (12px/500) span.font-medium.text-text-200 "Reviewer"
[a11y-contrast]   3.5  (12px/400) span.text-text-300 "Review error · no verdict"
[a11y-contrast]   3.89 (10px/400) span.shrink-0 "56 B" / "·" / "min-w-0 1 minute ago"
```

换成改后的 token，同一套用例六面全部 0。

## 四 本机现取读数（`/tmp/ps-r226`，rebase 在 `c1dade302` 上的隔离工作树）

| 门 | 命令 | 读数 |
| --- | --- | --- |
| 深色用例 | `npx playwright test e2e/accessibility.spec.ts -g "dark theme"` | **1 passed (15.5s)**，六面 `[a11y-contrast] … 0 text node(s) below AA` |
| 整份 a11y 规格 | `npx playwright test e2e/accessibility.spec.ts` | 深色用例与浅色四面通过；`alert dialogs hand focus back` **1 failed**（见 §五 第 1 条） |
| token 契约 | `npx vitest run src/renderer/src/assets/theme-contrast.test.ts` | **8 passed**；把 `text-300` 改回 50% ⇒ **1 failed**（`.dark text-300 on bg-000: 3.88 < 4.5`） |
| typecheck | `npm run typecheck:node` / `:web` | 退出 **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| eslint | `npx eslint --no-cache src/renderer/src/assets/theme-contrast.test.ts e2e/accessibility.spec.ts` | **0 error / 0 warning** |

## 五 边界与具名未办

1. **`alert dialogs hand focus back to their opener as well` 在本机红**，但它是**既有 flake 不是本单元引入**：
   在**未改动的 `origin/main`（`/tmp/ps-base`，同一份构建）上单跑同样红**（`:309 settings toBeVisible` 超时，
   Escape 把两层一起关掉）。它在整份跑的第一趟里是绿的。⇒ 归到 #77 那类不稳定，不含在本单元读数里。
2. **采样器不是全量审计**：背景是渐变/图片、`opacity<0.35` 的节点被跳过；比值取「第一个不透明祖先」。
   `oklch/oklab` 读不出与半透明字被跳过这两条**已在 `2026-12-01-dark-theme-remaining-surfaces.md` §二 补掉**
   （canvas 转色、单层 alpha 合成、跳过逐条列名、`judged` 计数）。axe 的 incomplete 项仍未逐条人工复核。
3. **只量了六个面**：首页 / 新建项目 / 工作区 / 设置 / 权限请求 / 文件预览。**PDF 预览与 Notebook 的深色读数
   已补**（见 `2026-12-01-dark-theme-remaining-surfaces.md` §四，axe 0 blocking、37 / 74 个节点判过、0 低于 AA）。
   **图表面板仍是未测量**：产品里没有 DOM 图表组件，图形是内核捕获的位图，DOM 采样器判不到（同档 §六 第 1 条）⇒
   别把本文档读成「深色全清」。
4. **没提视觉基准 PNG**：`e2e/visual-regression.spec.ts:17` 断言 `html` **不带** `.dark`，基准图全是浅色 ⇒ 深色
   token 变化不撞视觉门，本轮没有重生成、也没有需要逐字节比对的图。
5. **`--text-100/200/300` 的抬升是可见的观感变化**（深色下二级/三级灰字明显更亮）。这是为 AA 付的代价，不是
   顺手调色；`text-000`、`bg` 系列、主色都未动。
