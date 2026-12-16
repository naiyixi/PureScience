# 打包冒烟的启动读数：同步 `[startup-step]` 标记没被两个冒烟脚本读进去（2026-12-16）

## 一 缺口

应用自 2026-11-27 起在启动的关键步骤上写一条**同步**标记到 fd 1：`[startup-step] <step> at <iso>`
（`src/main/diagnostics/startup-step.ts`，`writeSync(1, …)`，闭集词表
`window-creation-start → window-created → tray-call-start → tray-created | tray-absent | tray-failed`）。
它存在的理由就是：普通日志走的是异步流，主线程卡在原生调用里时队列永远排不出去。

三处消费方里，只有两处在读：

| 消费方 | 读什么 | 落点 |
| --- | --- | --- |
| e2e 夹具的启动失败消息 | 启动日志尾部里的 `[startup-step]` | `e2e/fixtures/app-process-log.ts` 的 `describeStartupSteps` |
| 启动时间线基准 | 同一个标记（spawn → tray-created） | `scripts/perf/startup-timeline.mjs` |
| **打包冒烟（macOS）** | 只读异步阶段的 `[main] operation phase` 块 | `scripts/macos-package-smoke.mjs` 的 `describeStartupPhases` |
| **打包冒烟（Windows）** | 只读同一份阶段块里的 `phase: '<name>'` 行 | `scripts/windows-installer-smoke.mjs` 的 `createStartupPhaseTracker` |

后果：一台主线程卡在原生调用里的打包启动，异步阶段块一行也不会到，两个冒烟的失败判词
都写「none — the app never reported a startup phase」/「No startup phase was logged before the wait
expired.」—— 与「根本没起来」同形，而它最后写下的同步步骤其实就在同一段输出里（2026-11-27
的证据档已经把「怎么读这条尾巴」写成判据，只是这两个脚本还不读）。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `scripts/macos-package-smoke.mjs` | 新增 `extractStartupSteps` / `describeStartupSteps`（行形 `/^\[startup-step\] ([a-z-]+) at (.+)$/`，按行 trim 后匹配，最多列 6 条、更早的记 `omitted`）；`describeStartupTimeout` 在 phases 行后新增 `- startup steps: …`；成功路径的 `packaged startup (…)` 行也带上同一读数；导出两个新函数 |
| `scripts/windows-installer-smoke.mjs` | `createStartupPhaseTracker.observe` 在同一个逐行循环里先认 `[startup-step]` 再看 `phase:`（`observe` 的返回值仍只含阶段项，既有调用方与测试的形状不变）；`describe()` 有步骤标记时在阶段句之后追加 `Last synchronous startup step '<name>' at <iso>.`，没有标记时**逐字保持原句** |
| `scripts/macos-package-smoke.test.ts` | 新增 1 例：只有同步步骤、没有阶段块时，失败判词同时说出 `- startup phases: none …` 与 `- startup steps: 3 reported, last 'tray-call-start' at … ⇒ window-creation-start → window-created → tray-call-start`；并钉住「没时间戳 / 大小写不符 / 被正文引用的标记都不算步骤」 |
| `scripts/windows-installer-smoke.test.ts` | 新增 1 例：只有步骤没有阶段块、两者都有、被正文引用或无时间戳三种输入；并走一次 `waitFor` 的失败句，确认判词带上最后一步 |

只接这两处，没有改应用侧（标记、词表、写入时机都不变）。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1212`）

| 环 | 读数 |
| --- | --- |
| `npx vitest run scripts/macos-package-smoke.test.ts` | **25 passed**（24 + 1） |
| `npx vitest run scripts/windows-installer-smoke.test.ts` | **22 passed**（21 + 1） |
| `npx vitest run scripts/` | **67 files passed / 13 skipped，847 passed / 17 skipped** |
| 变异 ① macOS：删掉 `- startup steps` 那一行 | **1 failed**（`expected … to contain '- startup steps: 3 reported, last …'`） |
| 变异 ② Windows：`describe()` 里 `lastStep` 分支置恒假 | **1 failed**（`Object.is` 比对少了后半句）；两处恢复后 47 passed |
| `npx eslint --no-cache` 四个文件 | **EXIT=0**，0 problems |
| **真日志对照**：把新 `extractStartupSteps` / `describeStartupSteps` 跑在本机 `test-results/app-process/` 的 **61 份** e2e 启动日志（都是真 Electron 启动写下的） | 61/61 认出 4 条步骤、共 **244** 条标记，序列一致 `window-creation-start > window-created > tray-call-start > tray-created`；同一批日志里 `extractStartupPhases` 读到 **0** 份（开发车道日志里没有 `elapsedMs` 阶段块）—— 这正是「只有步骤能读到」的那种输出形状 |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 边界与具名未办

1. **没有新的真机打包冒烟读数**：本机不跑打包冒烟（那要签名/公证后的 `.app` 与 runner）。
   本单元证明的是「两个脚本现在会读这条尾巴、判词会说出最后一步」，真冒烟上看到的仍是下一次
   打包车道失败时的那一行；`[startup-step]` 对打包态是否同样到达 stdout 由应用侧同一段
   `writeSync(1, …)` 代码与 61 份真启动日志（非打包）作证，打包态本身未取。
2. **只覆盖成功/失败判词与 Windows 的阶段追踪**：Windows 侧没有把步骤标记逐条实时打印（阶段块
   仍逐条打印），失败句里有最后一步；macOS 侧成功行与失败句都带读数。
3. **Linux 打包冒烟没有启动阶段读数**（`scripts/linux-package-smoke.mjs` 不解析启动日志），
   本轮不新建这一层。
4. Windows 侧 `describe()` 只在**读到过**标记时追加句子——既有两句判词对有静默启动的输入
   逐字不变（测试钉住）。
