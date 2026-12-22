# macOS 原生候选皮肤（对比稿）— 2026-12-22

分支：`ui-macos-variant`（已拍板选 B，合并回 main；采用记录见 `docs/evidence/2026-12-22-ui-macos-native-adopted.md`）。候选最初只通过 `html.ui-macos` 作用域 CSS 生效，供并排对比与拍板。

## 按五条落实

| 五条要求 | 候选实现 | 位置 |
| --- | --- | --- |
| 去掉彩色光斑；材质只在侧栏/顶栏/菜单/弹窗 | body 纯 `#F5F5F7`，`background-image:none`；侧栏 `blur(30px) saturate(180%)` 半透 `rgb(246 246 248 / .72)`；设置导航 / 顶栏、菜单、对话框用 material；内容卡片不再模糊 | `src/renderer/src/assets/macos-native.css` |
| 卡片改不透明分组表面，hairline，12–16px 圆角 | 内容 `.bg-card` 改 `#fff`、边框 `rgb(60 60 67 / .14)`、阴影仅 `0 1px 2px rgb(0 0 0 / .04)`、圆角 `--radius-2xl: 1rem`；`[data-slot='card']` 16px；对话框 16px | 同上 |
| 强调色纯色化 | 主按钮 `background-image:none`、纯 `#4d6bfe`，取消发光与 hover 位移；hover 只变深 `#3f5cf0` | 同上 |
| 标题近黑；辅助 `#6e6e73` | `--foreground/#text-000: #1d1d1f`、`--muted-foreground/#text-300: #6e6e73`；字体 `-apple-system, BlinkMacSystemFont, 'SF Pro Text', …` | 同上 |
| 设置改 inset grouped list；首页去巨型品牌字 | 设置面板根 `.space-y-8` 作为一个 14px 圆角白容器，`SettingsSection` 改无边框行 + 底部分隔 hairline；首页品牌字降为 22px、两栏改等宽 1:1、取消右栏下移错落 | 同上 |

补充：工作区去掉外层 10px 浮层边距，侧栏贴边 material + 右侧 hairline、内容区纯白；Three-pane 的浮动感收为 macOS 分栏。深色主题同时提供 `html.ui-macos.dark` 对应令牌。

## 并排对比实拍

4 张对比图（左 A = 当前毛玻璃 × 新拟态，右 B = macOS 原生候选）：

- `docs/evidence/assets/2026-12-22-ui-home-compare.png`
- `docs/evidence/assets/2026-12-22-ui-workspace-compare.png`
- `docs/evidence/assets/2026-12-22-ui-settings-compare.png`
- `docs/evidence/assets/2026-12-22-ui-dialog-compare.png`

原始单屏素材：`2026-12-22-ui-macos-{home,workspace,settings,project-dialog}.png` 与 `2026-12-22-ui-glass-*.png`。

## 验证

- Electron 真窗口（1280×800，light，reduced motion）候选截图：`npx playwright test e2e/tmp-macos-capture.spec.ts --workers=1` → **1 passed (13.5s)**。
- 改动相关测试：`vitest run src/renderer/src/pages/home src/renderer/src/pages/settings/SettingsPage.render.test.tsx src/renderer/src/pages/workspace/WorkspaceSidebar.render.test.tsx src/renderer/src/pages/workspace/ConversationPanel.interaction.test.tsx` → **7 files / 181 passed**。
- `eslint` 改动 TSX → 0 error；`typecheck:web` → exit 0；`electron-vite build` → exit 0（31.57s）。

## 待拍板

- 选 B：把 `macos-native.css` 的规则并入主样式、移除毛玻璃样式与 `.ui-macos` 开关，并重新生成 4 张基线。
- 选 A：删除此分支与候选 CSS，保留当前毛玻璃版。
