# S1：autoReview 修正轮 session-busy 竞态与落盘闭环修复（2026-12-31）

起点 `2a54360de`（v3.2.7 + 存储空格提示修正之后）。计划：`docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md` §S1。

## 一、现象与定位（来自本机日志 `/Users/totota/Library/Logs/PureScience/main.log`）

```
2026-12-31T10:50:01.324Z error reviewer:correction  [Auditor] correction sendPrompt failed
  { mainSessionId: 4b47890c-…, reason: "session-busy", busyResends: 20,
    error: "A turn is already running for this session; wait for it to finish before sending another prompt." }
2026-12-31T10:50:01.325Z warn  reviewer:orchestrator correction failed in fix loop — marking remaining checks unaddressed
  { round: 0, reason: "session-busy", openCount: 3 }
2026-12-31T10:50:01.327Z warn  reviewer:orchestrator fix loop: substance findings left unaddressed
  { trigger: "correction_failed", count: 3, categories: "numeric,fact,fact" }
```

拆开看是两处独立的等待都是"盲猜"：

1. **修正轮发送**：主会话被上一回合（或用户下一个回合）占着时，`sendPrompt` 回 `An ACP prompt is already
   running for this session`，`correction.ts` 只会 200 ms 一次硬撞 20 次（≈4 s）然后报失败——日志里
   20 次全撞在同一个正在跑的回合上，`numeric, fact, fact` 三条实质发现因此被标成 `unaddressed`。
2. **修正轮落盘**：`orchestrator.ts` 的 `waitForCorrectionAgentMessage` 是 50 ms 一次读盘、固定 30 s 到点
   即弃（600 次全量 reload）。高负载下（12-27 实测一次 17 s event-loop stall、7.6 s `session save was slow`）
   保存落在 28 s 后，于是同一天出现 3 次 `correction turn did not reach durable session storage; refusing
   stale re-review (timeoutMs: 30000, reason: agent-message-incomplete)`。

另外两条同源现象：后台 reviewer 曾请求 `execute`（codex 会话 `ses_…`，12-23 / 12-26 两条
`rejecting non-reviewer tool requested by background reviewer { tool: "execute", toolKind: "execute" }`）被权限门拒绝后
结束回合未调 `submit_findings`；审查错误分类里 `402 Insufficient Balance` 只落到泛化的 `provider` 类。

## 二、改动

**1）事件驱动空闲等待（替掉 20×200 ms 硬撞）**
- `src/main/acp/session-interaction-owner.ts`：`isBusy(sessionId)`、`waitForIdle(sessionId, timeoutMs)`
  （返回 `'idle' | 'timeout'`，按 session 注册 waiter；`release()` 的两条分支都 `notifyIdle`，会话最后
  一个 interaction 释放即唤醒）。
- `src/main/acp/runtime.ts`：暴露 `waitForSessionIdle(sessionId, timeoutMs)`，委托 `sessionInteractions.waitForIdle`。
- `src/main/reviewer/acp-runtime.ts`：`ReviewerAcpRuntime` 增可选 `waitForSessionIdle`。
- `src/main/reviewer/correction.ts`：新增 `DEFAULT_CORRECTION_IDLE_TIMEOUT_MS = 10 * 60_000`、
  `MAX_EVENT_BUSY_WAITS = 2`、可选入参 `idleTimeoutMs`。发送前若 `mainSessionIsOnTheWire` 为真先等 idle
  事件；`sendPrompt` 被拒为 `session-busy` 且本 lane 独占时：有 `waitForSessionIdle` → 等事件（超时即命名
  `session-busy` 失败），没有该能力的 stub → 原 20×200 ms 轮询回退路径保留。

**2）修正轮落盘等保存回执 + 弹性预算**
- 新 `src/main/session-persistence/save-signal.ts`：`publishSessionSaved(session)` /
  `subscribeSessionSaved(sessionId, listener)`；按 session id 注册，监听者抛错被吞（诊断不得让已落盘的保存失败）。
- `src/main/session-persistence/coordinator.ts`：`saveSession` 在 `repository.saveSession` 成功、`upsertSessionMetadata`
  之后 `publishSessionSaved(durableSession)`（所有 `sessions:save-session` 路径都经此）。
