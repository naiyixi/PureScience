# 2026-12-01 深色余量面：PDF 预览与 Notebook 的真窗口读数，外加采样器自己的两个「静默当通过」

issue #79（#76 结案时具名留下的那一半）。工作树 `/tmp/ps-r227`（分支 `probe/dark-remaining-surfaces`，
基线 `b5afaa07a`）；本机 macOS、未打包的 electron-vite 产物、真窗口。

## 一 一句话

`#79` 点名的三个面里，**PDF 预览与 Notebook 拿到了真窗口读数**（axe 0 blocking、灰阶 0 低于 AA，
跳过项逐条列名），并在取读数的路上各揪出一个 **axe critical 的真缺陷**；**图表面板仍是「未测量」**——
产品里没有 DOM 文字可判（理由见 §六 第 1 条），不许把它读成绿。

## 二 采样器：补掉两个「静默当通过」的洞，再补一条自证

#79 要求「同一套仪器，别新造」。这一轮没有换仪器，但把它的三处**沉默**改成了读数：

| 原来的行为 | 问题 | 现在 |
| --- | --- | --- |
| 只认 `rgb()/rgba()` 颜色 | Tailwind v4 的 computed 颜色是 `oklab(0.9427 … / 0.7)`，正则读不出 ⇒ 这些节点**从未被判过**，日志里一句「0 below AA」把它们盖住了（旧日志实见 Sent / Completed / Elapsed / Usage 四条被丢） | 1×1 canvas 让浏览器自己转色（`fillStyle` + `getImageData`），并用 `CSS.supports('color', value)` 守卫：不可解析的颜色**不会**静默读成黑，会进跳过名单 |
| `alpha < 1` 的文字直接跳过 | 半透明字（`text-muted-foreground/70`）在深色下是“淡”，跳过等于不算 | 按「文字色合成到已解析的不透明祖先背景」实测（单层合成；祖先 `opacity` 不合成，见 §六 第 3 条） |
| 跳过 = 什么都不说 | 跳过即未判，但绿行读起来像“清” | 每个跳过项逐条打印 `reason + selector + 文本前 40 字` |
| 绿行不说量了几个节点 | 「0 below AA, 0 skipped」与「这个面根本没有文字」打印出来一模一样 | 新增 `judged` 计数：`N text node(s) judged, M below AA, K skipped`；`judged === 0` 时额外打一行「nothing judged on this surface」 |

外加一条新跳过理由：`color[3] === 0`（全透明）的 span 是 pdf.js 叠在 canvas 字形上的**选区层**，
它不上色（不是低对比），按「paints nothing」列名，不参与判分。

## 三 取读数时揪出的两个真缺陷（都是 axe critical）

### 1. PDF 预览：预览标签栏的关闭按钮被“提升”成了 tab

```
"id": "aria-required-children",  "impact": "critical"
<div role="tablist" aria-label="Open previews" aria-orientation="horizontal" …>
```

每个 tab 里那个关闭 X 在外层 `role="presentation"` 的包装里，presentation 层会把子节点**交给父节点**，
于是 `<button>` 成了 tablist 的直接子节点——tablist 只允许 `role="tab"` 子节点。

修法（`PreviewPanel.tsx`）：X 是纯指针 affordance（本来就 `tabIndex={-1}`，不在 Tab 序里），
键盘与读屏到同一条命令的路径是 **tab 自己的右键菜单（Shift+F10）**，故 `aria-hidden="true"` 把它移出
可访问树，而不是给它造一个假 tab 角色。修后该面 axe **0 blocking**。

### 2. Notebook：终端输入框挂着 combobox 的属性却没有 combobox 角色

```
"id": "aria-allowed-attr",  "impact": "critical"
<textarea … data-testid="kernel-terminal-input" aria-expanded="false">
```

变量补全的 `aria-expanded` / `aria-controls` 挂在普通 `textarea` 上，属不支持的属性，读屏也拿不到
「建议列表开了」的信号。修法（`NotebookPreview.tsx`）：补 `role="combobox"` + `aria-autocomplete="list"` +
`aria-haspopup="listbox"` + `aria-activedescendant`（指向高亮项），并给每个 `role="option"` 补 `id`。
修后该面 axe **0 blocking**。

## 四 读数（本机真窗口，`npx playwright test e2e/accessibility.spec.ts --grep dark`）

