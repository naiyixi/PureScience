# 工具表的每工具 token 归属：提案步所报总计 ÷ 该步调用数（2026-12-18）

日期：2026-12-18 · 对应台账 N36 · 代码在 `src/main/agent-runtime/{types,turn-loop}.ts`、
`src/main/acp/{builtin-turn-runner,runtime-snapshot-owner}.ts`、`src/shared/acp.ts`、
`src/renderer/src/pages/settings/{tool-usage-analytics,tool-usage-csv}.ts`、
`TokenUsagePanel.tsx`、`src/shared/session-persistence.ts`；真窗口 spec `e2e/certification/token-usage-exports.spec.ts`

## 一 缺口

N36 的 gap 原写着「每工具的 token 归属未做（provider 只按回合报总量）」。provider 的 usage 确实按
**请求**报，不是按调用报；但内置运行时每个模型步收一次 usage（`turn-loop` 每步 `stream` 一次），
所以「提案该调用的那一步所报总计 ÷ 该步提案的调用数」是一个可派生的**归属值** —— 不是给每个调用
编一个不存在的测量。没有这一步的用量报告时，字段缺省、界面打 `—`，绝不写 0。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/types.ts` | `tool-started` 事件新增 `stepCalls`（该模型步提案了几个调用） |
| `src/main/agent-runtime/turn-loop.ts` | 发出 `stepCalls: calls.length`；每步开头 `turn-started` |
| `src/main/acp/builtin-turn-runner.ts` | 记下当前步 usage（`turn-started` 清零，避免不报用量的步继承上一步数字）；`tool-started` 带 `toolStepTokens`（`inputTokens` / `outputTokens` / 可选 `cacheTokens` + `stepCalls`），两半缺一即不发 |
| `src/main/acp/runtime-snapshot-owner.ts` | `appendEvent` 逐字段重建事件时保留 `toolStepTokens` —— **首跑真窗口红在这里**：字段被剪掉，导出 CSV 的 token 列全空 |
| `src/shared/acp.ts` | 新类型 `AcpToolStepTokens` + `sanitizeAcpToolStepTokens`（落盘回读再校验）；`AcpRuntimeEvent.toolStepTokens?` |
| `src/renderer/src/lib/acp/workspace-events.ts` → `session-store-run-activity-helpers.ts` → `session-store-persistence-owner.ts` → `shared/session-persistence.ts` | 事件字段一路带到 `ToolActivity.toolStepTokens`，合并/新建均保留，落盘 sanitize |
| `src/renderer/src/pages/settings/tool-usage-analytics.ts` | `ToolUsageRow.inputTokens?/outputTokens?`：每调用按 `stepCalls` 均摊、按行汇总后一次四舍五入；无任何步报告则该行两字段缺省 |
| `src/renderer/src/pages/settings/tool-usage-csv.ts` | 固定列在 `calls` 后插入 `input_tokens`、`output_tokens`（10 固定列 → 12） |
| `src/renderer/src/pages/settings/TokenUsagePanel.tsx` | 工具表 Calls 后新增两列（缺省打 `—`），表下归属说明 `data-slot="tool-usage-token-note"`（有调用才显示） |
| `src/renderer/src/i18n/*`（9 语） | 新键 `settings.toolUsageTokenNote`；zh 用「词元」，zh ≠ en |

测试：`builtin-turn-runner.test.ts` 新增 2 例（多调用步均摊、无/半份报告不发）、`turn-loop.test.ts` 新增 1 例
（`stepCalls` 2/2/1）、`tool-usage-analytics.test.ts` 新增 2 例（均摊与缺省）、`tool-usage-csv.test.ts` 改列数 10→12 + 新增 1 例、
`TokenUsagePanel.tools.render.test.tsx` 改导出断言 + 新增 1 例、`runtime-snapshot-owner.test.ts` 的 `Required<AcpRuntimeEvent>` 样本补字段。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

```
$ npx playwright test e2e/certification/token-usage-exports.spec.ts --reporter=line
 1 passed (13.5s)
[token-usage-export] model steps answered=3
[token-usage-export] tool csv: bom=true columns=42 rows=2
[token-usage-export] today csv columns=13 header=["calls_2026-12-18"]
[token-usage-export] model csv=[["probe-model","builtin","1","36","0","9","45"]]
[token-usage-export] daily csv lines=31 today=["2026-12-18","36","0","9","45","1","1","1","1","2"]
```

真窗口里探针每步报 `12/3`、每步只提一个工具（`stepCalls=1`），所以工具表 `write` / `read` 两行的
`input_tokens` / `output_tokens` 从磁盘读回就是 `12` / `3`，不是 0；月表 42 列（12 固定 + 30 个
`calls_<本地日>`），`Today` 13 列。首跑红在 `expect(writeCells?.[4]).toBe("12")` 收 `""` →
查出 `appendEvent` 把字段剪掉 → 补上后同一 spec 1 passed。

| 环 | 读数 |
| --- | --- |
| `vitest builtin-turn-runner + turn-loop + runtime.test.ts` | 494 passed（4 文件） |
| `vitest tool-usage-analytics` / `tool-usage-csv` / `TokenUsagePanel.tools.render` | 12 passed / 8 passed / 9 passed |
| `vitest src/renderer/src/i18n`（含 translation-quality） | 6 files / 62 passed |
| `vitest acp/renderer-contract/session-persistence/application-command-composition` 等 10 文件 | 217 passed |
| `tsc --noEmit` node / web（`--composite false`，8 GB 堆） | exit 0 / exit 0 |
| `eslint --no-cache` 改动 28 文件 | 0 errors |
| `npx electron-vite build` | BUILD_EXIT=0 |

## 四 边界

1. **归属值是派生的，不是逐调用计量**：provider 没有按调用报 usage；一个模型步提 N 个调用时每个调用拿
   `该步所报总计 ÷ N`（按行汇总后四舍五入一次），同一步的调用共享同一份总量。
2. **只在有步报告时给数字**：vendor 只报半份（有 input 无 output）或整步不报 → 该调用不归属、行打 `—`，不写 0。
3. **只覆盖内置运行时的模型步**：外部后端（claude-code/codex 等 ACP 会话）不经过 `builtin-turn-runner`，
   它们没有 `toolStepTokens`，工具表 token 列显示 `—`。
4. **N36 仍为 `partial`**：只覆盖活动已进入会话图的回合（老会话与不落活动的后端不进表）、模型表 CSV 不含
   未归属回合的汇总；这两条不变。
5. 主检出 `/Users/totota/purescience` 一字节未碰（会话在制）。