- `src/main/reviewer/orchestrator.ts`：`waitForCorrectionAgentMessage` 增可选 `subscribeSavedSession`；有回执路径时
  收到保存回执直接判定，不再读盘；兜底轮询从 50 ms 放宽到 500 ms（`SAVED_SESSION_FALLBACK_POLL_MS`）；
  每收到一条"该会话已落盘但还没有完整新 agent 消息"的回执，截止时间延长 1 个基础预算，最多 3 次
  （`MAX_WAIT_EXTENSIONS`）；结果对象与诊断字段新增 `receipts` / `extensions`。
  `RunReviewOptions` / `FixLoopOptions` 增 `subscribeSavedSession`，`runFixLoop` 默认接
  `subscribeSessionSaved`。

**3）后台 Reviewer 工具隔离**
- 核查：工具声明集在协议边界已被清空（`responses-bridge.ts` 对 reviewer 会话 `tools: []` + 仅 reviewer MCP
  工具；claude-code `tools: []` + `disableBuiltInTools: true`），"未调 `submit_findings` 补发一次 nudge"
  （`driveReviewerWithFollowUp`）已存在。
- 缺的是提示词：`src/main/reviewer/rubric.ts` 在工具清单后新增一段——没有 shell / 代码执行 / 文件读写工具，
  上面列出的 reviewer 工具是唯一可调用的，绝不调 `execute / bash / shell / write / edit / read`，被拒会结束
  回合导致发现丢失。

**4）`402 Insufficient Balance` 单列为可见原因**
- `src/renderer/src/lib/reviewer-error-copy.ts`：新族 `balance`（`Insufficient Balance` / `insufficient_balance`
  / `余额不足`），排在 `provider` 之前。
- 字典 ×9（en zh zh-Hant ja ko fr de es ru）新增 `reviewer.error.balance` 与 `reviewer.errorShort.balance`
  （中文短标签「余额不足」）。
- `reviewer-error-copy.test.ts`：现场 402 消息改判 `balance`，`provider` 用 429 例保留。

## 三、验证

**单测**（新增 9 条）
- `src/main/acp/session-interaction-owner.test.ts` +3：空闲立即 `'idle'`；占用中等到 `release` 才 `'idle'`；
  一直不释放超时返回 `'timeout'` 且不残留 waiter。
- `src/main/reviewer/correction.test.ts` +2：有 `waitForSessionIdle` 时被拒一次 → 等事件 → 释放后只发 1 次
  （`idleWaits: [{main-busy-event, timeoutMs: 1234}]`，轮询 `pauses: []`，`failures: []`）；
  永不空闲 → 只尝试 1 次、`failures: ['session-busy']`。
- `src/main/reviewer/orchestrator-correction-wait.test.ts` +3：回执带完整 agent 消息 → 结束、`getSession` 只被调
  1 次、`receipts: 1 / extensions: 0`；无新消息回执 → 预算从 1 s 延到 2 s 后回执到达 → `found`，
  `receipts: 2 / extensions: 1`；连续 6 条无进展回执 → `extensions: 3` 封顶，最终 `no-new-agent-message`。
- `src/renderer/src/lib/reviewer-error-copy.test.ts` +1：402 落 `balance` 且键名为 `reviewer.error.balance` /
  `reviewer.errorShort.balance`。

**跑过的门禁**
- `npx vitest run src/main/reviewer src/main/acp src/main/session-persistence src/renderer/src/lib/reviewer-error-copy.test.ts`
  → **152 files / 2,283 passed**，RC=0（该轮在 owner 的 `const timer` 整理之前；整理后重跑
  `session-interaction-owner.test.ts` → 27 passed）。
- `npx vitest run src/main/reviewer/correction.test.ts src/main/reviewer/orchestrator-correction-wait.test.ts
  src/main/acp/session-interaction-owner.test.ts src/renderer/src/lib/reviewer-error-copy.test.ts src/renderer/src/i18n`
  → 136 passed（owner 修正后未整组重跑，pre-push 不跑单测）。
