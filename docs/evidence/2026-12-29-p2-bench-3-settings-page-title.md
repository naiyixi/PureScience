# P2-BENCH-3：设置页面级标题进入内容区（2026-12-29）

起点：`3693ec04d`。承接 `docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md` 的 P2-BENCH-3（并订正后的口径）：原生设置面板在内容区有 **26px 页面标题 + 说明**，我方此前只有头部条内 14px 的面板名，内容区没有页面级标题；而 Knowledge / Credentials / Goals and readings / Memory / Token usage 五个面板自带 16–20px 的卡片标题，会与新标题重复。

## 方案（B：内容区页面标题）

| 文件 | 动作 |
|---|---|
| `SettingsPage.tsx` | ① 头部条 h2 在根视图改为应用级标题 `Settings`（`common.settings`）；面包屑子视图不变。② 新增 `activePanelLabel`（当前面板 label）。③ 内容列 `settings-content-scroll > div` 顶部渲染 `data-slot="settings-page-title"`：`sticky top-0 z-10 bg-background px-6 pb-2 pt-6`，内含 `h2.text-[22px] font-semibold leading-7 tracking-[-0.01em]`。仅在 `breadcrumb === null`（根视图）渲染，子视图由头部面包屑承担。 |
| `KnowledgePanel.tsx` | 卡片头部去掉 16px `h2 Knowledge`，保留描述段（注释说明名称由页面标题承担）。 |
| `CredentialsPanel.tsx` | 去掉 `h2 Credentials`，保留图标 + 描述。 |
| `GoalPanel.tsx` | 去掉 `Flag` 图标 + `h2 Goals and readings`（描述保留），并移除因此不再使用的 `Flag` 导入。 |
| `MemoryPanel.tsx` | 去掉 `h2 Memory`，保留图标 + 描述。 |
| `TokenUsagePanel.tsx` | 去掉 `h1.text-xl Token usage`，保留描述与时间范围控件。 |
| `SettingsPage.render.test.tsx` | ① Permissions 用例改为量 `[data-slot="settings-page-title"]` 文本 = `Permissions`、内含 `text-[22px]`，并断言头部 h2 = `Settings`。② 新增用例 `renders the panel name as the content page title and drops it in sub-views`：默认 Model → 切 General 标题跟随 → 点 Add provider 进子视图标题消失。 |
| `e2e/certification/settings-page-title.spec.ts` | 新增真窗口常驻 spec（1100×800）：量标题 `fontSize === '22px'`、`position === 'sticky'`；头部 h2 = `Settings`；对五个原自带标题的面板逐个断言 `settings-content-scroll` 内除页面标题外没有同名 h2；进 Add provider 子视图标题计数 0。 |

回归契约：撤掉内容区标题块后，单测 `title()?.textContent === 'Model'` 与真窗口 `expect(title).toHaveText('Model')` 均红；把五个面板的标题加回去，真窗口的 `duplicates === 0` 断言红。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/pages/settings` | 79 files / **816 passed / 1 skipped**（首轮 815+1 红在 Permissions 用例的 `h2:not(.sr-only)`，已按新结构改写） |
| `npx vitest run src/renderer` | 439 files / **4728 passed / 1 skipped**（后台跑，RC=0） |
| `npx eslint`（SettingsPage + 5 个面板 + render 测试） | 0 problems（修过一次 GoalPanel 未用 `Flag`） |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0`（`✓ built in 32.28s`） |
| `npx playwright test e2e/certification/settings-page-title.spec.ts --workers=1` | **`1 passed (9.7s)`**（日志 `bench-logs/2026-12-29-pb3-settings-page-title-e2e.txt`） |
| `npx playwright test e2e/certification/typography-min-and-overflow.spec.ts --workers=1` | **`1 passed (26.1s)`**，108 条读数 `issues=0`（日志 `bench-logs/2026-12-29-pb3-typography-gate.txt`） |

真窗口几何（临时探针，已删）：标题 h2 `x=319 y=97 686×28`、`textAlign=start`、`22px`；`settings-panel` 卡片（Model/General 等 17 个）`x=319` —— **与标题左缘完全对齐**；`m-5` 卡片（Knowledge/Credentials/Token usage 等 9 个）`x=315`，比标题左 4px（两套面板外边距不同：24px vs 20px，标题取多数派 24px）。标题底 125 → 卡片顶 153，间距 28px。

截图：`assets/2026-12-29-pb3-settings-page-title.png`（Knowledge 面板：22px 标题 + 卡片首行为描述，无重复面板名）。

## 边界

- 说明句只在原本自带描述的面板存在（Knowledge/Credentials/Goals/Memory/Token usage 等）；其余面板仍以各 section 的 `SettingsSection description` 承担解释，**没有**为 23 个面板新写 9 语种一句说明。
- 页面标题吸顶（sticky），滚动时面板内容从其下方穿过；子视图不显示页面标题，改由头部面包屑承担。
- `m-5` 的 9 个卡片面板与页面标题有 4px 左缘差（外边距体系不同），未改其外边距。
- 头部条现在固定显示 `Settings`；面板名只在内容区标题（滚动吸顶）与左侧导航高亮中体现。
