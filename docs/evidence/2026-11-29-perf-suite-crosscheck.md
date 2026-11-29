# 2026-11-29 perf 套件交叉读数（并发环境，不作基线）

> 目的：在 W0 N2 的既有基线上做一次独立交叉核验，判断 **套件本身** 在本 HEAD 是否可用。
> 结论先说：应用没坏，**套件的目录级跑法有缺陷**——`npm run test:e2e:perf` 必红，单支跑绿。

## 1. 读数口径（先声明，否则数字会被误读）

- HEAD：`f38e26f2f484f84b1834e7922c5038903a6af5db`（v2.33.11 之后 4 个提交）。
- 工作树：**含执行器未提交改动**（113 个文件、1786 插入），域为 references / ro-crate / settings 与 4 个连接器描述符；渲染层仅 `RoCrateExportDialog.tsx` 一个文件，**不涉 transcript / 虚拟化 / 输入链路**。
- 机器状态：**并发**。执行器同时在跑认证套件。按 `docs/evidence/2026-12-04-baseline.md` 写定的口径（并行时会从 2133 ms 读到 5692 ms），本轮**所有时间类数字不作基线**，只用于判断套件是否可跑、指标是否越界。
- 命令：`npm run build:e2e && npx playwright test e2e/perf --reporter=line`

## 2. 结果

| 项             | 结果                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| 目录级（7 支） | **6 passed / 1 failed**，4.4 min                                                                                   |
| 失败项         | `e2e/perf/render-count.spec.ts:41` 每行渲染预算                                                                    |
| 失败读数       | commitsPerTurn 37.3（预算 20）、rowRendersPerTurn 31（预算 5）、maxRendersPerRow 30（预算 10）                     |
| 单支复跑       | **1 passed，23.2 s**，commitsPerTurn 9.00/20、rowRendersPerTurn 3.00/5.00、maxRendersPerRow 2.00/10.00，全在预算内 |

即：同一份构建、同一条命令、同一台机器，**只差一个 spec 的执行顺序**，读数差 10 倍。

## 3. 根因（代码级）

- `e2e/perf/ipc-traffic.spec.ts:22` 在**模块顶层**写 `process.env.PURESCIENCE_E2E_STREAM_CHUNKS ??= '40'`。
- `playwright.config.ts` 是 `workers: 1` + `fullyParallel: false`，同一 worker 进程按文件名顺序跑完全部 spec。
- fake agent 由测试进程 `spawn`，继承该 env（`e2e/fixtures/fake-opencode.mjs:949`），于是**它后面的每一支 spec 都被迫按 40 分片流式回复**。
- render-count 的默认假设是 1 分片/回合。日志对得上：`[ipc] turn 0: chunks=40`；目录级跑 `[markdown] renders=300 (30.0/turn)`、`[origins] appendAgentMessageChunk=290`；单支跑 total=30。

## 4. 并发环境下的形状读数（仅供参考，不承诺）

| 指标                       | 读数                                    |
| -------------------------- | --------------------------------------- |
| 滚动（10 回合、228 帧）    | p50 18 ms，最长 0 次 >50ms，max 34 ms   |
| 流式 10 回合主线程         | task 192.5 ms/回合、script 85.2 ms/回合 |
| 输入 57 字符               | script 1.48 ms/键、task 1.99 ms/键      |
| 命令面板                   | 106 ms 可见                             |
| 重开大会话                 | 75 ms 可见                              |
| 滚动 IPC（`project.list`） | p50 1 ms / p95 1 ms                     |
| `acp:state`                | 每次 5 KB、10.4 条事件，单条最大 0 KB   |

与执行器静默机读数对照：它 p50=17 ms，我并发下 18 ms，同一档；启动时间我不复测——它用应用自身 startup-step 标记，方法更硬。

## 5. 待办

1. 修 harness：chunk 数改为**按 spawn 注入**（不进 `process.env`），或在 spec 的 `afterAll` 还原；随后加一条「目录级跑必须全绿」的自检，防止顺序决定红绿。
2. e2e 全量基线（#26）仍归执行器，不在并发环境下抢跑。
3. 本文件不是基线文件；基线仍以 `docs/evidence/2026-12-04-baseline.md` 为准。

## 6. 修复与复核（2026-11-29）

改法：chunk 数从模块级写入改为 `beforeAll` 注入、`afterAll` 还原（`e2e/perf/ipc-traffic.spec.ts`）。ipc-traffic 自身仍按 40 分片跑，强度不变；后续 spec 拿回它们本该看到的空值。

| 跑法                                 | 结果                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 配对跑（ipc-traffic → render-count） | **2 passed**，43.8 s；ipc 仍 `chunks=40`；render-count `rowRendersPerTurn=3.00/5.00`、`maxRendersPerRow=2.00/10.00` |
| 整目录 run 1                         | **7 passed**，3.1 min；`commitsPerTurn=10.00/20.00`                                                                 |
| 整目录 run 2                         | **7 passed**，3.5 min；`commitsPerTurn=9.40/20.00`                                                                  |

结论：文件顺序不再决定红绿；三次跑的 render 读数同量级（3.00/3.00/3.00 每回合），原先 31.00 的读数由 env 泄漏造成，已不重现。
