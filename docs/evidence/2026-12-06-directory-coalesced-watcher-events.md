# 2026-12-06 · 写文件被合并成一条目录事件时，产出不再丢（P11 producer 缺口）

## 1. 结论一句话

macOS 的目录监听会把一次细胞写入的多个产出**合并成一条「目录变了」的事件**；观察者过去只认文件路径，
整条事件被当成不可解析而丢掉 ⇒ 这次运行写的两个产出一条都没进 workingFiles，工件的 producer 因此
不可识别（recipe 里出现 `producer-run-unidentified`）。现在目录事件按文件展开（有界），预算不够就退回
已有的全量 diff。同一个真机样例在本轮连续三趟 `sealed=true` / `unsealed=(none)`。

## 2. 机制（为什么不是「再多等一会儿」）

- 旧实现 `resolveChangedFile` 对 `stat` 结果非 `file` 的一律 `return undefined` —— 一个目录路径等于零信息。
- 真机形状（上一轮量到）：一条事件 `rename: <dataRoot>/…/samples/descriptive-stats/outputs`，事件里没有
  逐文件条目；同一个细胞的两个产出（`descriptive.json` 与它的图）都在这个目录下。
- 后果不是「少记两个路径」而是**判据翻转**：装配工件时找不到产出文件的写入记录 ⇒ producer 运行不可识别 ⇒
  recipe 不封口。也就是说这是一个「记录器把产品自己的事实丢掉」的缺陷，而不是展示层问题。
- 短名单不是可接受的兜底：目录展开走到预算尽头时 `visit` 先 `return` 再轮到 `entryFor`，`dropped`
  根本没机会加 —— 「加上计数」仍会交出**两个文件、capture=captured** 的静默短名单（新用例当场照出过
  `expected ['a.json','b.json'] to deeply equal [... 'c.json']`）。所以预算用尽只置一个 `incomplete`
  布尔（不编造精确缺数），**溢出即改走已有的全量 diff**（那份自己有界、要么完整要么具名 `limit-exceeded`）。

## 3. 改了什么

| 文件 | 内容 |
| --- | --- |
| `src/main/notebook/working-file-observer.ts` | 新增 `resolveChangedFiles`：目录候选按文件递归展开（符号链接跳过、`ENOENT` → 空、`readdir` 失败即返回已读部分），每个文件经 `entryFor` 扣预算（`SnapshotBudget { remaining, incomplete }`）；同一文件的两条事件（自身 + 所在目录）按 `path` 去重；`changedFiles.length === 0 \|\| budget.incomplete` 时走 `captureFallbackSnapshot` 全量 diff |
| `src/main/notebook/working-file-observer.directory-event.test.ts`（新） | 2 例：一条 `rename: outputs` 目录事件 + 一条真文件事件 ⇒ 三个文件都在；只有目录事件 ⇒ 也展开。复刻真机那趟「抓到两个复制品、两个产出全丢」的形状 |
| `e2e/certification/analysis-samples-notebook-channel.spec.ts` | 细胞先探自己的 cwd（`print(os.getcwd())`），样本 stage 到**内核自己报的**目录，而不是从会话行推出来的 workspace；新增断言 `recipe.unsealedReasons` 不含 `producer-run-unidentified`（此前只打印，间歇红抓不住） |
| `e2e/fixtures/fake-opencode.mjs` | 产出路径由内核 stdout 报出的绝对路径给出，不按 `notebook_state` 推（它的压缩回包会丢 `cwd`/`dataRoot`） |

## 4. 读数（本机现取，树 `f5887a7e9`）

| 项 | 读数 |
| --- | --- |
| 变异：观察者退回 `cabd6feb2` 版 | 新用例 **1 failed / 1 passed**，失败行逐字 `AssertionError: expected [ 'inputs/analysis.py' ] to deeply equal [ 'inputs/analysis.py', …(2) ]` |
| 恢复后 `working-file-observer*` | **2 files / 6 passed** |
| `src/main/notebook` 全目录 | **104 files passed / 10 skipped；1572 passed / 104 skipped**（26.25 s） |
| `tsc --noEmit` node / web | **0 / 0** |
| `eslint --no-cache` 改动 4 文件 | **0 problems**（pre-push 计） |
| `npm run build:e2e` | ✓ built in 22.76 s |
| 真机 e2e（同一棵树，三趟） | `recipe sealed=true unsealed=(none)` ×3；`1 passed` 3.9m / 4.0m / 3.9m |
| 样本本身的数字（三趟一致） | `rows=150, setosa petal mean=1.462, sd=0.1737, n=50`；DE `significant=27/30, top=worst perimeter log2=0.7003`；生存 `chi2=10.3267, p=0.001311, c-index=0.6371 (n=227)`；重跑字节一致 `2090 bytes` |

## 5. 边界（这份证据不说明什么）

1. **只有 macOS 的真机读数**：Windows（ReadDirectoryChangesW）/ Linux（inotify）会不会把目录写入合并成一条事件，
   本轮没有量；代码路径与平台无关，但没有那边的读数就不能说「三个平台都修好了」。
2. **目录展开是有界的**（沿用 `maxChangedPaths`）：越过预算走全量 diff；全量 diff 自己是「完整或具名
   `limit-exceeded`」，不会交一份已知短了的清单。代价是极端事件（一次事件指向一棵超大新建目录）会多一次
   全树扫描 —— 正常路径仍只扫事件点，没有为这件事给每趟运行加第二遍扫描。
3. **另有一个缺陷具名未修**：`notebook_state` 的最后一道序列化守卫（`src/main/notebook/mcp-server.ts` 的
   `serializeNotebookToolResult`）在超过字符预算时只保留 identity 字段（`status`/`runId`/`sessionId`/
   `kernelStatus`/`exitCode`/`offset`/`nextOffset`/`runtimeCount`/`environmentCount`），工具描述承诺的
   `cwd` / `dataRoot` 恰在最需要时消失。该文件在本轮开工时位于会话在制清单里 ⇒ 本轮**没碰**，立案给后续单元。
4. **`workingFiles` 的具体条数本轮不报数**：e2e 的 per-test 根在 teardown 就被删，没有 run.json 可读。
   「封住」的判据是 recipe sealed（producer 已识别 + 执行证据 + 环境证据齐，`src/shared/reproducibility.ts`），
   不是「四个文件」这个数字。
5. 样本读数里 `grade=R0 reached=R0 gaps=environment-capture-incomplete`：这是环境 lock 捕获那条独立缺口的
   现状，与本单元无关，没有借它说「复现分级也修了」。

## 6. CI 读数

（推 `f5887a7e91dfc06d8a889d1a03db83508bf4f2ff` 之后按 40 位 SHA 取；见计划档本轮节的结论。推送时
`cabd6feb2` 的 `Nightly`（`47659968917`）仍在 pending，本轮推送按 `nightly-*` 并发组把它顶掉 —— 点名，
不写成「它绿了」。）
