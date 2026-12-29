# P2-BENCH-4：敏感路径确认弹窗加警示图标与 40px 按钮（2026-12-29）

起点：`a674425f3`。承接 `docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md` 的 P2-BENCH-4（原判 parity、备选）：确认弹窗**无警示图标**（原生 `display dialog` 有 66×66 警示图标、Web 参照的确认框有警示标记），两个动作按钮 **高 36**（Web 参照触控档 48、macOS 原生 26）。

## 改动

| 文件 | 动作 |
|---|---|
| `src/renderer/src/pages/workspace/LocalFileBrowser.tsx` | ① 引入 `TriangleAlert`；在敏感路径 `AlertDialog.Content` 标题之上加 `data-testid="local-sensitive-confirm-icon"`、`aria-hidden="true"` 的 40×40（`size-10`）圆形徽标：`rounded-full bg-amber-500/12 text-amber-600 ring-1 ring-amber-500/25 dark:text-amber-400`，内嵌 `size-5` 三角警示图标。② 两个动作（Cancel / Open anyway）改用既有 `size="lg"` 档（`h-10` = 40px），不再单造高度。 |
| `src/renderer/src/pages/workspace/LocalFileBrowser.sensitive.test.tsx` | 既有用例补断言：徽标存在、`size-10`、`aria-hidden`、含 `.lucide-triangle-alert`；两个按钮 className 含 `h-10`。 |
| `e2e/certification/local-file-browser-sensitive-confirm.spec.ts` | 真窗口读数：徽标 `offsetWidth/offsetHeight = 40×40` 且在标题之上（`rect.bottom <= heading.top`）；两个按钮 `offsetHeight = 40`；`PS_CAPTURE_DIR` 时存截图。用 `offset*` 而非 `getBoundingClientRect` 是因为打开动画 `zoom-in-95` 会把实测尺寸按 0.95 缩小（首测读到 38，已改）。 |

回归契约：撤掉徽标后单测 `icon?.className` 为 null、`.lucide-triangle-alert` 查不到，真窗口 spec 红在 `geometry` 的 `aboveTitle/w`；把 `size="lg"` 去掉后单测 `h-10` 红、真窗口 `actionHeights` 读到 36。

## 读数（真窗口，1100×800）

| 量 | 改前（2026-12-29 首测） | 改后 | 原生 / Web 参照 |
|---|---|---|---|
| 弹窗盒 | 420×190，圆角 16 | **420×250**，圆角 16 | 原生 `display dialog` 420×132；Web 参照 550×233、圆角 12 |
| 警示图标 | 无 | **40×40 圆形琥珀徽标**（`TriangleAlert` 20px） | 原生 66×66；Web 参照标题行警示 |
| Cancel | 75×36 | **87×40**（圆角 8） | 原生 82×26；Web 参照 79×48 |
| Open anyway | 119×36 | **131×40**（圆角 8） | Web 参照 79×48 |
| 标题 / 说明 | 18px/600 / 14px | 未改 | 原生正文 13px；Web 参照标题 20px/700 |

## 检查

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/pages/workspace/LocalFileBrowser.sensitive.test.tsx` | 1 file / **3 passed** |
| `npx vitest run src/renderer` | 439 files / **4728 passed / 1 skipped** |
| `npx eslint`（LocalFileBrowser.tsx、其敏感测试、confirm spec） | 0 problems |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0`（`✓ built in 32.31s`） |
| `npx playwright test e2e/certification/local-file-browser-sensitive-confirm.spec.ts --workers=1` | 两次均 **`1 passed`**（28.2s、29.7s；日志 `bench-logs/2026-12-29-pb4-sensitive-confirm-e2e.txt`） |

证据截图：`assets/2026-12-29-pb4-sensitive-confirm-dialog.png`（徽标在标题上方、两按钮等高 40、右对齐）。

## 边界

- 按钮取 **40px**（仓内 `Button size="lg"` 档），未上到 Web 参照的 48：本弹窗是 420 宽桌面弹窗、其余按钮默认 36，48 会在同屏里显得突兀；48 属触控档。原生 macOS 26 更矮。若要统一弹窗规格到 48，应连全仓弹窗按钮一起改，不在本条内。
- 徽标只加在**敏感路径确认弹窗**这一处（P2-BENCH-4 实测对象）；删除项目等其它确认框未加警示图标——那些是删除而非「打开可疑位置」，语义不同；若后续统一弹窗规格再一起看。
- 未改标题/说明字号与弹窗圆角（16px 仍高于 Web 参照 12px，本轮不动）。
