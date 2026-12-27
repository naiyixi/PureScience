# 收尾三件：reviewer 修正轮等待预算、慢行加机器读数、合并快照丢字的断言

日期：2026-12-27（CST，第二轮） · 范围：v3.2.6 之后，留在 main

接 `2026-12-27-transcript-live-channel-and-provider-naming.md` 的「未做 / 待验」逐条收口。

## ② reviewer 修正轮 refused 的硬化（等待预算 10 s → 30 s）

现场（同一档）：`[Auditor] correction turn complete` 03:26:34.436 → 10 s 后 `correction turn did not reach durable session storage; refusing stale re-review`（`polls:153, newMessages:0, timeoutMs:10000`）→ agent 消息 `message-1798342032453-46` 落盘于 03:27:12.453，**晚于轮次结束 28 s**；同一分钟的 `event loop stalled` 17.1 s（`loadAvg1m 62.28`）、`session save was slow` 7.6 s、`state snapshot build rate` 43 s 只构建 1 次。

- `src/main/reviewer/orchestrator.ts`：`DEFAULT_SESSION_REFRESH_TIMEOUT_MS` 10_000 → **30_000**（并导出给测试），注释写明这段读数与「健康机器上仍第一轮就返回」。
- 同文件：refusal 的 warn 行加 `...hostLoadFields()`（`freeMemMb`、`loadAvg1m`），以后这种拒绝能一眼分出「机器被压死」还是「我们自己慢」。
- 断言（`src/main/reviewer/orchestrator-correction-wait.test.ts`，假时钟）：同一场景下 `timeoutMs: 10_000` 得 `no-new-agent-message`（**钉住旧行为的漏判**）、`timeoutMs: DEFAULT_SESSION_REFRESH_TIMEOUT_MS` 得 `found`（`msg-3`）。

## ③ 慢读 / 慢存行加机器读数（可观测性，非缺陷修复）

`src/main/diagnostics/host-load.ts`（新）：`hostLoadFields()` → `{ freeMemMb }`（必有）+ `loadAvg1m`（平台给出有限值时）。
接到两处（`src/main/session-persistence/coordinator.ts`）：

- `session runtime context read was slow`（`heldSplitFields` 之后）
- `session save was slow`（`heldSplitFields` 之后）

理由：89.7 s 慢读那行已有 `heldMs 83946 / ownMs 5811 / attribution no-cpu-in-process`，能说「不是我们在跑」，但说不清「那是谁的 CPU」；同刻 `loadAvg1m 53–70`、`freeMem 71–215 MB`。

断言：`src/main/diagnostics/host-load.test.ts`（新，1 条形状断言）；`coordinator.test.ts` 的慢读用例补 `expect(typeof fields.freeMemMb).toBe('number')`（字段口径是 `toMatchObject`，加字段不破其它 4 处断言）。

## 合并快照丢字的直接断言（补上一档留下的「没有专门样例」）

`src/renderer/src/lib/acp/useWorkspaceAgentRuntime.first-output.render.test.tsx` 新增：

> `loses no text when a coalesced snapshot lists only the chunks at the overlap edges`

五块文字经 live 通道到达（`chunk-1..5`），随后渲染的快照按裁剪器的形状只列 `[chunk-1, chunk-5]`；断言转录内容为 `12345`。把订阅守卫强行 `if (true) return` 后同一用例失败（`expected … to match object { role: 'agent', content: '12345' }`，实际得 `15`），还原后通过。

## 读数

- `npx vitest run src/main/reviewer src/main/diagnostics` → 55 files / **564 passed**
- `npx vitest run src/main/session-persistence/coordinator.test.ts` → **123 passed**
- `npx vitest run src/renderer/src/lib/acp/useWorkspaceAgentRuntime.first-output.render.test.tsx src/main/reviewer/orchestrator-correction-wait.test.ts src/main/diagnostics/host-load.test.ts` → 3 files / **17 passed**
- `typecheck:node` / `typecheck:web` 无错误输出；改动文件 `npx eslint` 0 errors / 0 warnings

## CI（`00acca56b`）

| 工作流 | run | 结果 | 读数 |
| --- | --- | --- | --- |
| Windows Full Test | `52139380090` | success | 8 个 shard 全 success（整套单测在 Windows 上跑通） |
| Nightly | `52139380185` | attempt 5 success | 7 job 全 success：Resolve platform matrix、Verify（lint + typecheck + test + coverage + package 10 步）、Build macos-arm64、Build macos-x64、Build linux-x64、Build windows-x64、publish。attempt 1–3 的 Verify 与 attempt 4 的 Build macos-arm64 均为 `cancelled` + `steps=0` + `runner_name` 空（macOS 托管 runner 抢不到），靠 `gh run rerun --failed` 逐次补跑 |

本机补的同一组闸门：`npm run lint` 0 errors / 174 warnings（均为既有 prettier warning）；`typecheck:node` / `typecheck:web` 无错误输出。

## 仍未做

- ②b DeepSeek Harness `settleAfterQuiescence()` 不回 `session/prompt`：三次探针未复现，属第三方。
- 台账 7 条 partial（N8/N16/N25/N28/N30/N32/N36）：外部 / 产品决策阻塞。
- `macOS Upgrade Smoke` 的 arm64 job 与 `Scheduled Regression` 的 `Per-turn IPC growth`：macOS 托管 runner 抢不到机器（cancelled + steps=0），非代码。
