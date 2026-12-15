# 2026-12-15 · 复现分级落盘：检查结论存到版本旁，重开面板读得回来（N16）

## 一 缺口（改前）

- `ArtifactReplaySection` 的 `report` 只在组件 state 里：关闭面板（或重开窗口）后再进去，徽标/缺口/检查时刻一起消失。
- `reproducibility-service.ts` 每次按需重算，**不落库也不落盘**——台账 N16 的 gap 原文：「分级不落库（`reproducibility-service.ts` 每次按需算，Prisma 无对应列）」。
- 这条没有列（`prisma/schema.prisma`）可加：那张表归会话在制；本单元沿用 `code-reconstruction.json` 的**衍生文件**形状，不动 Prisma。

## 二 交付

| 文件 | 改动 |
| --- | --- |
| `src/shared/reproduction-grade.ts` | 新增 `StoredReproductionGrade {schemaVersion:1, checkedAt, verdict, grade, gaps}`、`storedReproductionGradeFromReport(report)`、`serializeStoredReproductionGrade`、`parseStoredReproductionGrade`；读回逐字段校验（坏 JSON / 未知 schema / 未知级别 / 未知或非字符串缺口 / 时间解析不了 ⇒ `undefined`），拒绝列表集中在一处（`REPRODUCTION_GRADE_GAPS` 等） |
| `src/main/artifacts/provenance-repository.ts` | 新增 `readReproductionGradeCache` / `writeReproductionGradeCache`（与 `code-reconstruction.json` 同一个 `resolveVersionDerivedPath`，`.tmp` + `fsync` + `rename` + 目录 fsync，归属规则相同）；`getVersionProvenance` 新增可选段 `reproduction`：文件不存在 ⇒ 字段**缺席**（不是通过）、可解析 ⇒ `{state:'available', …}`、存在但读不出 ⇒ `{state:'unavailable', reason:'unreadable'}`；`sections.reproduction` 默认开，四处单节读取（core/execution/messages/review）与 `reproducibility-service` / `code-reconstruction` / `ipc` 的三个单节读取显式关掉 |
| `src/main/artifacts/reproduction-grade-store.ts`（新） | `storeReproductionGrade({report, write, onError})`：写失败返回 `false` 并交 `onError`，**不抛回检查的调用方**（检查已经完成，写缓存失败不改写结论） |
| `src/main/ipc.ts` | `checkArtifactReproduction` 改成 `async`：`await service.check(request)` 之后 `await storeReproductionGrade(...)`，写 `artifactProvenanceRepository.writeReproductionGradeCache(...)`；写失败只打具名 warn（`createLogger('artifacts').warn('reproduction grade was not stored', {versionId, …errorLogFields})`），返回值仍是那份检查报告 |
| `src/shared/artifact-provenance.ts` | `ArtifactVersionProvenance` 新增可选段 `reproduction?: {state:'available'} & StoredReproductionGrade \| {state:'unavailable'; reason:'unreadable'}` |
| `src/renderer/src/pages/workspace/ArtifactReplaySection.tsx` | 新 prop `savedGrade`：本次还没检查时显示存下来的级别/缺口/检查时刻（`artifact-grade-saved-badge` / `artifact-grade-saved-gaps` / `artifact-grade-saved-at`），**不冒充本次检查**；本次检查一跑，存下来的那块让位给 `artifact-grade-badge`；`unreadable` 不显示徽标 |
| `src/renderer/src/pages/workspace/ArtifactProvenancePanel.tsx` | 真窗口面板把 `provenance.reproduction` 交给 `ArtifactReplaySection`（`savedGrade`） |
| 九份 i18n（`en/zh/zh-Hant/de/es/fr/ja/ko/ru`） | 新增 `ws.grade.savedAt`（zh 与 en 不同值，全部带 `{when}` 占位符） |
| `docs/capability-ledger.{md,json}`、`docs/known-limitations.{md,json}` | N16 gap/note 改口径：**落盘在版本旁衍生文件 `reproduction-grade.json`，未进 Prisma 列**（没有写成已入库）；verdict 仍 `unchanged`（复核表与 CHANGELOG 的 v3.2.0 块不动，翻转等发布窗） |

## 三 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| `src/shared/reproduction-grade.test.ts` + `src/main/artifacts/reproduction-grade-store.test.ts` | 2 files / **20 passed** |
| `src/main/artifacts`（整目录） | **26 files / 346 passed** |
| `src/main/artifacts/provenance-repository.test.ts` | **45 passed**（新增 1 例：缺席 → 写入读回 → `unreadable` → 越权会话拒写） |
| `ArtifactReplaySection.render.test.tsx` + `translation-quality.test.ts` | 2 files / **57 passed** |
| `typecheck:node` / `typecheck:web`（`NODE_OPTIONS=--max-old-space-size=8192`） | **0 / 0** |
| `eslint --no-cache`（改动的 6 个生产文件 + 4 个测试文件） | 0 error / 0 warning（先修掉 2 条 prettier warning） |
| `scripts/ci/capability-ledger.test.ts` + `known-limitations.test.ts` | **28 passed** |
| e2e `artifact-reproduction-grade.spec.ts`（真窗口） | **1 passed（18.1 s）**：预览→File actions→Provenance→Replay 点「跑检查」拿到 `artifact-grade-badge`（R0）；**重启应用**→重开该会话→同一个面板→`artifact-grade-saved-badge` 显示 `R0 — the record can be read`，`artifact-grade-saved-gaps` / `-saved-at` 可见、`artifact-grade-badge` 计数 0 |
| 改动后门禁 | 该 spec `eslint --no-cache` 0、`prettier --check` 过；`build:e2e` 28.05 s 绿；`typecheck:node` / `typecheck:web` 0 / 0 |

## 四 边界（具名）

1. **没有新增 Prisma 列**：落的是版本目录旁的衍生文件（`content` 的兄弟文件），数据库不知道它存在；删除版本目录时随之消失，且没有「谁在何时写的」审计行。
2. **写入发生在检查的调用方进程中**：`checkArtifactReproduction` 是窗口按钮与 agent/notebook RPC 共用的那一段，因此两条路都会写；若某条路直接调用 `createArtifactReproducibilityService` 而不经这段装配（单测/其它工具），那份检查不会落盘。
3. **本次检查覆盖上次存下的**：重开面板看到的是最近一次定级；没有历史保留。（**2026-12-15 补记**：已补 history 保留，见 `docs/evidence/2026-12-15-reproduction-grade-history.md`）
4. **`unreadable` 在界面上静默**：读不出的文件不显示徽标（不冒充「没定过级」也不冒充「通过」），面板上暂时没有一句解释文案。
5. **`checkedAt` 原样显示 ISO 串**（`ws.grade.savedAt` 只负责前缀），没有本地化时间格式。
6. **真窗口读数已取**（重启应用而非仅 reload）：e2e 用例原先把界面段包在 `if (await gradeButton.isVisible())` 里、又从未打开预览面板，界面断言实际会整段跳过；本轮改为**显式打开** 预览 → File actions → Provenance → Replay 标签，删掉条件，并在 `app.restart()` 后重开会话读 `artifact-grade-saved-badge`。**重启前**的旧行为（只靠组件 state）下该 badge 不会出现。