两个面都经**产品自己的写入路径**到达，不是测试摆的静态 DOM：PDF 由夹具 agent 走 artifact 工具写真文件、
从会话里的生成文件卡点开；Notebook 面板由 provenance 夹具跑一次真 Bash 单元格后**自己提升**到预览台。

| 面 | axe blocking | judged | 低于 AA | 跳过（逐条列名） |
| --- | --- | --- | --- | --- |
| PDF preview (dark) | **0** | 37 | **0** | 3：`visibility: hidden` × 1（隐藏的文件名胶囊）；`fully transparent text` × 2（pdf.js 选区层 "Region evidence" / "Figure 1. Measured response"） |
| Notebook pane (dark) | **0** | 74 | **0** | 2：`visibility: hidden` × 2（`region-evidence.pdf` / `provenance-evidence.txt` 的隐藏文件名片） |
| Home / New project / Workspace / Settings / Permission request / File preview (dark，回归) | 0 | 43 / 50 / 17 / 109 / 25 / 53 | 0 / 0 / 0 / 0 / 0 / 0 | 仅文件预览 1 条 `visibility: hidden` |

`judged` 是本轮新增的计数：仪器升级后这些面**判过的节点数**第一次有数（旧读数只有「0 below AA」）。

## 五 变异验证（#79 第三条验收：新面不许空转）

把 `.dark` 的 `--text-100/200/300` 从 `73/68/64%` 换回 #76 改前的 `62/56/50%` → `npm run build:e2e` 重建 →
单跑新用例：

```
1) e2e/accessibility.spec.ts:388:5 › … dark data surfaces
   Error: PDF preview (dark) has blocking axe violations
   "id": "color-contrast", "impact": "serious"
     <span class="ml-1 shrink-0 text-[11px] text-text-300">834 B</span>
     <span class="font-medium text-text-200">Reviewer</span>
     <span class="text-text-300">Review error · no verdict</span>
   1 failed
```

恢复 token → 重建 → 同一条命令 **2 passed (19.4s)**、八面 0 below AA。⇒ 新面的绿是它自己量出来的，
不是「没量到」的绿。

## 六 边界与具名未办

1. **图表面板：仍是「未测量」，不许当绿。** 产品里没有图表面板这样的 DOM 组件——依赖里没有任何图表库
   （只有 `@streamdown/mermaid`，那是流程图/关系图），Notebook 的图形输出是内核捕获的
   `<img src="data:image/png;base64,…">`（`notebook-run-figures.ts` 只收 `image/*`）。坐标轴刻度、图例、
   hover 读数**都在位图里**，DOM 采样器结构上判不到；要判得做位图像素级对比度分析，那是**另一件仪器**，
   #79 明写「别新造」。⇒ 这一格保持未测量，已立成 **#80**（「判像素还是判样式」待拍板）。
2. **PDF 页面正文的字形是 canvas 光栅**：能判的只有 DOM 里那层（工具条、页码、缩放提示、标签栏、审阅面板）；
   页面上的字由 pdf.js 画进位图，同 §六 第 1 条同一类限制。
3. **祖先 `opacity` 未合成**：只做了一层「文字 alpha 合成到不透明背景」，元素自身或祖先的 `opacity`
   不参与计算（既有跳过规则 `opacity < 0.35` 保留）。本轮读数里没有命中这条的节点。
4. **只取 macOS 未打包产物的读数**；Windows/Linux 车道不跑这组采样。六面那支是**回归**，不是新读数。
5. **这条 lane 在 main 直推时不会被跑**：`.github/workflows/pr-gate.yml` 的 `e2e_accessibility_macos` 只在
   `pull_request` / `merge_group` / 手动 `workflow_dispatch` 上触发；main 推送跑的是 `Windows Full Test`（vitest 分片）
   与 `Nightly`（lint+typecheck+test+package+四平台 P0 认证）。⇒ 本档读数是**本机真窗口**，不是 CI 读数；
   要把这组采样纳入日常门禁需另立一笔（改车道或加 main 触发），不在本单元范围。
6. **`alert dialogs hand focus back to their opener as well` 在本机整份跑里红**（`:613` 等 Settings dialog 可见，
   Escape 把两层一起关掉）。这是 **#76 证据档 §五 第 1 条已用未改动的 `origin/main` 复现过的既有 flake**，
   不是本单元引入；本单元三个文件（`PreviewPanel.tsx` / `NotebookPreview.tsx` / 本 spec）都不走那条焦点路径。
   归 #77 那类不稳定。

