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

## 5. 验收跑（2026-12-31 22:18–22:33 CST / 14:18–14:33Z）

环境：打包产物（`dist/mac-arm64`，含本轮全部改动，21:53 打的包），存储根 `/tmp/ps-s1-storage`
（复制真实 `settings.json`，1 个 provider `deepseek-v4-flash`，`runtime/purebio/3.2.7` 软链），
`--user-data-dir=/tmp/ps-s2b-profile --inspect=9333 --remote-debugging-port=9341`；
主进程堆由 `/tmp/ps-gate/heap-sampler.mjs` 每 3 s 一条写 `/tmp/ps-gate/s2-accept-heap.jsonl`。

### 5.1 30 轮含工具调用的真会话（达成）

- 项目「S2 验收」，会话 `36ebd8c6-c903-4d70-afe9-4c47f9254497`；每轮要求模型用 read 工具读工作区里
  `s2-accept-data.csv` 的第 N 行并只回复该行；驱动器 `/tmp/ps-gate/drive-turns.mjs`
  （CDP `Input.insertText` + Enter，轮询会话 JSON 到轮次完成），日志 `/tmp/ps-gate/s2-turns.log`。
- 结果：`conversationGraph.messages` **61 条**；tool 活动 **31 个**（30 个 `read` **completed** + 1 个 `list`）；
  会话文件 0.18 MB。第 1 轮 `read` 被拒（路径在工作区外，随后把 csv 放进 `…/workspaces/f7f32671-…/`），
  第 2 轮起全部成功；第 15–18、30 轮出现复核员报错被主会话**反驳**（"反驳：该发现错在转述我的回复"），
  修正轮正常闭环。

### 5.2 主进程堆（达成）

- 287 个采样覆盖 30 轮 + 切面板 + 计时循环（15 min）：`heapUsedMb` **p50 72.3 / p95 117.6 / max 152.2 MB**
  （min 61.4），**≥500 MB 的样本 0 个**；rss max 220 MB。
- `main heap guard collected` 本次跑 **0 次**（峰值 152 MB 未到 512 阈值）。
- stall 日志里瞬时最高 `heapUsedMb` 656 MB（14:21:35，单条快照，3 s 采样没抓到，随后 375 → 363 → 125 回落），
  未持续到一个 5 s tick，故守卫未收集。

### 5.3 `reviewer:get-for-session`（热态达成，冷调未达成）

渲染层真实 IPC 计时（`performance.now()` 包 `window.api.reviewer.getForSession`）：

| 口径 | n | p50 | p95 | max | >50 ms |
| --- | --- | --- | --- | --- | --- |
| 刚跑完 30 轮、首次冷调（24 个 scope 首算） | 20 | 29.1 | 120.1 | 301.9 | 4 |
| 缓存热后同会话 | 30 | 20.5 | 42.3 | 102.9 | 1 |
| 10 次切会话后两会话交替 | 20 | 13.7 | 31.0 | 39.8 | 0 |

- 冷调第一次的 `review load segments`（14:27:03Z）：
  `{reviewsQueryMs: 402, sessionLoadMs: 72, flagMs: 15, totalMs: 489, scopeComputations: 24, scopeReuses: 2, scopeCacheHits: 0}`
  ⇒ **冷的一次瓶颈是取 review 的 SQLite 查询 402 ms**，不是 scope；热后 `flagMs` 2–15 ms。
- `ipc handler was slow` 里 `reviewer:get-for-session` 10 条（53–491 ms）。

### 5.4 10 次切换项目/审查面板（达成）

`/tmp/ps-gate/switch-panels.sh` 交替进入「S1 复测」（2 条 review）与「S2 验收」的会话，
10 次全部到达会话视图（`composer: true, hasReview: true`）；14:31Z 之后主日志 **0 条**
`error/failed/refused/denied` 记录。

### 5.5 `event loop stalled`（>500 ms）—— 数字 −90.6%/min，但归因不足，判未达成

- 验收窗口 14:18–14:33Z（15.2 min）：**21 次**（lateMs p50 857 / max 2310；watchdog 阈值就是 500 ms）。
  归因 `cpu-bound-in-process` 12 / `no-cpu-in-process` 6 / `inconclusive` 3；**`cpuShare < 0.2` 有 14/21**；
  `freeMemMb` 104–197 MB；窗口内 `loadAvg1m` 4.8–21.2。
- 同一日志里最近的前置活跃窗口（S1 真窗口复测后段 12:35–12:41Z，6 min，当时在跑 typecheck/vitest，
  `loadAvg1m` 12.5–40.8）：**89 次**（14.8/min，`no-cpu-in-process` 82）。
- 按每分钟对比 **1.4/min vs 14.8/min = −90.6%**（达到 ≥80% 的数字），但对照窗口机器负载高得多，
  且本次 21 次里 14 次 `cpuShare<0.2`（进程没被调度，属整机争抢：此刻 Finder 94% CPU、Hermes 渲染层 39%、
  一个 python 52%），**下降不能归因于本次改动**；窗口内 21 次与 stall 记录里的 heap 61–73 MB 也说明
  这些卡顿与 V8 堆无关。故这一项**不接受为达成**。

## 6. 没做 / 未验证

1. **冷调 `reviewer:get-for-session` 120 ms**：瓶颈已定位到 `reviewsQueryMs 402 ms`（SQLite 取 24 条 review + finding，
   热调时降下来），尚未看是查询本身、Prisma 开销还是这台机器 fs/CPU 争抢；`getReviews` 没加缓存。
2. stall 的 ≥80% 缺干净对照：需要在机器空闲时重测，或按天比对安装后真实使用的小时均值。
3. 512 MB 阈值下重负载（大产物哈希、长会话解析）有没有新 OOM 风险 / GC 停顿反而变多，未压测。
4. `fileIndexMs` / `aftermathMs`（p50 41 / 60 ms，max 1.6 s，`fileIndexPath` 为 `reprojected` 的漂移重投影）没动。
5. 12-31 线上 summary 索引为什么 21/27 走 `document`，回放复现不出，根因未知；`write-memo` 绕开了它，
   但冷启动后的第一次保存仍走旧路径。