- `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；
  `npm run typecheck:web` → RC=0。
- `npx eslint` 改动 13 个文件 → 0 problems（先报 `prefer-const` on `handle`，改 `const timer` 后清零）。
- `NODE_OPTIONS=--max-old-space-size=8192 npx electron-vite build` → RC=0（2m24s），`out/main/ipc-BGGip2gJ.js`
  含 `waiting on the session idle event`（S1 代码确实进了构建产物）。
- `npx electron-builder --dir` → RC=0，`dist/mac-arm64/PureScience.app`（adhoc 签名），`app.asar` 内含同串。

**真实模块集成探针**（`/tmp/ps-gate/s1-probe.cjs`：esbuild 打包真实 `correction.ts` + 真实
`session-interaction-owner.ts`；stub `sendPrompt` 在 `owner.isBusy(sessionId)` 时抛 runtime 的真实句子，
`waitForSessionIdle` 委托 `owner.waitForIdle`）：

| 场景 | 读数 |
| --- | --- |
| A 主会话被占 400 ms 后释放 | 400 ms 时 `sendsWhileBusy=0`、`idleWaitsAt400ms=1`；释放后 `sends=1`、`sendDelayAfterReleaseMs=0`、`failures=[]`、总耗时 438 ms |
| B 永不空闲，预算 300 ms | `sends=0`、`idleWaits` 2 次（发送前 + 被拒后各一次）、`failures=["session-busy"]`、耗时 615 ms（命名失败，不是 20 次硬撞） |
| C 一开始就空闲 | `sends=1`、`idleWaits=0`（同 tick 发出） |

**本地打包产物启动即退：根因与修复（已查明）**

三次打包、逐层排除后的读数：

| 层 | 现象 | 读数 | 处置 |
| --- | --- | --- | --- |
| 依赖收集 | asar 里没有 `zod-to-json-schema`，启动抛 `Cannot find module 'zod-to-json-schema'` | 打包日志 `cannot find path for dependency dependencies=[zod@undefined, …]`；生产包该模块 93 个文件，本地包 **0** | 根因是 `ps-p13/node_modules` 是指向另一个仓库 `purescience/node_modules`（2.1 G）的**符号链接**，`npm ls --omit=dev` 把所有包标成 `extraneous` ⇒ 收集器拿不到 version。删链接、`npm ci --registry=https://registry.npmmirror.com`（RC=0，1 分钟 1619 包）后：`npm ls --omit=dev` 里 `extraneous|missing|invalid|UNMET` 计数 **0**，打包日志该警告 **0** 次，asar 内该模块在 |
| asar 内容 | 启动**静默 exit 1**，`--inspect-brk` 抓到 `Error: Unable to find a valid app`（Electron 在 `browser_init` 读 `package.json` 失败） | 逐文件比对 asar 头部 sha256 与实读字节：**13,048 个文件里 2,136 个不符**（重打包后 20,445 里仍是同一批 2,136）；抽查 `out/bench/knowledge/PMC10841677.txt` 声明偏移 222,103,362、真实内容在 172,560,796；读 `package.json` 得到的是 CSS 文本。同法审 `/Applications` 生产包：**19,494/19,494 全过** | 坏条目全部落在**本地独有、CI 不存在**的 `out/bench`（19 M）与 `test-results`（10 M、256 文件）。`electron-builder.yml` 的 `files` 加 `!out/bench{,/**/*}` 与 `!test-results{,/**/*}` 后重打包：**19,523 个文件校验 19,523 全过、0 坏**，asar 302,299,352 字节 |
| 机器内存 | 窗口已创建但 CDP `/json/version`、`/json/list` 45–90 s 无应答（TCP 能连、无响应） | 当时 `vm.swapusage used 22.4G/23.6G`、load 16–28；`sample` 主线程正常停在 `-[NSApplication run]`。退出用户的 `/Applications` 实例（主进程 69028 + **130 个残留 MCP 子进程**）后 swap 降到 15.3G/21.5G，`/json/version` 立即回 `200 {"Browser":"Chrome/150.0.7871.250", …"PureScience/3.2.7 …Electron/43.7.5"}` | 与 S2 同源（主进程 1.7 G + 事件循环卡顿），不是应用死锁 |

修完后的启动读数（`PURESCIENCE_E2E_STORAGE_ROOT=/tmp/ps-s1-storage PURESCIENCE_WEB_PORT=44131
dist/mac-arm64/PureScience.app/Contents/MacOS/PureScience --no-sandbox --user-data-dir=/tmp/ps-s1-profile
--remote-debugging-port=9341`）：
- 日志 `DevTools listening on ws://127.0.0.1:9341/devtools/browser/…`、`[main] main window created`、
  `[startup] phase: 'initial-window', outcome: 'completed'`、`[web-service] local web service started
  { host: '127.0.0.1', port: 44131 }`；`/tmp/ps-s1-storage` 生成 `purescience.db`、`external-mcp.json`、`claude/`。
