# S5 · 网络断流重试 + 定时任务失败直出 + 僵尸会话对账（2027-01-01）

对应计划：`docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md` §S5。三个工作单逐一读数如下。

## S5-A 断流重试

**实测来源（2026-12-31，`~/Library/Logs/PureScience/main.log` + `.1` + `.2`）**：一周窗口内 119 条隧道中断——`egress tunnel client aborted` ECONNRESET ×55 / EPIPE ×39、`egress tunnel target failed` ETIMEDOUT ×15 / ECONNRESET ×7 / EPIPE ×2、`main console output pipe closed` EPIPE ×1。

**根因**：egress-proxy 是透传 CONNECT 隧道，establish 之后无法代客重试；重试缺口在客户端两处。

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| `src/main/connectors/engine.ts` `doFetch` body 读取 catch | 一律 `throw annotateEgressFailure`，一次断流即整次调用失败 | GET 走既有重试预算（`retries` 默认 2，退避 `nextDelay`）；POST 不重发（服务器已收下 body，是否幂等不由引擎决定）；deadline 超时仍不重试 |
| `src/main/acp/builtin-web-fetch.ts` | 一次 `fetch` 失败即抛；20 s deadline 覆盖整个调用 | 拆出 `attemptOnce`（每次尝试各自 20 s deadline），外层最多 3 次、指数退避（新可注入选项 `retryBackoffMs`）、仅连接级瞬断正则命中才重试；`AgentRuntimeError`（策略拒绝 / HTTP 状态 / 超时）一律不重试 |

**具名断言（撤掉修复即红，已实测）**
- `src/main/connectors/engine-deadline.test.ts` 新增 3 例：`retries a GET body that drops mid-stream and returns the bytes of the next attempt`、`does not re-send a POST whose body read failed mid-stream`、`gives up after the retry budget with the original body cause still in front`。把重试条件临时写成 `false &&` 后跑该文件 → `Tests 2 failed | 6 passed`，还原 → `8 passed`。两文件合跑 `30 passed`。
- `src/main/acp/builtin-web-fetch.test.ts` 新增 3 例：连接重置恢复、3 次后放弃且保留原始原因、HTTP 404 不重试（`fetchImpl` 只被调用 1 次）。整文件 `14 passed`。

`resilient-download.ts` 原有 5 次重试 + Range 续传，未改。

## S5-B 定时任务失败原因直出 + 立即重试 + 查看日志

**新文件**：`src/shared/routine-failure.ts` —— `classifyRoutineFailure`（session / balance / timeout / directory / rateLimit / auth / network / unknown，正则表按「同一句可能撞多类」的顺序排）、`routineFailureDetail`（原文只折叠空白、截 160 字符加省略号）、`routineFailureKey`。单测 `src/shared/routine-failure.test.ts` 4 例。

**整链路**（`routine:run-now`，LOCAL）：
`RoutineScheduler.runNow(sessionId, routineId)`（绕过 nextDue/启用判断，照常 `fire()` → `dispatchTick` → `recordTick`）→ `routine-ipc.ts`（`ROUTINE_IPC.RUN_NOW` + `RoutineCommandOwner.runNow`，`createRoutineCommandOwner(repository, runNow)`）→ `ipc.ts` 捕获 `routineScheduler` 并在两处创建 owner 时传入 → `host-application-commands.ts`（命令定义 / 依赖类型 / handler）→ `renderer-contract-catalog.ts` + 重新生成 `web-api-map.generated.ts` → `preload/index.ts` + `renderer-api.d.ts`。计数门禁同步：`application-command-composition.ts` 393→394 / 391→392 / 151→152；`host-application-commands.test.ts` 87→88、60→61；`preload/index.test.ts` 263→264、225→226。

