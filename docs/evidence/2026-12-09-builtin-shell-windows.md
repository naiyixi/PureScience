# Windows 也有 shell 了：`shell` 从「exit 127 的具名缺口」变成 cmd.exe 上的真实字节数（2026-12-09）

对应排期 W1 · #29（最小工具集）。上一档 `docs/evidence/2026-12-08-builtin-tool-set.md` §四 ① 自己具名留下的
缺口是：「`shell` 在 Windows 上用不了，运行器 `spawn('/bin/sh', …)`，spec 只断言那个具名失败」。
本单元把这一格补掉：Windows 上走 `%ComSpec%`（cmd.exe），并让工具描述说出它跑的是哪个 shell。

## 一 缺陷形状（修前）

`src/main/agent-runtime/sandbox.ts` 的 `planSandbox` 对 `win32` 返回 `kind: 'none'`（没有 fence，这是对的），
但 `createSandboxedShellRunner` 把「没有 fence」和「没有 shell」混成了一件事：

```ts
const args = plan.kind === 'none' ? ['-lc', command] : [...(plan.args ?? []), '/bin/sh', '-lc', command]
const child = spawn(plan.file ?? '/bin/sh', args, …)   // ← Windows 上也 spawn '/bin/sh'
```

`/bin/sh` 在 Windows runner 上不存在 ⇒ 每一条命令都回来 `exit 127`。上一轮在 spec 里对 `win32` 断言这个
具名失败（`/^exit (127|1|2)/`）而不是写成通过，这一轮把它修掉。

第二个缺陷在同一处：shell 工具的叙述是「Run a shell command in the workspace root」，没有说是什么 shell。
在 Windows 上模型会照着 POSIX 写（`rm -rf`、`wc`），花一个回合并得到一条看不懂的错误。

## 二 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/sandbox.ts` | 新增 `SandboxShell { file, args, verbatim? }`；`SandboxPlan` 增加 `shell`；`win32` 走 `%ComSpec%`（`options.windowsComspec ?? process.env.ComSpec ?? 'cmd.exe'`）+ `['/d','/s','/c']` + `verbatim: true`；`disabled` 分支也带 shell（「关掉 fence」不等于「关掉 shell」）；运行器改为「拿 plan 选的 shell 跑」，fence 存在时仍是 `fence … /bin/sh -lc cmd` |
| `src/main/agent-runtime/tools.ts` | `WorkspaceToolOptions.shellLabel`；`shell` 的描述在接线了具名 shell 时写 `(the shell is …)` |
| `src/main/agent-runtime/assemble.ts` | 把 `sandbox.shell.file` 作为 `shellLabel` 传给工具层 —— 描述与真实执行同一个来源，不会各说各的 |
| `src/main/agent-runtime/sandbox.test.ts` | ① win32 计划断言 `shell` 形状（file/args/verbatim）且 `plan.file` 仍为空；② `disabled` 时 shell 仍在；③ 默认取 `%ComSpec%`；④ 非 Windows `plan.shell` 为空；⑤ **全平台**的接线用例：把一个 `#!/bin/sh` 探针当成 comspec，断言它收到 `argc=4 /d /s /c <command>`；⑥ `describe.skipIf(win32)` 真机三条（echo、`exit /b 3`、`%~zI` 报 36） |
| `src/main/agent-runtime/tools.test.ts` | 具名 shell 时描述里带那个路径；未接线时描述保持原样 |
| `e2e/certification/builtin-agent-tool-turn.spec.ts` | 回合 6 的命平台化：`win32` 用 `for %I in (agent-note.csv) do @echo %~zI`，其他用 `wc -c < agent-note.csv`；**两个平台都断言 `exit 0` + 真实字节数 + 行不带的 `Failed`**（原来的 win32 具名失败分支删掉） |

## 三 读数（本机现取，macOS）

```
[builtin-tool] shell result to the model: "exit 0\nstdout:\n36"
[builtin-tool] shell row: purebio · shell
✓  1 e2e/certification/builtin-agent-tool-turn.spec.ts:234:5 › a built-in turn writes a real file through its own tool, and the minimal tool set acts on it (19.5s)
1 passed (20.0s)
```

| 项 | 读数 |
| --- | --- |
| 该 spec（macOS，六回合） | `1 passed (20.0s)`；回合 6 `exit 0` / `stdout: 36`，行 `purebio · shell` 不带 `Failed` |
| `src/main/agent-runtime` | 19 files / **169 passed** / 3 skipped（三条 win32 真机用例在 macOS 上按设计跳过） |
| 契约 pin（`renderer-contract-catalog` / `renderer-surface-inventory` / `application-command-composition`） | 3 files / **16 passed** |
| 双 typecheck | node **0** / web **0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| lint | 六个改动文件 `eslint --no-cache` **0 problem** |
| `build:e2e` | ✓ built in 22.78s |

### 复跑（本机现取，2026-12-09 04:15 CST，同一棵树 `d3765a13b`）

```
[builtin-tool] first row detail: … wrote 36 bytes to agent-note.csv
[builtin-tool] failed row: purebio · read Failed
[builtin-tool] edited bytes=36 equals="true"
[builtin-tool] search result to the model: agent-note.csv:3: treated,3
[builtin-tool] list result to the model: agent-note.csv\t36
[builtin-tool] shell result to the model: "exit 0\nstdout:\n36"
[builtin-tool] shell row: purebio · shell
  1 passed (22.8s)
```

