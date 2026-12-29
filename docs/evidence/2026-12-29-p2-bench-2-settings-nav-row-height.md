# P2-BENCH-2：设置导航行高 28 → 32（2026-12-29）

起点：`9028f55d4`。承接 `docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md` 的 P2-BENCH-2：实测我方设置左导航 23 项**行高 28px**，原生 System Settings 侧栏 232 宽/行高 **32**、Web 参照首选项 32。

## 改动

| 文件 | 动作 |
|---|---|
| `src/renderer/src/pages/settings/SettingsPage.tsx` | 两处导航项按钮（搜索结果列表 `1147` 行、分组面板列表 `1192` 行）`h-7` → `h-8`（32px）。导航本身 `overflow-y-auto`，行变高后列表在对话框内滚动，不撑高对话框。 |
| `src/renderer/src/pages/settings/SettingsPage.render.test.tsx` | 断言 `h-7` → `h-8`，并注明量测依据（2026-12-29 live benchmark，P2-BENCH-2）。 |
| `e2e/certification/settings-nav-row-height.spec.ts` | 新增真窗口常驻 spec（1100×800）：打开设置 → 量 `nav li > button` 每个按钮 `getBoundingClientRect().height`，全部必须 32（`offSpec` 为空），并断言导航 `scrollHeight > clientHeight`（长列表在对话框内滚动）；`PS_CAPTURE_DIR` 时才存截图。 |

回归契约：把 `h-8` 改回 `h-7` 后，单测断言 `contains('h-8')` 红，真窗口 spec 红在 `offSpec` 非空（28）。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/pages/settings/SettingsPage.render.test.tsx` | 1 file / **66 passed** |
| `npx vitest run src/renderer/src/pages/settings` | 79 files / **815 passed / 1 skipped**（27.58s） |
| `npx eslint`（SettingsPage.tsx、其 render 测试、新 spec） | 0 problems |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0`（`✓ built in 29.76s`） |
| `npx playwright test e2e/certification/settings-nav-row-height.spec.ts --workers=1` | **`1 passed (8.8s)`**（日志 `docs/evidence/bench-logs/2026-12-29-pb2-settings-nav-e2e.txt`；截图 `assets/2026-12-29-pb2-settings-nav-rows.png`） |
| `npx playwright test e2e/certification/typography-min-and-overflow.spec.ts --workers=1` | **`1 passed (25.6s)`**；108 条读数 `issues=0`（23 个面板 × 2 宽度，含设置导航；日志 `bench-logs/2026-12-29-pb2-typography-gate.txt`） |

## 顺带订正（诚实记账）

live benchmark 档里“**无可见总标题（仅 sr-only Settings）**”一句不准确：设置头部条里有 h2 显示当前面板名（14px semibold），首轮读数只量了内容面板节点所以漏掉。已在 `2026-12-29-p2-mature-product-live-benchmark.md` 订正为“面板名只在 56px 头部条内 14px 出现，内容区没有页面级标题”，P2-BENCH-3 的任务描述随之收窄为“页面级标题方案需同时处理 6 个自带标题卡片的面板”。

## 边界

- 只改行高，未动字号（14px）、图标、分组头（12px）、导航宽度（224）与搜索框（32 高）。
- 导航行高 32 后 23 项超出 735px 视口需滚动（之前 28 也已是滚动状态，见 spec 断言）；未做“当前项自动滚入视野”。
