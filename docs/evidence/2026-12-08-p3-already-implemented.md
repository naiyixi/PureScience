# P3 核实：能力早已实现，我加的那一层是重复面，已回退（2026-12-08）

## 结论

P3「失败活动自述原因 + 工具名映射」**代码侧早就做完了**，不需要新实现：

| 半边 | 落在哪 |
| --- | --- |
| 原因非空 | `src/main/acp/runtime-events.ts:240-245`——失败且适配器没给任何 detail 时，写入 `The agent reported this call as failed without any output (<tool>).`，工具名按 `extractProviderToolName → title → kind → 'unknown tool'` 兜底 |
| 行写工具名 | 渲染层 `createToolActivityTitle` 用 `providerToolName` 覆盖泛化标题（既有单测钉着） |
| 真窗口判据 | `e2e/certification/failed-tool-row.spec.ts`（138 行，三趟：行写工具名 / 展开 Output 写原因 / 重启后仍在），随 `bd22f03e1` 进仓 |

## 我做了什么、为什么回退

我先按计划字面写了一版：给 `ToolActivity` 加 `failureReason{code,detail}`、在关闭活动处记录、在**紧凑行**上
加一行按码本地化的灰字（`tool-chip-failure`），九语种齐、5 个新单测全绿（stores+i18n 627 passed、web tsc 0）。

随后才发现上面那两处既有实现。两套机制说同一件事，等于给读者两个可能互相打架的信号，
而且我那一层复述的是"回合失败"而不是运行时真正知道的信息。

**已回退**（`7a0c6b051`）。保留的读数：`src/main/acp/runtime-events.test.ts` **19 passed**。

## 还没做

`e2e/certification/failed-tool-row.spec.ts` 我**没有自己复跑**（需要打包态 Electron 起真窗口）。
`bd22f03e1` 的提交信息声称量了两趟，但按规矩那是别人报的数，不是我核过的数——
P3 在我这里的状态是「实现已存在 + 单测绿 + 认证 spec 在册」，真窗口那一趟待复跑。

## 教训

动手前先 `grep src/main` 与 `e2e/certification` 找既有实现。这个仓库的能力经常是"主进程侧已实现 +
认证 spec 已写"，而台账/计划里仍然写着未做——判断状态不能只看台账。
