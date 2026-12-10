# P0 工作区对账：把框架自己写的文件捡回产物账（2026-12-10）

## 为什么做

实测（`~/.purescience` 会话库 + `purescience.db` 联查）：

| 框架 | 会话 | 产物版本 | 带执行快照 | 工作区文件 |
| --- | --- | --- | --- | --- |
| claude-code | 247 | 1777 | 1276 | — |
| codebuddy | 5 | 14 | 14 | — |
| codex | 16 | 22 | 20 | — |
| opencode | 14 | 41 | 6 | 0 |
| hermes | 2 | **0** | 0 | **12,059** |
| deepseek-harness | 2（1257 条消息） | **0** | 0 | **39** |
| builtin（PureBio） | 2 | **0** | 0 | 1 |

应用只给**经过托管写入通道**的文件建版本。框架用自己的 shell / Write 工具写文件时，工作区里是真文件、账上空白 ——
用户看到的就是「什么也没做、不能审查、复现文件找不到」。

## 做了什么

1. **扫描器** `src/main/artifacts/workspace-reconciliation.ts`：按轮次时间窗挑文件；跳过 `.git/node_modules/.venv/dist/out/.purescience`；
   已登记路径去重；单文件/总量/数量/深度四道预算，超了就**截断并上报**（`truncated` + `skipped.overFileBudget`），不假装扫干净。
2. **登记**：`runtime-prompt-composition.ts` 在 `publishArtifact`（封账前）调用 `writeForActiveTurn`，
   走同一套 provenance 通道，`kind: 'workspace-adopted'`。
3. **可读性**：`kind` 联合类型扩展为 `'plan' | 'workspace-adopted'`，并随版本元数据落盘 —— 工具写的与回收来的读起来不一样。
4. **文件名压平**：产物账的 `assertSafeFilename` 拒绝 `report/summary.csv`（真实报错：
   `Invalid artifact filename: report/summary.csv`），所以子目录压平成 `report__summary.csv`；`relativePath` 保留原路径用于报告。

## 读数

```
$ npx vitest run src/main/artifacts/workspace-reconciliation.test.ts src/main/artifacts/repository.test.ts
Tests  63 passed (63)

$ npx vitest run src/main/artifacts src/main/acp
Tests  1906 passed (1906)

$ NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false
（无输出，0 错误）
```

钉住的行为：窗口内文件被捡、窗口外不捡、相对路径进报告、`node_modules/.git` 不扫、已登记不重复、
预算截断要上报、超大文件跳过、超总量停止、`image/png` 不当文本、压平后的名字能落盘（`kind: 'workspace-adopted'` 实测可写）。

## 真窗口读数（2026-12-10 补上）

第一版只接在 ACP 的 `publishArtifact` 上，真窗口一跑就露馅：文件确实被 `shell` 写进了会话工作区（28 字节，
在测试进程里读回来比对过），**产物页 0 行**。原因不是扫描器，是**内置运行时根本不进 ACP 的 prompt 工作流**，
它从不开产物轮，所以 `publishArtifact` 从来不会被调用 —— 这也解释了内置会话 2 个、产物 0 条。

补法：`runtime.ts` 的内置分支自己开产物轮（`artifactTurns.open`）、跑完先对账再 `finalize`、再推 `artifact` 事件；
对账逻辑抽成 `src/main/acp/workspace-adoption.ts`，ACP 与内置两条路径共用一份。

```
$ npx playwright test e2e/certification/workspace-adoption.spec.ts
[adoption] cwd=/var/folders/…/workspaces/317e77c5-… bytes=28
[adoption] artifact rows for adopted-report.csv: 1
  ✓  1 … › a file the runtime wrote with its own shell is adopted into the artifact account, once (1.1m)
spec=0
```

三格都成立：①文件真在工作区（字节比对）②界面出现该文件的一行产物（此前一行都没有）③只有一行（工具写与回收不重复登记）。

## 仍然缺的两格（写明白）

- `kind: 'workspace-adopted'` 目前**没有在界面上显示**：它落在版本元数据里（单测验证），产物页读起来与工具写的版本
  一样。要显示它得动产物页与定级页的文案，属于产品口径，未擅自加。
- 只覆盖了内置运行时这一条真窗口路径；hermes / deepseek-harness 走 ACP 那条，逻辑同一份，但没有各自的真窗口读数。

另外两条设计上的必守事项，写在这里防止后来者踩：

- 回收来的文件**不是**已验证产物：定级/审查规则一条不改，界面该说「未验证」就说；
- 预算截断必须出现在报告里，否则「只捡了 50 个」会被读成「只有 50 个」。
