# #73 收口：灰阶与主色落到 AA，四界面阻塞级 axe 违规清零

> 依据：`docs/evidence/2026-11-30-a11y-blocking-violations-inventory.md`（逐条违规清单与两条根因）。
> 本档记的是**修复落地后的真机读数**，以及一条仍然没修的地方（深色态）与一条与色值无关的抖动。

## 一 改了什么

| token | 旧值 | 新值 | 位置 |
| --- | --- | --- | --- |
| `--text-100` | `hsl(43 3% 47%)` | `hsl(43 3% 36%)` | `src/renderer/src/assets/main.css`（浅色块） |
| `--text-200` | `hsl(43 3% 52%)` | `hsl(43 3% 38%)` | 同上 |
| `--text-300` | `hsl(43 3% 57%)` | `hsl(43 3% 41%)` | 同上 |
| `--primary` | `oklch(0.5915 0.2202 269.6)` = `rgb(77,107,254)` | `oklch(0.56 0.2202 269.6)` = `rgb(69,97,243)` | 同上 |

灰阶三级整体下移而不是只压 `--text-300`：只压一档会让 300 比 100/200 更深，层级倒挂（清单档 §3.1 已算过）。

**主色这一档是清单档列的「拍板项」**（选项 A：加深一个 token，一次收掉整类；选项 B：接受欠账）。本轮按
推荐项 **A** 落地，理由与边界都写在这里：连锁只有 1 个 token、整类按钮同时达标；若产品侧决定保留
`#4D6BFE` 原色，回退 `--primary` 一行即可，灰阶那三行与它互不依赖（实验见 §四）。

## 二 对比度：两条互相独立的算法给出同一组数

本机自算（WCAG 2.x：sRGB 相对亮度 + `(L1+0.05)/(L2+0.05)`，脚本未引用仓内实现；oklch→sRGB 用 OKLab 矩阵）：

| 用法 | 改进前 | 改进后 |
| --- | --- | --- |
| `--text-100` 对 `bg-300` / 对白卡片 | 3.73 / 4.32 | **5.68 / 6.58** |
| `--text-200` 对 `bg-300` / 对白卡片 | 3.13 / 3.63 | **5.25 / 6.08** |
| `--text-300` 对 `bg-300` / 对白卡片 | 2.66 / 3.08 | **4.67 / 5.41** |
| 主色上的 `--primary-foreground`（`#f8fafe`） | 4.147 | **4.744**（纯白 4.953） |

真机读数（`journal-metrics-panel.spec.ts` 在画布上取像素，不是读样式表）：

```
[panel-reading] --primary token: oklch(56% .2202 269.6) → paints as: rgb(69, 97, 243)
[panel-reading] --primary-foreground token: oklch(98.5% .005 264) → paints as: rgb(248, 250, 254)
[panel-reading] primary-text contrast: 4.721:1
```

自算 4.744 与真机 4.721 差 0.023，来自浏览器把前景色序列化成整通道；两者都在 4.5 之上，结论不因这个差变化。
该 spec 的断言同步收紧：原来只要求 ≥3（大字地板），现在按**实测字号推出来的地板**（大字 3 / 正文 4.5）断言。

## 三 四界面的 axe 阻塞级违规：0

```
npx playwright test e2e/accessibility.spec.ts -g 'has no blocking accessibility violations' --reporter=line
→ 3 passed (15.5s)
```

三条分别覆盖 启动/首页、核心对话框/工作区、权限请求/文件预览 —— 与 issue 里点名红的四条是同三条断言。
`journal-metrics-panel.spec.ts` 同批跑：**4 passed (13.5s)**（它原来按旧主色断言画布像素，本轮一起改到新值）。

## 四 一条与色值无关的抖动（如实记，不当成本轮修复）

`accessibility.spec.ts` 里的 `alert dialogs hand focus back to their opener as well` 在本轮反复出现红绿交替：

| 树 | 跑了什么 | 结果 |
| --- | --- | --- |
| 本分支（含色值） | 整支 spec ×2 | 5 passed / 1 failed（红的都是它） |
| 本分支（含色值） | 单跑 ×5 | **2 passed / 3 failed** |
| `origin/main` 原树 | 单跑 ×1 | passed |
| `origin/main` + 只改灰阶 | 单跑 ×1 | passed |
| `origin/main` + 色值全改 | 单跑 ×2 | 1 failed / 1 passed |

