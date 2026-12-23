# macOS 原生版采用记录（B 方案）— 2026-12-22

决定：采用 B（macOS 原生），毛玻璃 × 新拟态皮肤退役。候选分支 `ui-macos-variant` 经拍板后合并回 main。

## 主体改造

- **主题令牌**：`main.css` 的 `:root` / `.dark` 换成 macOS 语义——背景 `#F5F5F7`（深色 `#1C1C1E`）、内容卡片纯白（深色 `#2C2C2E`）、标题 `#1D1D1F`、辅助 `#6E6E73`、hairline `rgb(60 60 67 / .16)`、圆角 8 / 12 / 16px、阴影改为中性低透明度（`0 1px 2px rgb(0 0 0 / .04)` 等）。
- **材质只在 chrome**：删除全局卡片 `backdrop-filter`、半透明白卡、蓝紫冷影、五层径向背景与蓝紫渐变主按钮；毛玻璃改为仅作用于侧栏 `[data-slot='workspace-sidebar-surface']`、设置导航 / 顶栏、菜单 / 弹层、对话框（含 `role="alertdialog"`）。
- **字体**：`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', …, 'PingFang SC'`；保留 `tabular-nums lining-nums` 与字重对比。
- **首页**：品牌字 22px（原 46px）、两栏等宽 1:1、取消右栏下移错落；列表卡 `p-2`、16px 圆角、细边；标题 15px；滚动容器 980px / 36px 留白。
- **设置**：9 个 `SettingsSection` 面板（General / Agent / Providers / Storage / Network / Endpoint / Routine / Remote control / Archived）改为一个 14px 圆角白容器（`[data-slot='settings-panel']`，`divide-y` 行分隔）；`SettingsSection` 改行式（无卡片、无阴影）；导航与顶栏改为 rail material；内容区 `#F5F5F7` 纯色。
- **工作区**：去掉外层 10px 浮层边距；侧栏贴边、material + 右侧 hairline；会话面板纯白、无内边距；消息滚动区与上下渐隐改 `bg-card` / `from-card`，不再露出灰色底。
- **其它对齐**：`AlertDialog`（`role="alertdialog"`）纳入 material；Skill / Artifact mention 弹层改 `bg-popover` + `shadow-menu`；`Input`/`Textarea`/按钮圆角改 8px 级；Onboarding 品牌字 22px、欢迎标题 34→28px；删除 `macos-native.css` 与 `.ui-macos` 作用域开关。

## 审计发现并已修 / 仍未统一

已修：
- 设置面板 `p-5` 与行式 section 的左右内边距叠加（`[class~='p-5'] > [data-slot='settings-section']` 归零）。
- 旧来源契约测试：侧栏 flush、设置 nav/shell class、按钮 `rounded-lg`、会话背景 `bg-card`、mention 弹层 `shadow-menu`、remote 面板 `divide-y` 等全部按新样式更新。
- 首页空态虚线卡 `bg-card/50`、笔记本弹窗 `bg-card/70` 的残留半透明改实色。

后续对齐（同日续做，已完成）：
- 全部 23 个设置页统一到同一 macOS 卡片表面：9 个 `settings-panel` 页（General / Agent / Providers / Storage / Network / Endpoint / Routine / Remote control / Archived）保持 inset 分组列表；其余 14 个自定义页全部加 `m-5` 白底圆角卡片包住原有布局（Skills / Connectors / Tools / Specialists / Compute / Runtimes 用 `data-slot="settings-panel"` + `p-5` 内部留白；Memory、Credentials、Tags 保留 split 双栏；Goals、Execution protection、Permissions、Token usage、Knowledge 加卡片边距与内留白）。section 左右内边距叠加已归零。
- 复检 23 页实窗口截图：无毛玻璃、无空壳、无错位、无裁剪；`settings` 测试 79 files / 814 passed。
- 主进程 `cases:*` IPC / preload / 契约目录 / 发布脚本已全部删除（见 `2026-12-22-remove-case-surfaces.md` 续做）；旧 `home.userCases.*` / `home.casePlaza.*` / `gallery.*` / `home.useCaseGallery*` 词典键已从 9 个语言文件清理完毕。

## 验证

- 渲染层全量：`npx vitest run src/renderer/src` → **431 files / 4676 passed · 1 skipped**；`theme-contrast.test.ts` 通过（light/dark AA）。
- `typecheck:node` / `typecheck:web` exit 0；`electron-vite build` exit 0（39.13s）。
- 真窗口视觉基线（默认即 B）：`npx playwright test e2e/visual-regression.spec.ts --update-snapshots --workers=1` → **1 passed (13.6s；首轮 12.8s)**。
- 真窗口巡检（Settings General + Skills / Connectors / Memory / Storage / Tools）：1 passed (17.1s)，截图见 `/tmp/ps-gate/audit/`（临时）；四页对齐后复查 23 个设置页 1 passed (22.4s)。
- 四页对齐实拍：`docs/evidence/assets/2026-12-22-settings-{skills,connectors,memory,tools}-aligned.png`。
- 四页对齐后的设置页测试：`npx vitest run src/renderer/src/pages/settings` → **79 files / 814 passed · 1 skipped**；eslint 0 error；typecheck:web exit 0。
- 固化实拍：
  - `docs/evidence/assets/2026-12-22-ui-native-home.png`
  - `docs/evidence/assets/2026-12-22-ui-native-workspace.png`
  - `docs/evidence/assets/2026-12-22-ui-native-settings.png`
  - `docs/evidence/assets/2026-12-22-ui-native-project-dialog.png`

注意：本次只更新了 `*-local-darwin.png`；CI 的 `*-ci-darwin.png` 仍未重生成，不冒充 CI 读数。


## 无障碍回归修复（Nightly macOS arm64 P0 certification）

Nightly 的 `e2e/accessibility.spec.ts` 抓到 5 个对比度阻断项（全部 `color-contrast`）：

- 浅色主按钮白字落在 `#4d6bfe` 上对比度 4.33:1（AA 需 4.5）→ 令牌 `--primary` 改为 `#3f5cf0`（白字 5.25:1），按钮 hover `#344fe0` / active `#2d47cc`；`--ring` 仍保留品牌蓝 `#4d6bfe`。
- 浅色 `--muted-foreground` `#6e6e73` 在部分灰底上不足 → `#636366`（白底 5.9:1，`#f5f5f7` 5.4:1）。
- 深色 `--muted-foreground` `#8e8e93` 不足 → `#b0b0b5`（`#2c2c2e` 6.45:1）。
- 深色设置导航 / 顶栏背景漏了深色规则，仍是浅色 rail 材质（`rgba(246,246,248,.78)`）→ 补 `.dark [data-slot='settings-nav'], .dark [data-slot='settings-header'] { background-color: rgb(36 36 38 / 0.74); }`。

验证：`npx playwright test e2e/accessibility.spec.ts --workers=1` → **9 passed (3.8m)**；`theme-contrast.test.ts` **8 passed**；视觉基线 `--update-snapshots` 1 passed（13.4s），4 张 `ui-native-*.png` 已同步。

- 认证用例 `e2e/certification/journal-metrics-panel.spec.ts` 的 `--primary` 像素断言同步到新令牌 `#3f5cf0`（rgb 63/92/240），本地单测 `1 passed (9.2s)`。
- CI 侧视觉基线 `*-ci-darwin.png` 仍为旧外观：通过 `Visual baseline (macOS)` workflow 在 `macos-26` 上以 `CI=true` 重新生成（run `51226804611`，success），只提交 artifact 中的 4 张 `*-ci-darwin.png`，不用本机 `-local-darwin.png` 冒充。
