# 2026-12-22 UI 极简重构（Shadcn / Tailwind 令牌 + 间距 + 层级）

**诉求**：极简、干净、圆角卡片；更多内边距与垂直间距；浅灰背景 + 品牌蓝（DeepSeek 蓝 `#4D6BFE`）只用于主 CTA；不用高饱和纯色；H1 醒目、次要信息灰且小、正文 `leading-relaxed`；卡片细边框 + 柔和阴影；按钮 hover 动效；一卡一件事，用留白 + 层级而不是颜色/重描边；动效慢、淡、有惯性。

## 改了什么（按层）

1. **全局令牌（`src/renderer/src/assets/main.css`）**
   - 浅色：`--background #f5f6f8`（浅灰）、`--card #ffffff`、`--foreground #111827`、`--muted-foreground #6b7280`、`--border / --input #e5e7eb`、`--primary #4d6bfe`（`--primary-foreground #ffffff`）；强调色 `--accent #eef2ff`，不再用金色 `oklch(0.87 0.115 82)`；chip 全部收敛为中性灰（`--skill-chip` / `--session-chip` / `--mention-chip` 同一套灰阶），不再用颜色区分模块。
   - 圆角：`--radius: 1rem`（`rounded-md/lg/xl` 随 `--radius` 推导，全局卡片/按钮/输入统一大圆角）。
   - 阴影：`--shadow-card-value` 改为 `0 1px 2px rgb(16 24 40 / 0.04), 0 6px 20px rgb(16 24 40 / 0.045)`；`--shadow-dialog-value` 改为 `0 24px 64px rgb(16 24 40 / 0.16), 0 2px 6px rgb(16 24 40 / 0.05)`。
   - 基础排版：`body` 改为 `bg-background`、`line-height: 1.625`、`letter-spacing: -0.003em`；`h1–h4` `letter-spacing: -0.025em` + `text-wrap: balance`；`p` 支持 `text-wrap: pretty`；选区用品牌色 18% 混合；按钮/链接过渡统一 `cubic-bezier(0.22, 1, 0.36, 1)`。
   - 深色主题同步改中性石墨色阶（`#0e1014` 背景 / `#16191f` 卡片 / `#262b35` 边框 / `#7c93ff` 主色），保留 AA 对比度（`theme-contrast.test.ts` 8 passed）。
2. **Shadcn 原语**
   - `card.tsx`：`rounded-2xl border border-border shadow-sm`、`--card-spacing: 6`（24px，sm 16px）、header 间距 1.5、标题 `font-semibold tracking-tight`、描述 `text-sm leading-relaxed text-muted-foreground`、footer 顶边 + `bg-muted/40`。
   - `button.tsx`：`rounded-xl`、`duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]`；default（品牌蓝 CTA）hover 上浮 1px + 品牌柔光阴影 + active 回弹；outline 保持平面只做 `hover:-translate-y-px hover:bg-muted`；尺寸整体放宽（default `h-9 px-3.5`，sm `h-8 px-3`，lg `h-10 px-5`，icon 9 / sm 8 / lg 10）。
   - `input.tsx` / `textarea.tsx`：`rounded-xl bg-card`、`leading-relaxed`、focus ring 品牌色 15%；`badge.tsx` 默认改为中性灰；`dialog-chrome.ts`：遮罩 `bg-black/50 backdrop-blur-[2px]`（模糊而非硬描边）、面板 `rounded-2xl p-6`、标题 `text-lg tracking-tight`、说明 `leading-relaxed`、footer `mt-6 gap-2.5`。