**UI**（`RoutinePanel.tsx`）：卡片在最近一次 tick 失败时显示 `data-testid="routine-failure"` 块——`上次运行失败 · <归类标签>`、原始错误摘要（hover 显示全文）、「立即重试」「查看日志」两个按钮；查看日志走 `window.api.logs.openFile()`（复用现有日志文件，未另造查看器）。九语新增 12 键（`settings.routineRunNow/ViewLog/Retrying/LastFailed/FailSession/FailBalance/FailTimeout/FailDirectory/FailRateLimit/FailAuth/FailNetwork/FailUnknown`），九语各 1 命中、`node scripts/i18n-coverage.mjs` en/zh 100%、其余 99.8%。

**单测**：`routine-scheduler.test.ts` 加 `runNow` 两例（未来 nextDue 且停用的计划仍被触发并记录 `402 Insufficient Balance`；计划不存在返回 null 且不 dispatch）；`RoutinePanel.render.test.tsx` 加两例（失败块文案+按钮调用 `runNow`/`logs.openFile`；成功 tick 不显示失败块）。

**真窗口取证** `e2e/certification/s5-routine-failure-card.spec.ts`（1 passed, 16.5 s）：
- 种子：`<e2e storage>/PureScience-DEV/artifacts/<missing-session>/.routines/routines.json`（数据根是 `<e2e storage>/PureScience-DEV`，不是配置根；第一次种错根，面板正确地显示空态）。
- 中文 UI 打开「定时任务」面板，改前读到：`上次运行失败 · 所属会话已不存在 Owning session no longer exists. 立即重试 查看日志`。
- 点「立即重试」后 `meta changed: true`，计数 3 → 4（主进程真的重新 dispatch 并记录了一次新失败 tick）。
- 截图：`docs/evidence/2027-01-01-s5-routine-failure.png`。

## S5-C 僵尸 running 会话

**实测（2026-12-31，`~/.purescience/sessions/*/*.json` 343 份文档）**：307 idle、17 error、**19 份文档体内仍是 `status: "running"`**（分布于 9 个 projectId，`messages` 0~1 条，mtime 停在 10-19 ~ 12-25，均早于 12-31 14:21 的启动）。

**结论：读路径已在启动/恢复时把它们落成 `error`，不是挂死的活会话。** 用真实文档跑 `normalizeSessionFile`（19/19）全部得到 `status: 'error'`，同目录 343 份 `.summary.json`（列表索引）也全是 `error`（19 组 `(doc running, catalog error)`，其余 324 组一致）。也就是说 UI/列表读的是索引与归一化后的 error，那 19 份旧文档只是**未被回写**的残留字节；而 `coordinator.ts` 的 `reconcile-stale-session-status` 只对「扫描后仍是 `running/waiting-*`」的对象写盘，所以它们不会再触发回写。

**既有守卫**：`src/shared/session-persistence.ts` 的 `normalizeSessionAfterRestore`（`isSessionInterrupted` → 转 error + `resume-required` 记录），`src/shared/session-persistence.test.ts` 已有具名断言 `expect(restored?.status).toBe('error')`（`status: 'running'` 的输入）。本单不再加代码，留档为「已覆盖」。

**残留（如实记录）**：19 份文档体内仍写着 `running`（读时已归一化为 error，无用户可见症状）；若后续要做字节级清理，应在启动 reconcile 里对「归一化后为 error 而原文是 running」的文档补一次 save。

## 门禁读数

- `npx vitest run`（connectors + acp + settings + host-application-commands + preload + pages/settings + routine-failure + session-persistence）：**390 files / 5242 passed | 59 skipped，RC=0**。
- `npx vitest run src/renderer/src/i18n`：6 files / 63 passed。
- `node scripts/i18n-coverage.mjs`：en 4828 / zh 4828 = 100.0%；其余 7 语 99.8%。
- `node scripts/check-ui-copy-guard.mjs`：`0 hardcoded English JSX sentences, 0 forbidden zh phrases`。
- `tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json --composite false`：退出码 0。
- `electron-vite build`：两次 `EV_RC=0`（1m23s / 1m12s）。
