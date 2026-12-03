# 「ipc handler was slow」里 95.7% 不是处理器慢 —— 转场级通道单独命名（2026-12-04）

排期依据：`docs/plan-2026-11-28-three-axis-release-train.md` W4·N24 的性能对照要读这份日志语料；本单元只改
**这条读数怎么分类**，不改任何产品行为。

## 一 现取读数（打包版 3.1.1 的三份轮转日志）

| 项 | 值 |
| --- | --- |
| 机器 / 版本 | Apple M2，8 GB，macOS 27.0.1 · 装机版 **3.1.1** |
| 语料 | `~/Library/Logs/PureScience/main.log` + `main.1.log` + `main.2.log` |
| 行数 / 时间跨度 | **31,120 行**，`2026-11-09T09:46:51Z → 2026-12-03T17:18:36Z` |
| 复跑 | `node scripts/log-corpus-attribution.mjs`（默认就是这三个文件） |

`ipc handler was slow` 在这一段里 **5,982 行、合计 164,294 秒**。按通道拆开：

| 通道 | 行数 | 合计 | 最大单次 | 占「慢」总时长 |
| --- | --- | --- | --- | --- |
| `acp:send-prompt` | 33 | **144,074 s** | **66,027 s（18.3 小时）** | **87.7%** |
| `update:download` | 24 | 13,145 s | 3,185 s（53 分钟） | 8.0% |
| `sessions:save-session` | 3,992 | 3,697 s | 785 s | 2.3% |
| `reviewer:get-for-session` | 235 | 420 s | 71 s | 0.3% |
| 其余 | 1,698 | 2,958 s | — | 1.8% |

两条大头的 cpuShare 现取：`acp:send-prompt` 的 66,027 s 那行 **0.014**、9,534 s 那行 0.066、47,110 s 那行
0.03（另有一条带 `heldMs: 65,054`——18 小时里 18 小时不在跑）；`update:download` 的 3,185 s 那行 0.175、
其余多在 0.04–0.05。**循环大多没在跑**，而这两个通道的 promise 本来就在「用户可见的操作」结束时才落定
（一整轮 Agent 回合 / 一整次下载）。

> 口径声明：上表按**通道**重分类是**推导**，不是任何一次运行写下的判词——3.1.1 里还没有本单元新增的那一行
> （它的消息名是 2026-12-04 才出现的）。这串推导的用途只是说明「哪些行会被重新命名」，不冒充读数。

## 二 改法（`src/main/diagnostics/ipc-rejection.ts`）

| 项 | 之前的形状 | 现在的形状 |
| --- | --- | --- |
| 分类 | 所有 >50 ms 的完成都叫 `ipc handler was slow` | 两个转场级通道（`acp:send-prompt` / `update:download`）另有一个名字 |
| 阈值 | 50 ms | 转场级：**60 s** 以下**不打任何行**（仍计时）；≥60 s 打 `ipc handler spanned a long operation`（info，带 `turnScoped: true`、`durationMs`、`cpuMs/cpuShare/attribution`、held 拆分） |
| 支持包 | 进「慢操作」环（`slow-operation-ring`） | 转场级**不进环**：那个环导出的是「哪些操作慢」，把两小时的回合列进去是同一类错误下沉一层 |
| 延迟分布 | 每次完成都进 `ipc-channel-latency` | **不变**（两个通道的分布仍是真读数，只是不再与慢合计同一个数） |

`scripts/log-corpus-attribution.mjs` 同步：新增 `turn-scoped rows` 一行（按通道点名、**不计入** slow 合计），
自检去读生产者源文件里的消息常量，改名后两边漂开就失败（与 `FROZEN_GAP_SHARE` 同一条规矩）。

## 三 验证（本机现取）

| 项 | 读数 |
| --- | --- |
| `src/main/diagnostics` 全目录 | **27 files / 231 passed** |
| 新增用例 | 1 例 5 段：两小时回合 → info + `turnScoped`（warn 不被调）、不进环、仍进延迟分布；180 ms 回合 → 一行都不打但仍计时；只有 `warn` 的调用方仍拿到读数；`sessions:save-session` 仍走 `ipc handler was slow` |
| 变异 ① | `TURN_SCOPED_IPC_REPORT_MS` 改 50 ⇒ **1 failed**；还原后 14 passed（文件 sha 与改前一致） |
| 变异 ② | `isTurnScopedIpcChannel` 恒假 ⇒ **1 failed**；还原后 14 passed |
| 语料脚本自检 | `node scripts/log-corpus-attribution.mjs --selftest` **EXIT=0**（新断言：转场级行不进 slow 合计、按通道点名） |
| 语料脚本实跑（合成样例，3 行） | `slow rows: 1 summed 180 ms` + `turn-scoped rows: 2 summed 7,500,000 ms (acp:send-prompt … / update:download …)` |
| `tsc -p tsconfig.node.json` / `-p tsconfig.web.json` | **0 / 0** |
| `eslint --no-cache`（4 个改动文件） | 0 error 0 warning |

## 四 边界（具名，不许读成「变快了」）

1. **这是一条日志行的改名与分级，不是性能改动**：两个通道的墙钟时长一个字节没变，回合也没有变快。它换来的是
   「慢」这个数不再被回合长度冒充——3.1.1 的 164,294 s 里有 157,219 s（95.7%）属于操作长度。
2. **没有打包版读数**：装机版是 3.1.1，还不含本单元。下一次真机判据是日志里出现
   `"msg":"ipc handler spanned a long operation"` 且带 `turnScoped: true`（`acp:send-prompt` 或
   `update:download`、`durationMs ≥ 60000`），并且同一段时间里这两条**不再**出现在 `ipc handler was slow` 里。
3. **「真正慢」的那一家仍是 `sessions:save-session`**（3,992 行 / 3,697 s / 峰值 785 s）。本单元没有碰它；它的
   中位与 p90 已另有读数（p50 72 ms / p90 183 ms），是否单立 perf 单元仍待判。
4. 转场级名单是**两条、按证据列全的**：同一份语料里没有第三条通道出现「与操作等长且 cpuShare < 0.05」的形状；
   以后若出现，判据是「时长 ≈ 用户可见操作的时长」而不是「超过某个秒数」。
5. Linux/Windows 上没有取读数：这条日志行与平台无关，但**判据只在本机 macOS 打包版上取过**。
