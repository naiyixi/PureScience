# UI 去「AI 味」P0 遗留收口：12px 字号真窗口溢出复测（2026-12-29）

起点：`a89c3e07e`。承接 `docs/evidence/2026-12-28-ui-deai-p0-typography-radius-badge-punctuation.md` 的「未做」第 1 条：字号从 10–11px 抬到 12px（601 处）后，需要在真窗口用同一套探测器复测溢出与最小字号。顺带把上一轮 P1/P2 的「真窗口未复测（骨架屏/行高/整行点击热区）」中可由同一探测器覆盖的部分一并量过。

## 一、探测器（与 `docs/evidence/2026-12-27-ui-surface-survey-round2.md` 同口径）

新常驻 spec `e2e/certification/typography-min-and-overflow.spec.ts`（真窗口 Playwright + fake agent），对可见文本叶子（自带非空文本节点；跳过 `display:none`/`visibility:hidden` 与 `sr-only` 裁剪辅助类）逐条判：

- `tiny-font`：`computedStyle.fontSize < 12px`
- `clipped`：自身 `overflow: hidden/clip` 且 `scrollWidth/Height > clientWidth/Height + 1`，且无 `text-overflow: ellipsis` / `-webkit-line-clamp`
- `over-box`：文字 `Range` 矩形越出最近一个带边框或圆角的祖先盒子 1px 以上（自身带省略号/行数截断的元素除外）
- `beyond-viewport-x`：元素矩形越出视口水平范围 1px 以上

窗口：`1280×800` 与 `1100×800`（应用自定最小宽 `minWidth: 1100`）。表面：对话视图、Files 视图、项目主页、New project 弹窗、Settings 弹窗（逐个点开 23 个导航面板）。

## 二、复测首轮：发现 3 个 12px 后的真溢出（修复前读数）

`1280`：
- `settings/Specialists` `over-box`：`Add specialist` 按钮文字 `978..1115` 越出所属卡片盒 `409..1095`（+20px）
- `settings/Compute` `over-box`：`Add Kubernetes cluster` 文字 `1054..1218` 越出卡片盒 `422..1082`（+136px）

`1100`：
- `settings/Specialists` 同上（`888..1025` vs `319..1005`）
- `settings/Compute` 同上（`964..1128` vs `332..992`）+ `beyond-viewport-x`：按钮矩形 `951..1141` 越出视口 1100 右缘 41px
- `settings/Runtimes`（4 条）：长环境名 `/Users/totota/.hermes/installs/31a6d2855…` 的 `over-box` + `beyond-viewport-x`（`381..1208`）；`System` 徽章越出到 `1216..1277`

其余 20 个 Settings 面板与对话/Files/主页/弹窗全为 0 条；**全表面 `tiny-font` 均为 0**（说明 601 处字号抬升确实不再有 <12px 的可见文本）。

三处根因与修法（均保持原有单测 98 passed）：

1. `src/renderer/src/pages/settings/ExternalComputeSection.tsx`：标题行 `flex items-start justify-between` + 按钮组 `shrink-0 flex-wrap` 在窄宽下被左侧标题挤到容器右外。→ 外层加 `flex-wrap`、左块 `min-w-0`、按钮组换为 `flex min-w-0 max-w-full flex-wrap justify-end gap-2`（去掉 `shrink-0`）。
2. `src/renderer/src/pages/settings/SpecialistsPanel.tsx`：工具栏 `mb-4 flex items-center gap-2` 不换行，筛选 tab + 搜索 + Marketplace + Add specialist 在 1280/1100 挤爆右缘。→ 改为 `mb-4 flex flex-wrap items-center gap-2`。
3. `src/renderer/src/pages/settings/RuntimesPanel.tsx`：环境卡片标题 span 无截断（长路径型 title 把 `System` 徽章顶出视口）。→ `min-w-0 truncate`（徽章自带 `shrink-0`）。

## 三、修复后读数（最终）

`npx playwright test e2e/certification/typography-min-and-overflow.spec.ts --workers=1 --reporter=line` → **`1 passed (41.7s)`**，日志 `docs/evidence/bench-logs/ui-typography-survey-2026-12-29.txt`：

- 54 条表面读数（2 宽度 ×（4 主表面 + 23 Settings 面板）；日志里 live 与汇总各打印一遍共 108 行）**issues 全为 0**；`tiny-font`、`clipped`、`over-box`、`beyond-viewport-x` 合计 0。
- 每宽度依次覆：`conversation` / `files` / `home` / `new-project-dialog` / `settings/{Skills,Tools,Connectors,Credentials,Specialists,Memory,Tags,Compute,Goals and readings,Scheduled tasks,Local models,Network,Execution protection,Model,Agent,Permissions,Runtimes,Storage,Token usage,General,Remote control,Knowledge,Archived}`。

## 四、门禁

- `npx eslint e2e/certification/typography-min-and-overflow.spec.ts` 与 3 个 TSX 改动文件：0 problems
- `npx vitest run src/renderer/src/pages/settings/{SpecialistsPanel,ExternalComputeSection,ComputePanel,RuntimesPanel}.render.test.tsx`：4 files / **98 passed**
- `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e`：`BUILD_RC=0`（`✓ built in 36.81s`）
- `npm run typecheck:web`：`RC=0`
- `bash scripts/pre-push-checks.sh`：通过（日志 `/tmp/ps-gate/typography-prepush.log`）

## 五、诚实边界

- 只量英文界面、浅色主题、上述表面与两个宽度（1280×800 / 1100×800）；深色主题、其余 8 语种、弹窗全开态（下拉菜单/命令面板/审查卡展开/笔记本预览）未在本轮范围内。
- 探测器的 `over-box` 以「最近带边框或圆角的祖先盒」为准，是启发式；`sr-only` 屏幕阅读器文本按 clip 属性跳过（否则会误报 clipped/over-box）。
- 「P1/P2 未做」其余项（7 语种标点、live 对标成熟产品 3 条流程、`LocalFileBrowser` 的 `window.confirm` 自绘确认框）不在本轮，仍留待后续。
