# UI 去「AI 味」P0 四项（2026-12-28）

依据：用户给出的《UI 去 AI 味 · 10 项设计审查清单》+ 评论区额外信号；本轮只做上一轮审计里列为 P0 的四项。

## 改了什么（量与落点）

| # | 项 | 动作 | 量 |
|---|---|---|---|
| 1 | 字体过小 | `text-[8px]`…`text-[11.5px]`（含 10、10.5、11、11.5）全部改为 `text-xs`（12px）；不再有低于 12px 的字号 | 601 处 / 143 文件；改后 `grep "text-\[\(8\|9\|10\|11\)"` = **0** |
| 2 | 圆角滥用 | `rounded-2xl` / `rounded-3xl` → `rounded-xl`；药丸 chip（同一 className 里同时有 `px-*` + `py-*` 且不是圆点/进度条/头像）`rounded-full` → `rounded-md`；状态点、进度条、拖拽手柄、头像仍 `rounded-full` | 76 处 → rounded-xl；47 处 pill → rounded-md（21 文件）；`rounded-2xl\|rounded-3xl` = **0** |
| 3 | 成功态也高亮 | `JobStatusBadge.tsx`：`success` 由绿底绿字改中性 slate（与 queued/cancelled 一档）；药丸去掉 `uppercase tracking-wide` | 测试 `applies green styling for success` → `keeps success neutral instead of highlighting the normal outcome`（断言不含 `green`、含 `slate`） |
| 4 | 标点（`·` / `—`） | 只改词典 `en.ts` / `zh.ts`（逐行只动值行）：en `' — '→', '` 189、`'— '→''` 2、`' —'→':'` 2、`' · '→', '` 129、`'· '→''` 1（271 行）；zh `'——'→'：'` 132、`' — '→'，'` 20、`' · '→'，'` 124、`'· '→''` 1（229 行），再把 `' ： '` 收紧为 `'：'`。改后 en 值里 `·`=0、`—`=0；zh 剩余只在注释行 | 共 500 行 |

设计文档 `docs/design.md` 同步：`rounded-2xl`→`rounded-xl`、`text-[11px]`→`text-xs`、圆的适用面改为「状态点/进度条/拖拽手柄 `rounded-full`；chip/标签 `rounded-md`」。

## 测试期望同步（因为词典与类名变了）

- 24 个测试文件按新词典改期望串（如 `Available · 7`→`Available, 7`、`Installed · 1`→`Installed, 1`、`R2 — …`→`R2, …`）。
- 6 处**恢复原文**：这些串来自组件里的硬编码字面量、不是词典（`# status: estimated · needs review`、`x anchors 0/2 · …`、`pubmed · search_articles`、composer 占位符 `Ask anything — / skills · …`、`1 · now`、`Retained analysis · Source session deleted`、`conda: default-python · PureScience`、`2 of 2 · 2 conda, 0 pypi`、`Chrome on iOS · iOS/iPadOS`、`Incoming version1.3.0 · downgrade`、`Imported · Original version 1.2.0 · …`、`Built-in · Version 1.2.0`、`MET1.CA — GLY2.CA: 5 Å`、`已执行 · 单残基：…`、`100+ 行，3 列`、`A trial of something · 2024 · Lancet`、`PDF · evidence.pdf · p.1`）。
- 2 处**选择器随类名改**：`ComposerAgentControlsMenu.interaction.test.tsx` `span.text-\[11px\]`→`span.text-xs`；`SkillDetailView.render.test.tsx` `span.rounded-full`→`span.rounded-md`。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer` | **436 files / 4706 passed / 1 skipped**（0 failed） |
| `npx eslint`（175 个改动文件） | **0 errors**，3 warnings 均为既有 react-hooks 提示（NotebookPreview / WorkspaceMessageScroller） |
| `npm run typecheck:web` | 无错误输出 |
| `grep "text-\[\(8\|9\|10\|11\)" src/renderer/src` | 0 |
| `grep "rounded-2xl\|rounded-3xl" src/renderer/src` | 0 |

中途读数备查：第一次全量跑 24 文件 / 43 测试红（全是期望串），按上节逐条同步后二轮剩 21 红（为硬编码串误改），再恢复后三轮剩 4 红，修完 2 个选择器后全绿；`ZoomablePreview.render.test.tsx` 一次在并行负载下红、单文件跑 4 passed（时序型，不计缺陷）。

## 未做

- 真窗口（Playwright）截图 / 溢出复测：字号从 10–11px 抬到 12px，有挤爆边界的风险，需要在真窗口再过一次 `docs/evidence/2026-12-27-ui-surface-survey-round2.md` 的同一套探测器。
- 另外 7 个语种（de/es/fr/ja/ko/ru/zh-Hant）词典的标点未动（本轮只 en、zh）。
- 清单剩余项（弹窗嵌套 3 处、万能动词 9 个键、骨架屏、设置 23 panel 分组等）仍按 P1/P2 待做。
