# 内置运行时两项：已批准 Plan 的续跑授权、内核产出没进产物账（2026-12-27）

两条都来自用户那次 6M0J 界面题的内置会话 `1a6b1d5d-e2f2-4cd6-b076-72b25d336a38`（`~/.purescience/sessions/cmvqz6o7h0000jtkkng66lo9z/`，`~/Library/Logs/PureScience/main.1.log`）。时间戳日志是 UTC，会话文件是 CST（+8）。

## 一、`interaction-mismatch`：授权挂在交互序号上，而它属于那个用户 prompt

### 现场

会话 `1a6b1d5d` 从 02:55:56Z 起就是内置运行时（不是中途切框架）。时间线：

| UTC | 事实（日志 / 会话文件原文） |
| --- | --- |
| 02:56:02Z | `builtin runtime source {"source":"downloaded","version":"3.2.4"}` |
| 02:57:21Z | `Session Plan generated` rev 1，`artifactVersionId 431164f3…` |
| 03:00:08Z | `Session Plan response accepted` rev 2，`source: "human-button"`, `decision: "approved"` |
| 03:00:12Z → 03:01:41Z | 5 次 `Session Plan step status updated`（rev 3…9）全部成功 |
| 03:01:58Z | 供应方 400，回合以 error 收尾 |
| 03:17:13Z → 03:19:20Z | 审查（Auditor）会话 `d90a9bba` 起、查了 6 次工具、结束 |
| 03:19:20Z | 审查把纠正消息经 `sendPrompt` 注入主会话（app 拥有的续跑，`suppressUserMessage`，带原 `promptMessageId` `message-…-37` — 该轮所有活动的 `promptMessageId` 都是它） |
| 03:19:52Z | 3 条 `update_step_status` 失败：`This interaction is not authorized to execute the active Plan. — plan command refused: interaction-mismatch`（活动 `rawInput` 分别是 `{title:"盐桥逐一实测",status:"completed"}`、`{title:"关键残基排序与前 5 榜单",status:"in_progress"}`） |
| 03:19:55Z | 模型自己再调 `generate_plan {decision:"approved"}` → `The user approved the plan (revision 9). 3 of 7 steps are complete.` |
| 03:21:28Z | `Session Plan response accepted` rev 9，`source: "agent-continuation"`（日志 `source` 原文），此后 rev 10…13 的 step 更新都成功 |

### 原因

`runtime-plan-composition.ts` 的 `updateStepStatus` 要求 `binding.interactionSequence === interaction.sequence`。执行绑定（`bindExecution`）记的是**批准那一刻的交互序号**；03:19:20Z 的审查纠正轮是一次新的 prompt 交互，在 `claimBuiltinInteraction` 里领到了**新序号**，于是同一个用户 prompt 下的后续回合被当成「未经授权的交互」。

### 改法

授权归**用户 prompt**，不归交互序号 —— 同 `promptMessageId` 的后续交互（app 拥有的续跑：审查纠正轮）沿用这份授权；换 prompt 仍需走 `planContinuation` 显式续跑路径（那条路径的逻辑一字未动）。

- `src/main/session-plan/session-plan-interaction-owner.ts`：`SessionPlanExecutionBinding` 增加可选 `promptMessageId`；`bindExecution` 写入它。
- `src/main/acp/runtime-plan-composition.ts`：`bindExecutionToCurrentInteraction`、按钮批准的 `authorization` 对象与两处 `bindExecution`（批准提交、`admit` 提交）都带上当时交互的 `promptMessageId`；`updateStepStatus` 的守卫改为
  `!interaction || (binding.interactionSequence !== interaction.sequence && !samePrompt)`，
  其中 `samePrompt = binding.promptMessageId !== undefined && interaction.kind === 'prompt' && interaction.promptMessageId === binding.promptMessageId`。
- `src/main/acp/runtime-session-plan.test.ts`：新增两条 —— 同 prompt 新序号可以更新步骤；不同 prompt 新序号仍 `interaction-mismatch`。既有的「换交互被拒」「批准绑定在授权交互上」断言分别更新为带 `promptMessageId` 的期望值（`executionBindingFor` 深等断言一处）。

