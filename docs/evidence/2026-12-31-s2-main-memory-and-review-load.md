# S2：主进程内存与事件循环卡顿专项（2026-12-31）

范围：`docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md` §S2（P0）。
本文件只记已量到的读数与已落地的改动；验收跑（30 轮真会话 + 10 次切面板）在 §5 单列，未做。

## 1. 日志读数（`~/Library/Logs/PureScience/main.log`，2026-12-30 → 12-31）

| 指标 | 读数 |
| --- | --- |
| `event loop stalled` | **908** 次；`lateMs` p50 **869** / p90 2,352 / max 418,345；> 1,000 ms 的 336 次 |
| 归因 `attribution` | **no-cpu-in-process 782**、cpu-bound-in-process 73、inconclusive 53 |
| 归因 `cause.kind` | **unexplained 831**、cpu-in-process 68、garbage-collection 3、process-frozen 3、fs-queue-saturated 3 |
| `heapUsedMb`（只在 stall 采样里出现） | p50 **548** / p90 843 / p99 1,794 / **max 2,097**（12-30 12:10Z）；12-31 09–10 时段 1,608–1,795；freeMem 最低 **51 MB** |
| `ipc handler was slow` 前几名 | `sessions:save-session` 292 次 p50 87 / p95 373 / **max 37,817 ms**；`notifications:get-snapshot` 94 次 p50 302；**`reviewer:get-for-session` 25 次 p50 416 / p95 1,082 / max 1,506**；`settings:get-local-parsing-models` 21 次 p50 1,205 |
| `review load segments` | 15 条：`flagMs` 95–1,197 ms，`scopeComputations` 1–3，`reuse` 全 0 |
| `session save was slow` | 27 条：`totalMs` p50 340 / max 37,813；**`authorityMs` p50 51 / max 11,238，`authoritySource` document 21 / index 6**（index 命中时 1–31 ms）；`writeSerializeMs` p50 3 / max 89；`fileIndexMs` p50 41 / max 1,648 |

一条能说明归因的原文（12-30T08:40:46Z）：
`"cpuMs":100,"cpuShare":0.053,"attribution":"cpu-bound-in-process","cause":{"kind":"cpu-in-process",
"basis":"… fs canary 8854 ms with nothing of ours queued"}` —— fs canary 8.8 秒而主进程自己的 fs 队列为空，
即机器在换页；这与 `freeMemMb` 51–147 MB、`loadAvg1m` 6–28 的读数一致。**908 次卡顿里 782 次主进程根本
没在跑，是整机内存压力把主进程冻住了，不是主进程 CPU 卡死。**

## 2. 根因（都做了实测，不靠猜）

1. **堆上限给得太大，不是泄漏**。`src/main/index.ts` 用 `--max-old-space-size=8192`，在 8.5 GB 机器上
   V8 实际 `heap_size_limit` = **4,396 MB**（用打包产物 `--inspect` 读到 `v8.getHeapStatistics()`）。
   而单次保存的分配峰值很小且全部可回收：拿磁盘上 1.9 MB 的真实会话连续 `saveSession` 30 次，
   `heapUsed` 9.9 MB → 峰值 **49.3 MB** → GC 后 **10.2 MB**（`--expose-gc` 探针，2026-12-31 实测）。
   所以 `heapUsedMb` 546–2,097 是「上限 4.4 GB ⇒ V8 不急着回收」的浮高，浮高越大 swap 越狠、卡顿越多。
2. **审查 scope 计算把同一份产物读了两遍**。`artifact-digest.ts` 先经
   `resolveVersionContent`（它自己 `readFile` + `sha256` 校验并存回 checksum），再由
   `computeArtifactDigest` 用 `createReadStream` 流式哈希同一个文件 —— 大产物上双倍全文件读取。
   而结构部分（`resolveTurnScope`）在磁盘上最大的 5.6 MB 会话（371 blocks / 11 个 artifact）只要
   **11.7 ms**、其余 2.4–5.0 ms（探针 `s2-scope-probe.mjs`）：`flagMs` 几百毫秒基本都是产物哈希/版本查询。
3. **`reviewer:get-for-session` 没有跨调用记忆**。同一次调用内按 `(turn,branch)` 复用了，但渲染层每次
   切面板/刷新又从零重算（15 条 `review load segments` 的 `reuse` 全是 0）。
4. **内置对话缓存只按条数限**（32 会话 × 200 条）。一条工具回合的输出可达 MB 级，200 条就是几百 MB 活字符串。
5. **保存的 authority 几乎总在解析整份文档**。12-31 的 27 条慢保存里 21 条 `authoritySource=document`
   （p50 51 ms / max 11.2 s），只有 6 条走了 9.7 KB 的 summary 索引。
   （把真实会话副本放回复现脚本里跑 `saveSession → loadSaveAuthority` 却 5/5 都是 `index`，说明线上
   miss 的原因在这个回放里复现不出来；所以改法是让「本进程刚写的文件」不依赖 summary 是否对得上。）

## 3. 改动（本轮）