## 七 门禁

| 项 | 命令 | 读数 |
| --- | --- | --- |
| 深色两支（含新面） | `npx playwright test e2e/accessibility.spec.ts --grep dark` | **2 passed (19.4s)** |
| 整份 a11y 规格 | `npx playwright test e2e/accessibility.spec.ts` | **8 passed / 1 failed**（仅 §六 第 5 条的既有 flake，1.4m） |
| 定向单测 | `npx vitest run PreviewPanel.test.tsx PreviewPanel.context-menu.test.tsx NotebookPreview.{gate,rerun,stale-lineage}.render.test.tsx` | **5 files / 73 passed** |
| typecheck | `npm run typecheck:node` / `:web`（`NODE_OPTIONS=--max-old-space-size=8192`） | 退出 **0 / 0** |
| eslint | `npx eslint --no-cache`（三个改动文件） | **0 error**；NotebookPreview 1 条 `react-hooks/exhaustive-deps` warning 在 `HEAD` 版本上同样存在（`git show HEAD:…` 复跑同一行），非本笔引入 |
| 变异 | 见 §五 | 转红 → 恢复后 2 passed |

## 八 下一轮第一步

- ① 本笔已推上 main（`630c37a7a`）：`Windows Full Test` `46542102242` success（8/8）、`Nightly` `46542101838` success。
- ② #79 已关闭；图表面板的位图判据立成 **#80**（「判像素还是判样式」待拍板，写清了两种判据的代价与边界）。
- ③ 下一步候选：把 `e2e_accessibility_macos` 这条 lane 接进 main 推送（现在只有 PR Gate 跑它），或者回到队列的
  「空闲内核观测/回收」与 M2（后两者都卡拍板）。

## 九 打包态第二份读数（2026-12-02，`Nightly` · `build / Build macos-arm64`）

上一份打包态读数是 v3.1.1 那次 Release（`46672503061`，9 passed / 2.2m）。本条是普通 main 推送的
Nightly 读数，按「连续两跑」的口径取第二份（`277dd2c82` 那笔，作业 `142933835407`，第 22 步）：

| 面（dark） | judged | 低于 AA | 跳过（逐条列名） |
| --- | --- | --- | --- |
| Home | 48 | **0** | 0 |
| New project | 56 | **0** | 0 |
| Workspace | 17 | **0** | 0 |
| Settings | 110 | **0** | 0 |
| Permission request | 25 | **0** | 0 |
| File preview | 56 | **0** | 1：`visibility: hidden`（`dark-accessible-preview.md` 文件名胶囊） |
| PDF preview | 35 | **0** | 3：`visibility: hidden` × 1（`region-evidence.pdf` 胶囊）；`fully transparent text` × 2（pdf.js 选区层） |
| Notebook pane | 74 | **0** | 2：`visibility: hidden` × 2（`region-evidence.pdf` / `provenance-evidence.txt`） |

键盘：`reached Allow once after 22 Tab presses`。

**这一跑不是干净的绿**：汇总行是 `1 flaky` + `8 passed (6.1m)`，flaky 就是
`e2e/accessibility.spec.ts:314 › has no blocking accessibility violations in the dark theme` ——
首次尝试 20:57:46Z 起、20:59:56Z 就切到 `(retry #1)`，中间 **130 s 没有任何失败行**，
而 `playwright.config.ts` 的 `timeout` 是 **120 s** ⇒ 是**测试级超时**，不是对比度断言红。
retry 里同一批面全部 0 below AA（上表）。原因很直白：这条用例走八个面、中间还整窗 reload 一次
（`app.configureFakeAgent()`），是这一份里最长的用例，在共享 runner 高峰上贴到了 120 s 上限。

处置（本笔）：只给这一条 `test.setTimeout(240_000)`，附注写明依据与日期；**不改任何断言**，
`retries` 仍为 `CI ? 1 : 0`。⇒ `retries: 0` 的收紧判据**还没满足**：两跑里有一跑靠 retry 才过，
先把这个超时上限修掉，再取两跑干净的读数才谈收紧。

边界：失败原因的正文没有进作业日志（line reporter 只在硬失败时打），`Upload accessibility failure
artifacts` 这一步在 flaky 情形下是 `skipped`；上面「是 120 s 超时」的判据来自时间戳差与配置值，
不是从错误文本读来的。
