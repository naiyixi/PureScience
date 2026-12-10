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

## 仍然缺的那一格（不许当成已验）

**没有真窗口验证**：以上是单测与类型检查。真实链路（起应用 → 用 hermes 或 deepseek-harness 跑一轮写文件的对话 →
产物页出现 N 条、`kind` 为 `workspace-adopted`、定级仍显示未验证）尚未跑。这一步需要构建 e2e 并起真窗口，
下一条就做；在那之前这条只能算「代码接通、未实测」。

另外两条设计上的必守事项，写在这里防止后来者踩：

- 回收来的文件**不是**已验证产物：定级/审查规则一条不改，界面该说「未验证」就说；
- 预算截断必须出现在报告里，否则「只捡了 50 个」会被读成「只有 50 个」。