### 读数

- `npx vitest run src/main/acp src/main/session-plan` → **107 files / 1670 passed**。
- `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → 通过（rc=0）。
- `eslint --fix` 上述文件 → 无输出（0 errors）。

## 二、内置运行时的产出没进产物账：只扫了空的 workspace cwd

### 现场

- `~/.purescience/workspaces/daf4e723-7f93-4a14-b502-52abe3ee6c0c/` **是空目录**。
- 同一会话 `run.json` 的字段把两个根分开写着：`workspaceCwd: $DATA/workspaces/daf4e723-…`、`dataRoot: $DATA/notebooks/cmvqz6o7h0000jtkkng66lo9z/1a6b1d5d-…/data`。
- `~/.purescience/notebooks/cmvqz6o7h0000jtkkng66lo9z/1a6b1d5d-…/data/` 里有 **13 个文件、7.8 MB**：`6M0J.pdb`、`interface_contacts_atomic_{3.5,4.0,4.5}A.csv`、`interface_contacts_atomic_all_upto4.5A.csv`、`interface_residue_pairs_4.5A.csv`、`interface_threshold_stats.csv`、`key_residues_scored.csv`、`processed_all_atoms.csv`、`processed_protein_atoms.csv`、`sasa_per_residue.csv`、`saltbridge_candidates_interchain.csv`、`saltbridge_intrachain_interface_residues.csv`。
- `session.artifacts` 只有 `plan-2ff8fb2e.json` 一条。`adoptWorkspaceOutputsForTurn` 只扫 `cwd`（= 空 workspace），所以这一轮在应用里读作「产物 0 条」。

### 改法

- `src/main/acp/workspace-adoption.ts`：`adoptWorkspaceOutputsForTurn` 增加可选 `alsoRoots`，逐个根扫描并把候选合并；每条登记后把校验和记进 `ownedByChecksum`，同一个内容出现在两个根时只登记一次（新增测试钉住）。规则不变：只登记真文件、按 sha256 去重、来源 `workspace-adopted`、`maxFiles/maxFileBytes/maxTotalBytes` 上限沿用。
- `src/main/acp/runtime.ts`（内置回合封账前那段）：`alsoRoots: [join(artifacts.dataRoot, 'notebooks', projectName, sessionId, 'data')]`，取 `this.artifactOptions?.dataRoot`（`AcpRuntimeOptions` 上没有 `dataRoot`，实测 typecheck 报 TS2339 → 改用已有的 `artifactOptions`）；`artifactOptions` 缺省时不传，行为与改前一致。
- 新增 `src/main/acp/workspace-adoption.test.ts`（3 条：额外根被收；两处同内容只收一次；额外根不存在不炸）。

### 读数

- `npx vitest run src/main/acp/workspace-adoption.test.ts` → 3 passed。
- 上面的 `107 files / 1670 passed` 已包含它。

## 仍未做（按事实留档）

- **内置会话转录文本被打碎**：该会话 4 条 agent 消息 content 是 `"I"`、`"Works"`、`", 194 obs), 2.45 Å, NAGs…"`、`"cknowledging: …"`（缺首字、断句）且只落了 8 个 `#assistant-N` 流里的一部分；同项目其它 6 个框架、以及别的内置会话（`01a2a2c0`、`01a2a31a` 等）文本完整。已排除：`openai-sse` 透传（逐字 push）、`appendAgentMessageChunk` 拼接（`current + content`）、`streamed-agent-text` 批处理（生产无调用方，死代码）。根因未定，需本地用 3.2.5 bundle 跑多工具 + 压缩回合复现。
- **`reviewer:orchestrator`「correction turn did not reach durable session storage; refusing stale re-review」**（03:26:44Z，`timeoutMs 10000, polls 153, newMessages 0`）。
- **`session runtime context read was slow {loadMs: 89735, attribution: "no-cpu-in-process"}`**（03:21:26Z，会话 `1a6b1d5d`）。