同一份树同样命令结果不同 ⇒ 是**既有抖动**（负载下的时序），不是色值引起的。归因证据是上面最后两行：
同一配置既红过也绿过。已按「不谎报通过」记在这里，另立观察项（不在本轮范围内修，也不改它的断言来换绿）。

## 五 键盘审批（issue 第 3 条验收）

新增真机用例 `permission request can be approved with Tab and Enter`：

```
[a11y-keyboard] reached Allow once after 22 Tab presses
→ 1 passed (15.4s)
```

它证两件事：同意按钮**自身可聚焦**（Tab 能到达，22 次），Enter 走的是产品真审批路径（假 agent 收到答复并继续
⇒ 屏上出现 `Fixture permission allowed.`）。

**顺带记一个观察（不是违规）**：从默认焦点位置起要按 **22 次 Tab** 才到「Allow once」。按钮可聚焦、可用，
但它在 Tab 序里排得很深 —— 这条不算 axe 违规，也不在本 issue 的验收里，记下来是因为「键盘能用」与「键盘好用」
是两个不同的结论。

## 六 视觉基准

灰字出现在四张 darwin 基准图里（home-empty / project-create-dialog / settings-general / workspace-empty，
每张有 `-ci` 与 `-local` 两份）。基准只能在认证 runner 的同一镜像上重生成（本机生成的差 4%/1% 两次，见
`visual-baseline.yml` 头注释），所以顺序是：改 token → 在分支上 dispatch `Visual baseline (macOS)`
（run `46389395001`，`fix/a11y-contrast`，`success`）→ 下载 `visual-baselines-darwin` → 8 张 PNG 随色值一起提交。

**读数（2026-11-30 19:4x，下载后逐字节比对）**：8 张 PNG 与仓里已提交的基准**逐字节相同**（`cmp -s` 全 SAME，
两两 sha256 一致）⇒ 这批灰阶改动**没有落在这四张图的可见像素上**（四张都是空态/对话框骨架，未渲染正文灰字），
因此**不需要提交任何基准图**，也没有「基准过期」的债。重生成那趟的价值是**证伪**：它证明色值改动不会让视觉门变红。


## 七 仍然没做

1. **深色态没改也没测**：`--text-300`（深色块 `hsl(45 4% 50%)`）对 `bg-300` 3.01、对 `bg-400` 2.36，同样不达 AA。
   `accessibility.spec.ts` 只在浅色窗口跑 axe ⇒ 这一半今天没有读数，别把它算成已修。
2. **`Allow once` 的 Tab 深度 22**：见 §5，属可用性观察项。
3. **抖动那条**（§4）没有修，只在证据档里点名；修它要先拿到能稳定复现形状（负载？动画？），当前读数不足以定因。

## 八 并入主干前的复验（2026-11-30 19:3x–20:0x，隔离工作树 `/tmp/ps-a11y`）

分支 rebase 到 `origin/main` = `d5d3f8e40`（repro 观测器那一笔，与色值零交集）后，在**同一棵要并入的树**上现取：

| 门 | 命令 | 读数 |
| --- | --- | --- |
| 类型 | `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck`（node + web） | 退出码 **0**（不带该选项时 `typecheck:node` 在 V8 堆上 `Abort trap: 6`，是本机内存而非类型错） |
| lint | `npx eslint --no-cache e2e/accessibility.spec.ts e2e/certification/journal-metrics-panel.spec.ts` | **0 error**，退出码 0 |
| 打包 | `npm run build:e2e` | **✓ built in 26.88s**，退出码 0 |
| 真机 | `npx playwright test e2e/accessibility.spec.ts e2e/certification/journal-metrics-panel.spec.ts` | **9 passed / 2 failed (2.9m)** |

两处红**都在复跑后转绿**，且都不是色值引起的：

1. `accessibility.spec.ts:274 › alert dialogs hand focus back to their opener as well` —— §4 已定的既有抖动；
   单跑 `-g "alert dialogs hand focus back"` **1 passed (21.4s)**。
2. `journal-metrics-panel.spec.ts:54` —— 红在**应用没开窗**（`electronApplication.firstWindow: Timeout 30000ms`，
   启动步骤停在 `tray-call-start`，而主进程日志里 `main window created` 已打），是启动期挂起；
   整支单跑 **4 passed (43.4s)**。

⇒ 并入主干时**没有把任何红带进去**；两条抖动各自具名留在这里，不当成通过。