3. **页面与卡片容器**
   - Home：主容器 `max-w-[1120px] px-5 py-8 sm:px-10 sm:py-12`；品牌标题改无衬线 30/32px semibold tracking-tight；区块标题 18px semibold + `mb-4`；列表卡 `rounded-2xl border border-border bg-card p-2.5 shadow-card` + 行内边距 `px-3.5 py-3 sm:px-4`；列间距 `gap-10 sm:gap-12`；空态 `px-6 py-14`；「新建项目」改 default 品牌 CTA。
   - Workspace：会话面板容器 `p-3 pl-5`、header `px-5 pb-4 pt-3 gap-3`；侧栏卡 `rounded-2xl border border-border/80`、内边距 `px-4 pt-4`、项目名改无衬线 17px semibold；会话行 `rounded-xl px-3 py-2`、hover 过渡 300ms 惯性曲线；composer 卡 `rounded-2xl border-border bg-card px-4 py-3 shadow-card`。
   - Settings：SettingsSection 标题 17px tracking-tight、描述 `mt-1 text-sm leading-relaxed`、内容 `mt-5`；SettingsRow `min-h-16 py-4`、标签 15px、说明 `mt-1 text-sm leading-relaxed`、列间距 8；导航 `bg-card/95 backdrop-blur-xl p-4`、内容头 `h-14 px-4 md:px-6`、内容区背景浅灰 + `max-w-[920px]`；9 个面板根容器从 `p-5 space-y-5` 改为 `px-7 py-8 space-y-8`。
   - Onboarding：容器 `max-w-[1080px] px-6 py-10 sm:px-10 sm:py-14`；标题 34px semibold tracking-tight；说明 `text-[15px] leading-relaxed`；卡片 `min-h-[440px] rounded-2xl bg-card`；步骤头/脚统一 `px-8 py-7 / py-4`、`rounded-t-2xl / rounded-b-2xl`。
   - 通用卡片模式（15 个 renderer 文件）：`rounded-xl/2xl border border-border bg-card p-4→p-6 shadow-sm` 等统一放大内边距；另有 `ProjectFilesView` 等过滤按钮跟随原语尺寸/圆角。

## 门禁与读数

- `NODE_OPTIONS=--max-old-space-size=6144 npx vitest run src/renderer/src` → **438 files passed / 4730 passed · 1 skipped (4731)**（含 8 条 `theme-contrast` AA 对比度用例）。
- `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.web.json --composite false` → exit 0。
- `npx eslint --fix` 改动的 tsx → 0 error（仅 main.css 被 ESLint 忽略的 warning）。
- `NODE_OPTIONS=--max-old-space-size=8192 npx electron-vite build` → **exit 0 / built in 49.32s**，产物 `out/renderer/assets/index-nC_v-fAP.js` 与 `preload-helper-Cy7XgHVa.css` 已重生成。
- 契约测试随设计更新：共享弹窗契约（`rounded-2xl` + `backdrop-blur-[2px]`）、`ConversationPanel` header `px-5/pt-3`、composer `border-border + shadow-card`、job bar `bg-card`、`SettingsPage` 导航 `bg-card/95 w-[min(86vw,340px)]` 与面板 `space-y-8`、`PermissionsPanel` h3 `text-[17px]`、`ProjectFilesView` 按钮 `rounded-xl`；功能断言未删。

## 诚实边界

- 真窗口：在 ps-p13 的 Electron 构建上实机跑 `npx playwright test e2e/visual-regression.spec.ts --update-snapshots --workers=1`（**1 passed, 12.4s**），取得并核对 4 张实拍：首页 `docs/evidence/assets/2026-12-22-ui-home-actual.png`、新建项目弹窗 `…-project-create-dialog-actual.png`、设置页 `…-settings-general-actual.png`、工作区 `…-workspace-empty-actual.png`；逐张检查无重叠/贴边/溢出/低对比，层级与留白正常。本地基线 `e2e/visual-regression.spec.ts-snapshots/*-local-darwin.png` 已随之更新。
- CI runner 基线：`visual-baseline.yml` 首次 dispatch（run `50983091237`）因该工作流只跑 `npm run build`、未生成 `out/purebio-agent` 而失败（fixture `purebio-runtime-seed.ts:41`）；已把该步骤改为 `npm run build:e2e`（commit `a55c3e665`）。重跑 `50983962553` 首次排队 15 分钟因 GitHub macOS arm64 容量不足被取消，rerun attempt 2 成功（`Regenerate baselines` + `Upload baselines` success）；已下载产物并把 4 张 `*-ci-darwin.png` 替换为 runner 生成值，本机 `npx playwright test e2e/visual-regression.spec.ts --workers=1` 在 local 基线复跑通过（1 passed）。
- 视觉回归旧基线 diff 属预期（设计重构），非产品回归。
- 仅改视觉层与随动测试契约，未改任何 IPC / 数据 / 权限逻辑。
- feed 指针仍待 deploy host 慢速镜像完成（见上一条 release 记录；`check-feed-pointer.sh 3.2.3` 2026-12-22 12:31 仍 fail）。
