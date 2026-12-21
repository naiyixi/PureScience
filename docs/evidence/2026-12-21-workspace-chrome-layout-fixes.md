# 工作台交互五项修复：右侧悬浮键重叠 + 拖窄右栏后发送键溢出（2026-12-21）

用户实测（3.2.2，四个智能体同题）报的五项界面问题，全部是同一个根因的几种表现：

| # | 用户看到 | 根因 |
| --- | --- | --- |
| 图一 | 右侧文件框往左拖，发送键溢出对话框 | 输入卡片底部工具条 `@container/composer flex items-center gap-1` 单行不换行：`+`(32) + 代理控制菜单 + 上下文用量 + 「详情」链接 + 模型选择器(`shrink-0`，最宽 220) + 发送(32) 的最小宽度 > 卡片可用宽度，且卡片没有 `overflow-hidden` → 按钮被推到圆角边框外 |
| 图二 | 打开侧聊，取消键与「侧页键」重合 | 预览切换 `absolute right-2 top-0 z-40` 挂在整个工作台容器上：侧聊面板（w-80）一开就占住右缘，预览切换正好压在侧聊面板头的关闭 X 上 |
| 图三 | 开很多文件，文件取消键与侧聊键重叠 | 预览顶栏为悬浮键留的 `pr-14`(56px) < 两个键实际占位（28+4+28+8 右距=68px），标签条可以滑到悬浮键下面 |
| 图四 | 打开侧聊，侧聊键与「链接文件夹」键重合 | 侧聊键开时 `right-[20.5rem]`（20rem 面板 + 0.5rem 缝）落在预览面板右侧；预览收起时这里就是对话头，正好压在头部的「链接文件夹」按钮上 |
| 图五 | 三个键排版没对齐、不合理 | 三个键各自 `absolute` + 手调坐标（`left calc(...)` / `right-2` / `right-11` / `right-[20.5rem]`），不在一个 flex 行里，纵向也不一致 |

## 改法（只动工作台 chrome 的布局，不动功能）

- `src/renderer/src/pages/workspace/WorkspacePage.tsx`
  - 新 `WorkspaceTopControls`：预览切换 + 侧聊切换放进**一个** `absolute top-0 z-50 flex items-center gap-1` 簇（`data-testid="workspace-top-controls"`），`right: calc(var(--side-chat-panel, 0rem) + 0.5rem)`。
  - 两个按钮本身不再绝对定位（`PreviewPanelToggleButton` / `SideChatToggleButton` 去 `absolute/right-*/top-*`，只保留状态配色）；侧栏切换保持 `top-0` 与右簇同一行。
  - 根容器按 `isSideChatOpen` 设 `--side-chat-panel: 20rem | 0rem`：侧聊一开，整簇同步左移 20rem，始终在侧聊面板左边。
  - `previewToggleRef` 照旧交给预览切换（收起预览后的焦点回到它）。
- `src/renderer/src/pages/workspace/PreviewPanel.tsx`：顶栏 `pr-14` → `pr-[5.25rem]`（84px：两键 60 + 簇 8px 内距 + 面板组 `-mr-[10px]` 外溢 10px = 78px，留 6px 余量；首次按 4.5rem 改后真窗口实测标签条仍可压到簇下 6px，见下）。
- `src/renderer/src/pages/workspace/SideChatPanel.tsx`：`<aside>` 加 `data-testid="side-chat-panel"`（几何断言的锚点）。
- `src/renderer/src/pages/workspace/ConversationPanel.tsx`
  - 对话头 `header` 加 `md:pr-[calc(5.5rem_+_var(--side-chat-panel,0rem))]`：预览收起或侧聊打开时，悬浮簇落在对话头上方时给「链接文件夹」等按钮留出完整空位。
  - 输入卡片工具条：`flex min-w-0 flex-wrap items-center gap-1`；「详情」链接加 `@max-[34rem]/composer:hidden`（窄列先让低优先级文字退出）。
- `src/renderer/src/pages/workspace/ComposerModelPicker.tsx`：触发器类加 `min-w-0 shrink`（Button 基类 `shrink-0` 之前让它死守 220px 不截断）。

## 渲染层单测

- 改 `PreviewPanel.test.tsx`：顶栏保留宽度断言 `pr-14` → `pr-[5.25rem]`（同一不变量，宽度按实测修正）。
- 改 `WorkspacePage.preview-panel-resize.test.tsx`：
  - 预览切换不再要求 `absolute/right-2/top-0`，改为「在 `workspace-top-controls` 簇内、簇为 absolute+flex+gap-1+top-0、簇的 right 用 `--side-chat-panel` 变量」；
  - 新增「两键同簇为相邻 flex 项；点侧聊键后根容器 `--side-chat-panel=20rem`、侧聊面板是独立表面（不含两键）、关闭后回 `0rem`」；
  - 展开态只改背景的断言保留，去掉定位类断言。
