# 2026-12-31 S3：设置页与弹窗统一布局外壳

## 1. 改造前实测（Playwright 真 Electron 窗口，打包产物 / `out/` 构建，1280×800 与 1024×768）

**第三方许可证弹窗**（设置 → 通用 → Third-Party Licenses，21 条许可证）：

| 读数 | 1280×800 | 1024×768 |
| --- | --- | --- |
| 对话框高 / 内部 `scroll-area-viewport` 高 | 640 px / **4,216 px** | 640 px / **4,216 px** |
| 画到对话框圆角底部以外的元素（未被 overflow 祖先裁掉） | **77** | **77** |
| 「关闭」按钮中心 `elementFromPoint` 命中自身 | **false**（命中列表文本） | **false** |
| `<pre>` 被截断（`scrollHeight > clientHeight`） | **21 / 21**（`max-h-40`） | **21 / 21** |

根因：`Dialog.Content` 只有 `max-h` 没有 `overflow-hidden`，正文是 Radix `ScrollArea`（Root 无高度约束，Viewport `size-full` 撑到 4,216 px），每条许可证 `<pre class="max-h-40 overflow-auto">` 再内层裁一次。

**设置卡片内边距**（`assets/main.css` 旧规则）：`[data-slot='settings-panel'][class~='p-5']{padding:8px 12px 12px}` 把带 `p-5` 的卡片压到 8/12/12 px；而 `divide-y divide-border` 的 5 个面板（定时计划、本地模型、网络、远程控制、归档）根本没有内边距——量到内容距卡片左缘 **25 px**（=24 px 外边距 + 1 px 边框，即 0 padding）。

**通知说明孤行**：`SettingsRow` 控件列 `minmax(12rem,20rem)` 挤压文字列，中文提示「点击通知会把 PureScience 带回前台并打开任务。」在窄窗折出孤字。

## 2. 改动

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/components/ui/dialog-shell.tsx`（新） | 统一长内容弹窗外壳：`max-h-[min(85vh,640px)] flex flex-col overflow-hidden`，header/footer `shrink-0`，正文 `min-h-0 flex-1 overflow-y-auto`（普通滚动 div，不用无高度约束的 ScrollArea）；带焦点归还钩子、可传 footer / panelClassName。 |
| `src/renderer/src/components/ThirdPartyLicensesDialog.tsx` | 改用 `DialogShell`；去掉 `max-h-40`，`<pre>` 用 `whitespace-pre-wrap break-words` 全文展示；列表由外壳正文滚动。 |
| `src/renderer/src/pages/settings/SettingsPanelShell.tsx`（新） | 设置卡片外壳组件（`data-slot="settings-panel"`，`overflow-hidden` + 透传 className/props），所有面板统一走它。 |
| `src/renderer/src/assets/main.css` | `[data-slot='settings-panel']` 增加统一 `padding: 20px 24px`；删除 `[class~='p-5']` 的 8/12/12 覆盖与 `[data-slot='settings-section']` 归零规则。 |
| `src/renderer/src/pages/settings/SettingsLayout.tsx` | `SettingsSection` 水平内边距 `px-5 → px-0`（卡片统一负责水平内边距，避免 40 px 叠加）。 |
| 15 个面板文件 | `AgentPanel / ArchivedPanel / ComputePanel / ConnectorsPanel / EndpointPanel / GeneralPanel / NetworkPanel / ProvidersPanel / RemoteControlPanel / RoutinePanel / RuntimesPanel / SkillsPanel / SpecialistsPanel / StoragePanel / ToolsPanel` 根容器迁到 `SettingsPanelShell`（SpecialistsPanel 6 处）；`p-5` 冗余类去掉。 |
| `src/renderer/src/pages/settings/GeneralPanel.tsx` | 通知行的 `SettingsRow` 改成 `sm:grid-cols-[minmax(0,1fr)_auto]`，让说明占满剩余宽度（控件只是一个 Toggle）。 |
| `e2e/certification/settings-layout-geometry.spec.ts`（新） | 3 条真窗口几何用例：① 23 面板 × 2 尺寸，卡片四边内边距 ≥12 px、无横向溢出；② 许可证弹窗在 2 尺寸下：不越界、关闭按钮可命中、`<pre>` 0 截断、正文可滚动、对话框不高于窗口；③ 中文界面下通知说明末行 ≥ 3 个汉字宽（无孤字）。 |

> 过程记录：第一次全量迁移后打开设置页渲染进程 OOM（V8 4 GB，栈顶 `updateFunctionComponent`）。二分定位到迁移脚本把 `SettingsPanelShell.tsx` 自身的 `<div data-slot="settings-panel">` 也替换成了 `<SettingsPanelShell>`（组件自递归）。改回 `div` 后正常；此后每次构建均为该状态。

## 3. 验证（本机，`out/` 渲染层构建 + Playwright 真窗口）

- `npx playwright test e2e/certification/settings-layout-geometry.spec.ts` → **3 passed (47.2 s)**
  - 面板检查 `46 across 2 window sizes`，0 违例；
  - 许可证弹窗 1280×800：`dialogHeight 640 / viewportHeight 768`，`closeInsideDialog true`，`closeHitTest true`，`escaping 0`，`preCount 21`，`clippedPreCount 0`，`bodyScrolls true`；
  - 许可证弹窗 1024×768：`dialogHeight 626 / viewportHeight 736`，其余同上；
  - 通知说明（中文）：1280×800 与 1024×768 均 `lineCount 1, lineWidths [312], fontSize 14`。
- 独立探针（已删）复测 23 面板：内容距卡片左缘 41–50 px（改造前 25–45），0 横向溢出。
- 渲染层单测：`npx vitest run src/renderer/src/pages/settings src/renderer/src/components/ThirdPartyLicensesDialog.render.test.tsx` → **80 files / 822 passed / 1 skipped**。
- `eslint` 改动目录 0 error；`tsc --noEmit -p tsconfig.web.json` 干净。
- 视觉基线：`settings-general-local-darwin.png` 因卡片内边距变化已重拍（`--update-snapshots`）。**`workspace-empty-local-darwin.png` 在本机也是红的，但与本轮无关**：差异集中在侧栏项目名（红区 x 0–203, y 23–701，9,282 px），基线是 12-25 拍的，之后有 P2-1/P2-2/P2-3 等 UI 提交，属陈旧基线；未提交该图。

## 4. 没做 / 未验证

1. **CI 侧 `settings-general-ci-darwin.png` 未刷新**：`build.yml` 的视觉门用 `-ci` 基线（由 `visual-baseline.yml` 的 workflow_dispatch 在 runner 上生成），本轮内边距改动会让它变红，需要推送后跑该 workflow、下载 artifact 并提交新的 `-ci-darwin` 图。
2. 10 次切换面板/弹窗的连拍截图复核（6 页面 × 2 尺寸）尚未逐张过目（几何断言已过，视觉人工复核待做）。
3. `RoCrateExportDialog` / `ArtifactCompareDialog` 等其它自管滚动的弹窗未迁到 `DialogShell`（本轮范围只到许可证弹窗 + 设置页）。