- `/json/list` → `STATUS 200, TARGETS 1, page | PureScience | …app.asar/out/renderer/index.html`（真实渲染窗口）。

**真窗口 + 真模型复测（2026-12-31 20:30–20:34，本机沙箱）**

沙箱准备（记录以便复现）：把 `~/.purescience/settings.json` 复制到沙箱配置根（provider 的 `keyRef` 与
onboarding 标志在里面，凭据本体仍在钥匙串）；`<dataRoot>/runtime/purebio/3.2.7` 软链到
`~/.purescience/runtime/purebio/3.2.7` 并把 `installed.json` 拷过去——**`dataRoot` 是
`<storage>/PureScience`，不是 `<storage>`**，放在上一级会一直报
`PureBio-agent runtime unavailable: not-installed`。

- 新建项目「S1 复测」→ 新对话（模型 `deepseek-v4-flash`）→ 发出提示词：「某试验纳入 240 例，治疗组 120 例中
  82 例达主要终点，对照组 120 例中 54 例达主要终点。求两组事件率、绝对风险差 ARR、需治疗人数 NNT、相对风险降低 RRR」
  → 主回合「已完成 12月31日 20:32，耗时 5s」。
- 自动审查（`main.log`/stdout 原文）：`[reviewer:orchestrator] review created { blocks: 2 }` →
  `[reviewer:mcp] reviewer MCP server started { transport: 'tcp', port: 59607 }` → reviewer 只调了
  `read_turn` / `read_turn_history` / `submit_findings`（`toolCalls: 3, toolBudget: 300`）→
  `[reviewer:mcp] submit_findings received { count: 4 }` → `reviewer session stopped { stopReason: 'end_turn', nudged: false }`
  → `review complete { outcome: 'flagged', checkCount: 4 }`。
- 修正轮：`[reviewer:correction] injecting [Auditor] message into main session { findingCount: 1 }`（**只发一次**）
  → `[reviewer:correction] [Auditor] correction turn complete`（主回合 49 s，窗口里给出「改动清单 ① ② ③」，
  把 RRR 与 ARR/NNT 的方向和符号改正）→ `[reviewer:orchestrator] fix loop: running re-review` →
  `scoped re-review created { blocks: 3 }`（MCP 59681）→ `submit_findings received { count: 2 }` →
  **`fix loop: all checks resolved { sessionId: '88ed5e57-…', rounds: 1 }`**。
- 该次运行日志里 `session-busy` / `correction_failed` / `unaddressed` / `did not go idle` /
  `refused` / `denied` / `busyResends` 出现次数均为 **0**；reviewer 三次调用的权限都是
  `approving scope-bounded reviewer MCP tool call`，没有 `execute` 请求被拒。

## 四、没做 / 未验证

1. 事件等待超时（10 min）只在 300 ms 缩尺上验证过，没有 10 min 真等待；真窗口那次主会话已空闲，所以
   `waiting on the session idle event` 路径没有被真机走到（由 probe A/B 与单测覆盖）。
2. `MAX_EVENT_BUSY_WAITS = 2`（等满一次空闲后再次被拒即报 `session-busy`）的第二个拒绝对话没有单独用例
   （probe B 只覆盖第一轮到超时）。
3. `publishSessionSaved` 在 `saveSession` 里是同步触发（同一线程写盘后立刻回调）；监听者若做重活会拉长
   save 的关键路径——当前唯一生产订阅方（fix loop 的等待）只做集合判断与唤醒，未做压力测量。
4. 12-31 日志里第三条 `correction turn did not reach durable session storage` 的 30 s 超时的**根因**
   （17 s stall 期间谁占着主线程）没有处理——那是 S2 的范围。
5. 沙箱复测依赖把用户 `settings.json` 与 runtime 软链进 `/tmp/ps-s1-storage`，属于**取证脚手架**；正式
   v3.2.8 装到 `/Applications` 后仍建议用真实数据根再走一遍（这一步留给发版验收）。
