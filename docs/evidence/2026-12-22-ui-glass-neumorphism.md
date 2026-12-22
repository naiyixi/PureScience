# UI 核心重做：新拟态 × 毛玻璃 — 2026-12-22（已退役）

历史记录：本版已被 2026-12-22 拍板采用的 macOS 原生版取代（`2026-12-22-ui-macos-native-adopted.md`）。
替代 2026-12-22 早先的「极简浅灰」版本（`docs/evidence/2026-12-22-ui-minimal-refresh.md` 为历史记录）。这一版的核心是「透」与「浮」：清冷浅灰蓝底、半透明白卡、冷调柔影、大圆角，所有视觉都围绕工作内容让位。

## 设计令牌与实现

| 项 | 取值 / 位置 |
| --- | --- |
| 背景 | `main.css` body：浅蓝灰底 `#eef3fb` + 五层低饱和径向光斑（DeepSeek 蓝 `77 107 254` / 淡紫 `139 124 255` / 冰蓝 `126 200 255`），`background-attachment: fixed` |
| 半透明卡片 | `--card: rgb(255 255 255 / 0.58)`、`--popover: rgb(255 255 255 / 0.84)`；`.bg-card` 加 `backdrop-filter: blur(24px) saturate(160%)` 与 `border-color: rgb(255 255 255 / 0.72)` |
| 玻璃面板 | `[data-slot='card']`、`.bg-rail-card-bg`、`.bg-popover` 同样毛玻璃；`[role='dialog']` 用 84% 白 + `blur(32px) saturate(170%)`，避免对话框文字被透穿 |
| 大圆角 | `@theme inline` 新增 `--radius-2xl: 1.625rem`（26px），`--radius-xl` 22px；卡片 / 面板 / 对话框统一 26px |
| 冷调柔影 | `--shadow-card-value`、`--shadow-card-opaque-value`、`--shadow-menu-value`、`--shadow-dialog-value` 改成大面积低透明度蓝紫影 `rgb(76 104 220 / …)` / `rgb(126 132 255 / …)` + 顶部 1px 内高光；没有死黑投影 |
| 配色 | 标题 `--foreground: #334455`；`text-000 hsl(210 25% 27%)`（即 `#334455`）；辅助文字 `#5f6f84`；主 CTA 仍是 DeepSeek 蓝 `#4d6bfe`，仅按钮 / 关键行动点使用；图表 `--chart-1..5` 改高饱和冷色渐变（小面积） |
| 标题与留白 | 首页品牌字 `sm:text-[46px]`、`tracking-[-0.045em]`、`#334455`；首页两栏改为 `1.08fr / 0.92fr`，右栏下移 `lg:mt-20`，形成错落与前后层次；列表卡 `p-3 sm:p-4`、行 `px-4 py-3.5 sm:px-5` |
| 设置 | `SettingsSection` 改为半透明卡片（`bg-card p-6 shadow-card backdrop-blur-2xl sm:p-7` + 26px 圆角），每组只讲一件事；右侧内容区透明、顶栏玻璃化；左导航保留毛玻璃 |
| 原语 | `Card` 用 `shadow-card`；主按钮加蓝紫柔光与 hover 上浮；`Input` / `Textarea` 用半透明白底 + 内阴影；`dialog-chrome` 遮罩保持 `bg-black/50 backdrop-blur-[2px]`（既有契约） |
| 排版 | 正文 `font-variant-numeric: tabular-nums lining-nums` 让数字对齐；标题 600 / 正文 400 的字重对比；字体仍走系统 Inter 优先栈，不引入网络字体 |
| 动效 | 卡片阴影 / 背景色过渡 500ms `cubic-bezier(0.22,1,0.36,1)`，按钮 hover 上浮 0.5px–1px，slow / low-contrast / damped |

## 实机读数（Electron 真窗口，1280×800）

- 首页临时探针：`[data-slot="case-plaza"]` / `case-market` / `capability-samples` / `use-case-gallery` 均 0；
  一张 `.bg-card` 计算样式：`backdropFilter="blur(24px) saturate(1.6)"`、`backgroundColor="rgba(255, 255, 255, 0.58)"`、
  `borderColor="rgba(255, 255, 255, 0.72)"`；品牌标题 `color="rgb(51, 68, 85)"`；body `backgroundImage` 为五层径向渐变。
- 真窗口视觉基线：`npx playwright test e2e/visual-regression.spec.ts --update-snapshots --workers=1` → **1 passed (18.9s；首轮 21.1s)**，4 张实拍：
  - `docs/evidence/assets/2026-12-22-ui-glass-home.png`
  - `docs/evidence/assets/2026-12-22-ui-glass-project-dialog.png`
  - `docs/evidence/assets/2026-12-22-ui-glass-settings.png`
  - `docs/evidence/assets/2026-12-22-ui-glass-workspace.png`
- 渲染层全量：`npx vitest run src/renderer/src` → **431 files / 4676 passed · 1 skipped**；`theme-contrast.test.ts` 通过；
  `typecheck:web` exit 0；`electron-vite build` exit 0（49.51s；前一轮 51.55s）。

## 注意

- 本次更新的是 `*-local-darwin.png` 基线；CI 的 `*-ci-darwin.png` 尚未重新生成（与上一版相同的 runner 容量问题，未把本机读数冒充成 CI 读数）。
- 删除的功能入口见 `docs/evidence/2026-12-22-remove-case-surfaces.md`；主进程 `cases:*` 兼容层仍无界面入口。
