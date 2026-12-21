# 用户 3.2.2 实测（四智能体同题）诊断记录：切项目卡顿 + PureBio-agent（2026-12-21）

无代码改动；记录当晚真机读数，供下一版排期与实现。

## 一、环境事实

- 用户数据根 `~/.purescience`；日志 `~/Library/Logs/PureScience/main.log`（本次窗口 2026-12-21T08:51Z–10:51Z，即 16:51–18:51 CST）。
- 当天项目 `cmwlmpyrr0000jt3czpe0f7rw`（TF-X 题）四个后端各跑一次：`builtin`(PureBio) 17:59、`hermes` 18:05、`deepseek-harness` 18:20、`codebuddy` 18:26（`sessions/<project>/*.json` 各会话 `createdAt`）。

## 二、切项目卡顿（主进程读数）

| 指标（08:51–10:51Z） | 值 |
| --- | --- |
| `diagnostics: event loop stalled` | 55 次，`lateMs` 0.5–6.7 s；多数 `cpu-bound-in-process` / `fs-queue-saturated`；`freeMemMb` 65–157 / 8590，`loadAvg1m` 2.5 → 26.6 |
| `ipc handler was slow` | 278 条；`sessions:save-session` 122 次/41.2 s（max 11.3 s），`acp:create-session` 4 次/48.8 s（max 37.5 s），`reviewer:get-for-session` 48 次/38.9 s（max 20.7 s，单次 `review load segments` 402–681 ms） |
| `session catalog read was slow` | 2 次 764 / 1473 ms（61 项目 / 293 会话，`indexMs` 555 / 1403，`indexHits` 293，`parsedDocuments` 0） |
| `session save was slow` | 17 次，374 / 202 ms 级（`authorityMs` 266/51，`writeMs` 94/146） |
| `artifact version resolve was slow` | 44 次（queryMs ~50，cpuShare 1，单条 cpuMs ~100） |
| `acp:send-prompt` 跨长操作 | 204 s（turn 本身）；`update:download` 89 s |

解读：与 12-17 那批一致——四个真框架并发（另有 notebook Python 进程）时 8 GB 机器内存/负载打满（free ≈ 100 MB、load 10–26），主进程 stall 的归因以 `cpu-bound-in-process`/`fs-queue-saturated`/`no-cpu-in-process` 混合；**没有单一 handler 独占的证据**。同批里 `reviewer:get-for-session`（每次选会话约 0.4–0.7 s）与 catalog 扫描（0.76–1.47 s，同步解析 index）是切会话/切项目路径上可优化的两处。未动代码、未写入台账。

## 三、PureBio-agent（builtin）为什么「最差且没有笔记本」

同题（TF-X）当天四后端工具调用：

| 后端 | 活动数 | 工具名（计数） |
| --- | --- | --- |
| builtin | 3 | `repo_map` 1、`list` 1、`write` 1（`providerToolName: purebio`）→ 直接一稿 30 KB，无任何计算 |
| hermes | 44 | `notebook_execute` × 5+（`mcp__editor_purescience_notebook_…`）、`write_artifact_file` × 8、execute_code、terminal… |
| deepseek-harness | 21 | `notebook_execute` 9、`write_artifact_file` 7、`bash` 2、`notebook_state` 1、`figure_review` 1 |
| codebuddy | 29 | `notebook_execute` 14、`write_artifact_file` 9、`figure_review` 4… |

结构原因：PureBio 运行时（`out/purebio-agent/purebio-agent.cjs`，源 `src/main/agent-runtime/assemble.ts`）的工具体是
`repo_map / list / read / search / write / edit / shell / fetch / verify`（+ 可选 `generate_plan`/`generateImage`/`fetchUrl`），
**没有 notebook MCP**；`src/main/acp/runtime-composition.ts` 的 builtin 分支也没有把 notebook RPC 接进去，
所以 PureBio 会话永远不写 `<project>/<session>/notebook…`，笔记本面板必空。另（12-10 旧会话读数）其 `shell` 沙箱
无 DNS（python urllib `Errno 1/8`，curl 解析失败），`fetch` 可用但 400/401 时不透传响应头；无 matplotlib/gromacs 于默认 PATH，
需自己去 `~/.purescience/runtime/envs/*` 找解释器 —— 能力弱是其二。

下一步（未实现）：
1. 为 builtin 会话建立 notebook 连接（与 `onNotebookConnection` 同一 RPC 面），在 PureBio 工具集中注册 `notebook_execute`/`repl_execute` 等（ChemCrow 式：让模型用真计算而不是凭记忆写稿）；
2. 改 `assemble.ts` 后重打可下载运行时 bundle（版本 `3.2.2+`），并补下载件的更新路径（当前 `resolvePureBioRuntime` 只按 `installed.json` 读版本，3.2.1 已装用户看不到更新键）。
3. 性能侧候选：catalog 扫描缓存/按目录 mtime 增量；`reviewer:get-for-session` 结果按会话缓存或移出主线程；主进程重活分片 yield。


## 补记（2026-12-21 晚日志复算，同一 `main.log` 全量）

- `event loop stalled` 共 **395** 条：`lateMs` p50 **1215 ms**、最大 **332,856 ms**（含合盖休眠/App Nap 造成的窗口空洞，不全是卡死）；
  `windowMs` 最大 333,356 ms。伴随 `loadAvg1m` 1.97–143.92、`freeMemMb` 45–2074 MB（整机 8.6 GB）。
- attribution：`no-cpu-in-process` **292** / `inconclusive` 50 / `cpu-bound-in-process` 53；`lateMs ≥ 3 s` 的 90 条里 **89 条**
  `cpuShare < 0.5` —— 卡顿主因是整机被多个智能体运行时 + 内核 + 浏览器挤到低内存高负载，主进程事件循环拿不到 CPU，
  而不是某个主进程 handler 自己算得久。
- 慢 IPC（按累计耗时）：`update:check` 11 次 / 64.8 s / 最大 17.6 s（网络等待，非本地计算）；`reviewer:get-for-session` 55 次 / 60.9 s /
  最大 20.7 s；`acp:create-session` 4 次 / 48.8 s / 最大 37.5 s；`sessions:save-session` 124 次 / 41.5 s / 最大 11.3 s；
  `notifications:get-snapshot` 44 次 / 23.9 s / 最大 3.76 s。
- 对应已做/未做：目录扫描已并发化（`73f8553c7`，两级有界池 4×4）；`reviewer:get-for-session` 的日志已带
  `reviewsQueryMs` / 文档解析 / 作用域分段（本次读到 `reviewsQueryMs 1116` 的那条整调用 1262 ms、cpuMs 889），
  `acp:create-session` 37.5 s 仍是外部框架进程握手等待，都还没有与「切项目点击」配对的复现。