- 新增 `ConversationPanel.interaction.test.tsx` 一例：工具条含 `flex-wrap`/`min-w-0`，「详情」按钮带 `@max-[34rem]/composer:hidden`。
- 读数：`src/renderer/src/pages/workspace` 整目录 **183 文件通过 / 1 文件失败（1968 passed / 1 failed）**；失败的是 `session-plan/SessionPlanSurfaces.test.tsx › submits natural-language text 取消计划…`，**单独复跑 21 passed** —— 与本次改动无关的并行负载偶发，未记成回归也未记成已修。
- `PreviewPanel.test.tsx` + `WorkspacePage.preview-panel-resize.test.tsx` 改后 **47 passed**。
- 三处 typecheck：`typecheck:node` rc=0（0 error）、`tsc -p tsconfig.web.json --composite false` rc=0、改动文件 `eslint` 0。

## 真窗口几何读数

新增 `e2e/certification/workspace-chrome-layout.spec.ts`：真窗口（Playwright + 真实 Electron 窗口、fake agent 产出一个 artifact 预览页）逐条量 `getBoundingClientRect`：

- 簇在根容器右侧 8px；预览切换与侧聊切换同高、高 28px、水平间距 4px；
- 预览标签条右缘 ≤ 簇左缘（标签关闭 X 不会再滑到悬浮键下面）；
- 点侧聊键：根 `--side-chat-panel=20rem`，簇右缘 ≤ 侧聊面板左缘（不相交），预览切换/簇与侧聊关闭 X 无交集；关闭后 `--side-chat-panel=0rem`；
- 预览收起 + 侧聊开：对话头「Link folders」按钮右缘 ≤ 簇左缘，与侧聊键无交集；
- 拖 `Resize right panel` 手柄向左 420px 后：发送键完整落在 `<form>` 右边框内（`send.right ≤ form.right − 2`），工具条所有子项不出 `<form>`，工具条 `scrollWidth ≤ clientWidth`，且表单宽度 < 720px（确认确实窄到了原来会溢出的宽度）。

### 读数

（前两次红都属测试自己的基准：① 用 `viewport.width` 当工作台右缘而 `main` 有 10px 外框、且曾把两侧 `top` 改到差 10px；已改回 `top-0` / `py-[10px]` 并用 `main > div` 右缘。② `pr-[4.5rem]` 是按工作台盒右缘算的 68px，但面板组 `-mr-[10px]` 让预览面板一直伸到窗口右缘：实测 tabList.right=1208 > cluster.left=1202，差 6px；改成 `pr-[5.25rem]`（84px）后留 6px 余量。）

```
npx playwright test e2e/certification/workspace-chrome-layout.spec.ts --workers=1 --reporter=line
[chrome] cluster={"left":1202,"right":1262,"top":10,"bottom":38,"width":60,"height":28} topBar={"left":772.8,"right":1280,"top":10,"bottom":50,"width":507.2,"height":40} tabList={"left":780.8,"right":1196,"top":10,"bottom":50,"width":415.2,"height":40}
[chrome] open: cluster={"left":882,"right":942,"top":10,"bottom":38,"width":60,"height":28} panel={"left":950,"right":1270,"top":10,"bottom":820,"width":320,"height":810} close={"left":1226,"right":1258,"top":20,"bottom":52,"width":32,"height":32}
[chrome] preview collapsed: folder={"left":297.1,"right":325.1,"top":16,"bottom":44,"width":28,"height":28} cluster={"left":882,"right":942,"top":10,"bottom":38,"width":60,"height":28}
[chrome] composer after drag: {"form":{"left":257.9,"right":736.1,"width":478.2},"send":{"left":659.1,"right":691.1,"top":753,"bottom":785},"toolbar":{"left":659.1,"right":723.1,"width":64,"scrollWidth":64,"clientWidth":64},"wrapped":false,"childrenOverflow":false}
  ✓  1 e2e/certification/workspace-chrome-layout.spec.ts:52:5 › workspace chrome controls stay aligned and never cover panel controls, and the composer keeps Send inside its card (35.4s)
  1 passed (36s)
```

- 预览开：簇 1202–1262（右缘距工作台盒 8px），标签条右缘 1196 ≤ 1202（留 6px），顶栏与簇同 top=10；两键同高（28）间距 4px。
- 侧聊开：簇整体左移到 882–942，侧聊面板 950–1270（簇右缘与面板左缘相距 8px，无交集），面板关闭 X 在 1226–1258（在面板内），不会再被预览切换压住。
- 预览收起 + 侧聊开：对话头的「Link folders」按钮（297–325）与簇（882–942）无交集。
- 拖宽预览（手柄左移 420px）：表单宽 478px（<720 的窄列判据），发送键 659–691 完全在表单 258–736 内，工具条 `scrollWidth=64=clientWidth`，无子项溢出（`wrapped=false`：这一宽度下 `flex-wrap` + 隐藏「详情」链接已把一行压回卡内，未触发换行）。
- 读数档：构建 `npm run build:e2e` rc=0（2m03s / 后续 3m+，load 偏高），spec 1 passed 35.4s。
