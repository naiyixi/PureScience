# 会话目录扫描并发化：`sessions:list-catalog` 从串行 293 次等待改为有界池（2026-12-21）

## 起因（当晚真日志读数）

切项目时渲染层读目录（`sessions:list-catalog` → `loadCatalogWithDiagnostics`），真实日志三档：

| 时间 | totalMs | directoryMs | indexMs | documentMs | projects | sessions | indexHits | parsedDocuments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 09:25:37Z | 1473 | 65 | 1403 | 0 | 61 | 293 | 293 | 0 |
| 10:03:19Z | 370 | 53 | 316 | 0 | 61 | 294 | 294 | 0 |
| 10:14:44Z | 526 | 24 | 501 | 0 | 61 | 295 | 295 | 0 |
| 10:14:46Z | 339 | 26 | 309 | 0 | 61 | 295 | 295 | 0 |

索引命中率 100%、`parsedDocuments: 0`，时间全在 `indexMs`：`readProjectCatalog` 对每个会话文件逐个 `await` 一次 `statFile` + 一次读 `.summary.json`，293 个文件 = 586 次系统调用逐个排队；四个智能体同时写会话时磁盘队列忙，每次等待都吃满队列延迟。项目之间也是逐个 `await`。

## 改法（`src/main/session-persistence/repository.ts`）

- 新增 `mapWithConcurrency`（与 `image-input-compatibility-owner.ts` 同形：workers 取下一个下标，输出顺序=input 顺序）。
- `loadCatalogWithDiagnostics`：项目级 `CATALOG_PROJECT_CONCURRENCY = 4` 池；每个项目自己收 `warnings`，汇总时按目录顺序拼接（与串行结果同序）。
- `readProjectCatalog`：索引查询（每次两系统调用）用 `CATALOG_FILE_CONCURRENCY = 4` 池一次跑完；只有索引答不了的条目再进第二个 4 宽池读文档；最后按文件列表原顺序回填 `sessions`（目录顺序不变）。`stageMs.indexMs`/`documentMs` 改为该阶段墙钟耗时；慢日志新增 `projectConcurrency`/`fileConcurrency` 并在注释说明并发下分段和可能大于 totalMs（原字段语义保留）。
- 有界而非放开：只为重叠等待，不往本已拥堵的队列里灌更多并发。
- 未改 `listCatalog` 无缓存的语义（注释保留：呈现给用户的目录不能是旧秒级缓存）。

## 验证

- 新增 `catalog-index.test.ts` › `overlaps per-entry index waits with a bounded pool and keeps directory order`：8 个会话、注入 `statFile` 每次 15 ms 队列延迟并统计在途数 → 冷启动 `index.hits=8, parsedDocuments=0`、`isComplete=true`、会话 id 与目录顺序一致、`maxInFlight > 1` 且 `≤ 4`。通过。
- `src/main/session-persistence` 整目录：**14 files / 279 tests passed**（含 `catalog-index.test.ts` 10、`repository.test.ts`、`summary-first.test.ts`、`ipc.test.ts` 等）。
- `eslint` 改动文件 0；`typecheck:node` rc=0（0 error）。

## 未做/边界

- 这只缩短目录扫描自己在磁盘队列上的等待；当晚 `reviewer:get-for-session` 单次最高 16 s（`reviewsQueryMs` 9.3 s 等 SQLite 锁 + `sessionLoadMs` 6.8 s 等保存队列，`heldMs` 13.7 s）与 55 次主进程 stall 的主因仍是四智能体并发写导致机器（8 GB）打满，未在本轮动。
