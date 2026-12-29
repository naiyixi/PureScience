# P2-BENCH-1：首页项目列表加页内过滤与排序（2026-12-29）

起点：`b29740b5a`。承接 `docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md` 的 P2-BENCH-1：实测我方首页项目列表**既无列表内过滤也无排序控件**（对照参照：Grafana 列表页有页内搜索 886×28 + tags/owner/starred 复选 + Sort 选择器；Finder 有列头排序 + 全窗口搜索），只有头部的 ⌘K 全局搜索按钮。

## 改动

| 文件 | 动作 |
|---|---|
| `src/renderer/src/pages/home/HomePage.tsx` | Projects 卡片上方新增工具栏（`data-testid="home-projects-toolbar"`，仅在有项目时出现）：① 页内过滤输入（`type="search"`，`Filter projects…`，带清除按钮 `common.clear`）；② 排序 `<select>`（`data-testid="home-projects-sort"`，aria-label `Sort projects`）。状态 `projectQuery` / `projectSort`（`'activity' \| 'name-asc' \| 'name-desc'`），纯视图状态，不入 store。过滤按 `name` + `description` 子串、大小写不敏感（`trim().toLowerCase()`）；排序用 `localeCompare(lang, { sensitivity: 'base' })` 对副本排序，`activity` 沿用原有 `lastActivityAt` 降序（默认不变）。零命中时显示 `home.noMatchingProjects`（含 `{query}`）并保留工具栏以便改查询/清除。行与名称各加 `data-testid="home-project-row"` / `"home-project-name"`。 |
| `src/renderer/src/i18n/{de,en,es,fr,ja,ko,ru,zh,zh-Hant}.ts` | 9 语种各新增 6 键：`home.filterProjects`、`home.sortProjects`、`home.sortRecentActivity`、`home.sortNameAsc`、`home.sortNameDesc`、`home.noMatchingProjects`。de 的 A–Z/Z–A 两个键初稿与英文同字（`Name (A–Z)`）被 `translation-quality.test.ts` 判为“未翻译”，改为 `Name aufsteigend` / `Name absteigend`。 |
| `src/renderer/src/pages/home/HomePage.projects-filter.render.test.tsx` | 新增 6 条渲染测试：① 默认活动序 + 工具栏存在 + `sort.value === 'activity'`；② 输 `ALPHA` 只剩 `alpha notes`，清空恢复 3 行；③ 按 description 命中（`docking` → `Beta analysis`）；④ 零命中显示 `No projects match “zzz”.` 且无行；⑤ 名称升/降序（大小写不敏感）并回到活动序；⑥ 过滤与排序叠加。 |
| `e2e/certification/home-project-list-filter-sort.spec.ts` | 新增真窗口常驻 spec（1100×800 最小宽）：通过 New project 对话框真实建 3 个项目（Zeta bench / Beta analysis / alpha notes），逐条断言默认活动序、过滤、清空、零命中、名称升/降序、回活动序。`PS_CAPTURE_DIR` 环境变量时才存证据截图（正常跑不写盘）。 |

回归契约：撤掉 HomePage 改动后，渲染测试 ① 会红在 `home-projects-toolbar` 为 null（且 `sortBox()` 为 null），②③⑤ 红在行顺序/数量；真窗口 spec 红在 `getByLabel('Filter projects…')` 找不到。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/pages/home` | 5 files / **34 passed**（新文件 6 passed，`--reporter=verbose` 逐条可见） |
| `npx vitest run src/renderer/src/i18n` | 6 files / **63 passed**（9 语种齐译 + 非同英校验通过；首次跑红 2 条＝de 两键同英，已改） |
| `npx vitest run src/renderer` | 439 files / **4727 passed / 1 skipped**（104.03s） |
| `npx eslint`（HomePage.tsx、新测试、新 spec、de.ts） | 0 problems |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0`（`✓ built in 30.48s`） |
| `npx playwright test e2e/certification/home-project-list-filter-sort.spec.ts --workers=1` | **`1 passed (10.3s)`**；带 `PS_CAPTURE_DIR` 复跑 `1 passed (14.4s)`（日志 `docs/evidence/bench-logs/2026-12-29-pb1-home-filter-sort-e2e.txt`） |
| `npx playwright test e2e/certification/typography-min-and-overflow.spec.ts --workers=1` | **`1 passed (27.8s)`**；108 条表面读数 `issues=0`（含 Home 1280/1100 两宽度） |

真窗口证据截图：`docs/evidence/assets/2026-12-29-pb1-home-projects-filter-sort.png`（1100×800，过滤框 + 排序 `Name (A–Z)`，无裁字/重叠——目视复核通过）。

## 边界

- 过滤/排序是**页内视图状态**，离开首页再回来会复位为“全部 + 最近活动”；未做持久化（参照 Grafana 把状态放 URL，本应用首页无路由参数，未引入存储键）。
- 排序只有 3 档（最近活动 / 名称 A–Z / 名称 Z–A）；未做按会话数或建档时间排序。
- 空查询时工具栏仍在（输入框显示占位符），只有“零个项目”时才不渲染工具栏。
- 本次只做 P2-BENCH-1；P2-BENCH-2（设置导航行高 28→32）与 P2-BENCH-3（设置内容区面板标题）留作后续。