### 变异证据（证明断言活着，不是摆设）

| 变异 | 结果 |
| --- | --- |
| 运行器里 `plan.kind === 'none'` 分支硬回 `/bin/sh`（即修前的行为） | `sandbox.test.ts` **1 failed / 13 passed / 3 skipped**，红的正是接线用例（探针没收到 `/d /s /c`） |
| win32 计划的 `args: ['/d','/s','/c']` 改成 `['-lc']` | **2 failed**（win32 计划形状、接线用例）；还原后 14 passed / 3 skipped |

### Windows 车道的第一份读数（`defbf4af6`，`Windows Full Test` run `48121219833` 分片 8/8）

```
Tests  2 failed | 2475 passed | 37 skipped (2514)
  FAIL  scripts/ci/classify-pr-changes.test.ts > covers every production source file with an explicit Windows runtime signal
        AssertionError: expected [ 'src/main/agent-runtime/sandbox.ts' ] to deeply equal []
  FAIL  src/main/agent-runtime/sandbox.test.ts > the runner runs what the plan chose > passes the command …
        Error: spawn EFTYPE
```

**本单元要的那条读数过了**：`cmd.exe, for real` 三条真机用例在 Windows runner 上全绿 ——
`echo hello-windows` 退出 0、`exit /b 3` 回报 3（不是 127）、`%~zI` 对 36 字节文件报 `36`。
即 `shell` 在 Windows 上真的执行了，且与磁盘字节数一致。

两条红都是本笔自己带出来的，不是产品缺陷：

1. `sandbox.ts` 现在含 `'win32'` 字面量 ⇒ 仓里的变更分类器要求这类文件登记进 `windows_sensitive`
   （`scripts/ci/change-impact.json`）。已登记——副作用是以后改这个文件会带起 Windows e2e 车道，这正是想要的。
2. 接线用例的探针是 `#!/bin/sh` 脚本，Windows 不能 exec（`spawn EFTYPE`）。该用例改为 POSIX 专用
   （`skipIf(process.platform === 'win32')`），Windows 侧由上面三条真机用例承担同样的证明。

修后本机复跑：`classify-pr-changes` + `sandbox` = 55 passed / 3 skipped；`check-ci-integrity` +
`ci-integrity-workflow` = 41 passed。

## 四 边界（具名）

1. **Windows 上没有 fence，只有 shell**：`kind: 'none'` 不变，`description` 逐字写
   `no process sandbox on win32: the command runs through <comspec>, and the permission gate is the only fence`。
   这一格不是「Windows 也有沙箱」，是「Windows 至少能执行」。真正的 fence（AppContainer / Job Object 之类）不在本单元。
2. **Windows 上六回合 spec 的 shell 回合已经拿到真机读数**（2026-12-08T18:32Z，`d3765a13b`）：

   `Nightly` run `48122907204`，head `d3765a13b2de2e3f8184843ab204bc7c2a8a987d`，
   `build / Build windows-x64`（job `147695356396`）= **success**；预热三份归档（`sha256 ok`）；P0 逐字：

   ```
     18 skipped
     142 passed (1.2h)
   electron P0 reading: passed
   ```

   第 6 回合在 Windows 上逐字（`%~zI` 走 `cmd.exe /d /s /c`）：

   ```
   [builtin-tool] list result to the model: agent-note.csv	36
   [builtin-tool] shell result to the model: "exit 0\nstdout:\n36"
   [builtin-tool] shell row: purebio · shell
   ```

   ⇒ **exit 0，读到的字节数与磁盘一致（36），不是 127、也不是空**。同一 head 的 `Windows Full Test`
   （run `48122906821`）**8/8 分片 success**，`defbf4af6` 上那两条红（windows_sensitive 未登记、POSIX 探针
   EFTYPE）在 `d3765a13b` 已修掉。这是 **1/1 份**读数，Windows 闸门要 3 份才满足，本单元不声称闸门状态变化。
   同一 run 的 `Build macos-x64`（job `147695356665`）红在 `Install dependencies`，注释逐字
   `The hosted runner lost communication with the server…`、日志 API 回 `BlobNotFound`（正文取不到）⇒
   按 runner 基础设施掉线定性，不据此改代码；`macos-arm64` 同一步骤 success，其 P0 读数本单元写入时未出。
3. **`verbatim: true` 只对 cmd.exe 的引号语义负责**：node 默认会把参数里的 `"` 转义成 `\"`，cmd 不认；
   `windowsVerbatimArguments` 让命令按原样进命令行。代价是调用方不能再依赖 node 的自动加引号——这是 cmd 的语义，
   不是本模块的疏忽。
4. **PowerShell 不自动兜底**：`%ComSpec%` 一定是 cmd.exe；`powershell -Command` 只是备选形态，没有接。
   如果将来要在 Windows 上跑 PS 语法，需要另一条明确的入口，而不是猜。
5. **`fetch` 仍不存在**（见上一档 §四③），`verify` / `undo` / `repo_map` 仍无真窗口读数。
6. 提供方仍是桩：本档证明的是应用侧调度 / 回喂 / 渲染 + shell 真的在目标平台上执行。

## 五 复跑命令

```bash
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web
npx vitest run src/main/agent-runtime
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=list
```
