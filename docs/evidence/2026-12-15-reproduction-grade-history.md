# 2026-12-15 · 复现分级的历史保留：再检查一次不抹掉上一次（N16 第二读数）

## 一 缺口（改前）

上一单元把分级落了盘（`reproduction-grade.json` / `docs/evidence/2026-12-15-reproduction-grade-persisted.md`），
但每次检查**覆盖**上一份：同一版本检查两次，第二次之后第一次的级别/缺口/时刻就没了（档内边界 3 写的就是它）。

## 二 交付

| 文件 | 改动 |
| --- | --- |
| `src/shared/reproduction-grade.ts` | 存储形状升到 `schemaVersion: 2`：顶层仍是最近一次（与 v1 读者兼容），新增 `history: StoredReproductionGradeCheck[]`（最新在前，上限 `STORED_REPRODUCTION_GRADE_HISTORY_LIMIT = 20`）；`storedReproductionGradeFromReport(report, previous?)` 把上一份的「最近一次」推到 `history` 队首；`parseStoredReproductionGrade` 同时接受 v1（读回 `history: []`，不假装有历史）与 v2（逐条校验 `history`，任一坏条目 ⇒ 整份 `undefined`） |
| `src/main/artifacts/reproduction-grade-store.ts` | `storeReproductionGrade` 新增 `previousSerialized?`：先解析上一份，读得出就接上历史，读不出（或没给）就按空历史写 —— 坏文件不拖垮新结论 |
| `src/main/ipc.ts` | `checkArtifactReproduction` 落盘前先 `readReproductionGradeCache` 拿上一份；读失败只打具名 warn（`previous reproduction grade history was not readable`），不阻断本次检查 |
| `ArtifactReplaySection.tsx` | 存下来的那一块（本次未检查时显示）新增历史列表 `artifact-grade-saved-history` / `artifact-grade-saved-history-entry`：每次更早检查一条，**级别、缺口、检查时刻一起出现**（不单列级别）；本次检查跑完则整块让位，历史随「存下的记录」一起展示 |
| 9 份 i18n | 新增 `ws.grade.history.title`（`{count} earlier checks stored` / `已存下 {count} 次更早的检查`，zh ≠ en） |
| `docs/capability-ledger.{md,json}`、`docs/known-limitations.{md,json}` | N16 口径补上「历史保留」；`verdict` 保持 `unchanged`（未动复核块与 CHANGELOG） |

## 三 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| `reproduction-grade.test.ts` + `reproduction-grade-store.test.ts` + `ArtifactReplaySection.render.test.tsx` + `translation-quality.test.ts` | 4 files / **83 passed**（新增：历史追加、20 条上限、v1 迁移读回、坏历史拒读、store 接上一份/坏上一份、渲染历史列表） |
| `src/main/artifacts` 整目录 | **26 files / 348 passed** |
| `src/renderer/src/i18n` + 该 render 测试 | 7 files / **78 passed** |
| `typecheck:node` / `typecheck:web`（`NODE_OPTIONS=--max-old-space-size=8192`） | **0 / 0** |
| `eslint --no-cache` 改动文件 / `prettier --check` | 0 error / 0 warning；格式过 |
| `build:e2e` | 28.66 s 绿 |
| e2e `artifact-reproduction-grade.spec.ts`（真窗口，两次重启） | **1 passed（20.5 s）**：第一次重启后存下徽标 = `R0 — the record can be read`，历史 1 条；再点一次「给这个版本定级」→ 重启 → 历史 **2 条**，首条含刚才界面读到的那次级别，控制台原文 `2 earlier checks stored / R0 … / Checked 2026-12-15T00:39:50.471Z / R0 … / Checked 2026-12-15T00:39:50.038Z` |

## 四 边界（具名）

1. **上限 20 条**：超过后从队尾丢弃；没有分页、没有「查看全部」。丢弃时不提示。
2. **仍不落 Prisma 列**：历史与最新一次同在版本目录旁的 `reproduction-grade.json`；无审计行、无「谁写的」。
3. **上一份文件读不出时历史归零**：本次结论照写，坏文件不拖垮新结论，但旧历史无法恢复（文件本身已被坏写覆盖）。
4. **历史条目只在下一次「存下的记录」里显示**：本次检查跑完、结果在上方时，历史块让位（与 saved 块同一条规则），重开面板才重新出现。
5. **v1 文件读回 `history: []`**：升级前只存过的版本没有更早检查可列。
6. **e2e 只在 macOS 真窗口跑过**；Windows 车道的 P0 读数看 CI（本轮未推送，本地 19 笔待推）。
7. 时间仍原样显示 ISO 串，无本地化格式。