| 文件 | 改动 |
| --- | --- |
| `src/main/diagnostics/heap-pressure-guard.ts`（新） | 主进程堆守卫：每 5 s 看 `process.memoryUsage().heapUsed`，超过 **512 MB** 就用运行时取得的 `gc()`（`v8.setFlagsFromString('--expose-gc')` + `runInNewContext('gc')`）主动全量收集，并记 info `main heap guard collected {thresholdMb,beforeMb,afterMb,collections}`；无 collector 时 warn 一次且不排定时器；定时器 `unref()`。 |
| `src/main/index.ts` | 接入 `startHeapPressureGuard`（退出时 `stop()`）；**实测 `app.commandLine.appendSwitch('js-flags','--max-old-space-size=N')` 对这个主进程无效**（打包产物 `--inspect` 读 `heap_size_limit` 始终 4,396 MB；命令行 `--js-flags=--max-old-space-size=512` 才降到 638 MB），所以该开关保留 8192 只当子进程配置，注释写明。 |
| `src/main/reviewer/host-sdk.ts` | `ArtifactVersionContentResolver` 返回可选 `contentDigest`（只有自己校验过字节的 resolver 才能给）。 |
| `src/main/artifacts/provenance-repository.ts` | `resolveVersionContent` 校验 `sha256(bytes) === checksum` 后返回 `contentDigest: 'sha256:'+checksum`。 |
| `src/main/reviewer/artifact-digest.ts` | 新增 `resolveTurnScopeWithArtifactEvidence`（返回 `{scope, evidenceFiles}`，每个产物 `path/size/mtimeMs`）；有 `contentDigest` 就不再二次流式哈希；`resolveTurnScopeWithArtifactDigests` 签名不变。 |
| `src/main/reviewer/scope-cache.ts`（新） | 跨调用 LRU（默认 64）：命中要求 `getSessionRevision()` 未变且每个 `evidenceFiles` 的 size+mtime 未变；任一项不成立即未命中并删除。 |
| `src/main/reviewer/stale-reviews.ts` | `flagStaleReviews` 增加可选 `cache` 参数；`revision` 在重算开始前取；仅在成功且 `evidenceFiles` 完整时写回；`stats.scopeCacheHits` 记跨调用命中（可选字段，旧调用方读数不变）。 |
| `src/main/reviewer/ipc.ts` | owner 内建一个 `scopeCache` 传给 `flagStaleReviews`；`scopeStats` 增 `scopeCacheHits`。 |
| `src/main/acp/builtin-conversations.ts` | 在 32 会话 × 200 条之外新增字符预算 `DEFAULT_BUILTIN_CONVERSATION_CHARS = 2_000_000`，条数与字符都从头部裁、落 `user`/`assistant` 边界，最新一条单独超预算也保留。 |
| `src/main/session-persistence/repository.ts` | 新增 `writeAuthorityMemo`（LRU 64）：写盘后记下本进程写出的 authority 与写后 `size/mtime`；`loadSaveAuthority` 先比一个 `stat` 命中则返回 `source:'write-memo'`，否则删除并回退 `index`/`document`；`deleteSession` 与项目删除时清对应条目；`SaveAuthorityLookup.source` 增 `'write-memo'`。 |
| `src/main/session-persistence/coordinator.ts` | `authoritySource` 类型随增 `'write-memo'`。 |

## 4. 本轮跑过的测试

- `npx vitest run src/main/reviewer src/main/acp/builtin-conversations.test.ts` → **31 files / 367 tests passed**。
  - 新增：`scope-cache.test.ts` 5 条；`flag-stale-reviews.test.ts` 3 条（跨调用复用 resolver 只调 1 次、
    改产物后重算并 `stale:true`、revision 后重算、失败不入缓存）；`artifact-digest.test.ts` 1 条
    （resolver 给 `contentDigest` 且文件不存在仍能算）；
    `builtin-conversations.test.ts` 3 条（字符预算裁剪、最新一条超预算保留、短对话不动）。
- `npx vitest run src/main/session-persistence` → **14 files / 282 tests passed**。
  - 新增：write-memo 命中且零读取、改文件后回退 `document`、删除后 `missing`；
    三个既有用例改成用「冷实例」（模拟重启）走 `index`/`document`，原意不变。
- `npx vitest run src/main/reviewer/ipc.test.ts` → 35 passed（断言改：`flagStaleReviews` 现在多收第 6 个
  参数＝owner 的 scope cache）。
- `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`typecheck:web` → RC=0
  （修了 `resolveVersionContent` 返回类型未含 `contentDigest` 的 TS2353）。

## 5. 没做 / 未验证

1. **验收跑没做**：30 轮含工具调用的真会话 + 10 次切项目/审查面板，读 `heapUsedMb < 500 MB`、
   `reviewer:get-for-session` p95 < 50 ms、`event loop stalled (>500ms)` 降 ≥ 80% —— 三个数字都还没在新构建上量。
2. **主进程堆上限改不动，已改为守卫收集**：`app.commandLine.appendSwitch('js-flags', …)` 在打包产物上
   实测对主进程无效（`heap_size_limit` 仍 4,396 MB），只有命令行 `--js-flags` 有效（512 → 638 MB）。
   现方案是 `heap-pressure-guard`（阈值 512 MB 主动 GC）。**实机已确认**（重新打包后启动，`--inspect` eval
   造 3M+2M 个对象把 `heapUsed` 顶到 527 MB，下一次 tick 即落日志）：
   `{"msg":"main heap guard collected","data":{"thresholdMb":512,"beforeMb":527,"afterMb":468,"collections":1}}`
   （13:54:48Z；afterMb 仍 468 是因为那批对象还被我持有，GC 回收的是 59 MB 垃圾）。同期 `--inspect` 读到
   `heap_size_limit` 4,396 MB、`usedMb` 61 MB（空闲）。
3. 512 MB 阈值下重负载（大产物哈希、长会话解析）有没有新 OOM 风险 / GC 停顿反而变多，未压测。
4. `fileIndexMs` / `aftermathMs`（p50 41 / 60 ms，max 1.6 s，`fileIndexPath` 为 `reprojected` 的漂移重投影）
   没动。
5. 12-31 线上 summary 索引为什么 21/27 走 `document`，回放复现不出，根因未知；`write-memo` 绕开了它，
   但冷启动后的第一次保存仍走旧路径。
