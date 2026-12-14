# 内置回合接上同一个 Session Plan：工具、接缝、权限门与接线（2026-12-14）

## 一 进轮时的状态（上一轮中断留下的半成品，先修再续）

隔离树 `/tmp/ps-exec-1212` 在 `c646978c0` 上有 6 个改动 + 1 个未跟踪文件（`src/main/acp/builtin-plan-seam.ts`），
`tsc -p tsconfig.node.json` **EXIT=2**，五条错误：

```text
src/main/acp/builtin-plan-seam.ts(33,7): TS6133: 'countOf' is declared but its value is never read.
src/main/acp/runtime-composition.ts(444,30): TS2339: Property 'apiKey' does not exist on type
  '{ url: string; model: string; key?: string | undefined; }'.
src/main/acp/runtime-composition.ts(457,23): TS2322: Type 'ToolCapability' is not assignable to type
  '"read" | "write" | "network" | "execute"'.
src/main/acp/runtime.ts(1237,15): TS6133: 'builtinInteraction' is declared but its value is never read.
src/main/acp/runtime.ts(1316,13): TS2304: Cannot find name 'builtinInteraction'.
```

第一条与第四条是死代码/作用域；第二条是**真回归**：`HEAD` 上那行是 `apiKey: *** ?? '',`，半成品把它改成了
`apiKey: ***,`（`target` 的类型只有 `key?: string`，没有 `apiKey`）—— 照原样提交会让任何内置回合都解析出
`undefined` 的键；第三条是 `describeBuiltinApproval` 的能力联合里还没有 `plan`。

## 二 这一单元交付的东西

| 文件 | 内容 |
| --- | --- |
| `src/main/agent-runtime/tools.ts` | `PlanToolSeam` / `PlanToolOutcome` / `PlanStepStatus`；两个工具 `generate_plan`（带内容 ⇒ 等人在计划卡里回话；只带 `decision` ⇒ 记一个明确裁决；两者同时出现即拒）与 `update_step_status`（按标题记账）；`optionalString` 助手（缺席与空串不是一回事） |
| `src/main/agent-runtime/gate.ts` | `ToolCapability` 增 `plan`；`generate_plan` / `update_step_status` 归到 `plan`；门在**文件围栏与审批经纪之前**放行，并写明理由（计划卡本身就是那次授权）；`ApprovalRequester.request` 的 `capability` 收窄成 `Exclude<ToolCapability,'plan'>`，所以「计划」这一档**不可能**再画一张权限卡 |
| `src/main/acp/builtin-plan-seam.ts`（新） | `createBuiltinPlanSeam`：`createPlanDocumentV1` 校验（与 ACP MCP 服务器同一个函数）→ `{operation,input}` → 把 `{projection,changed}` / 反馈消息 / 读不懂的形状翻成**一句话**；`PlanCommandError` → `AgentRuntimeError('tool')`，`detail` 里带 `code` |
| `src/main/acp/runtime.ts` | `builtinTurn` 的选项新增 `planCommand`；由运行时按 `(projectId, sessionId)` 绑定到 `sessionPlanWorkflow.call`；**只在 Plan 服务真的存在时**绑定（`planConfigured = base.planService !== undefined`，`options.plan` 单独存在不算）；绑定时该回合领一份 prompt interaction（计划服务的「人在回话」授权就是这个词汇，没有它 `generate_plan` 会卡在一张永远无法被接受的卡上），`finally` 里必释放 |
| `src/main/acp/runtime-composition.ts` | 把 `planCommand` 接成 `createBuiltinPlanSeam(...)` 并作为 `plan` 交给 `createPureBioAgent`；没有 Plan 服务时这个键**不出现** |
| `src/main/agent-runtime/assemble.ts` | `plan` 透传；系统提示里那句「多步任务先出计划」**只在有计划工具时**追加 —— 让模型去用一把它没有的工具有代价 |
| `src/main/acp/builtin-runtime-routing.ts` | `TOOL_KIND_FOR_CAPABILITY` 补 `plan: 'think'`（只为映射保持全序；计划档从不问经纪） |

## 三 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| 新增/改动的四个测试文件 | **4 files / 71 passed** |
| `src/main/agent-runtime` + `src/main/permission-grants` | **29 files / 426 passed / 3 skipped** |
| `src/main/acp`（含新接缝用例） | **101 files / 1593 passed** |
| 全量 `vitest run --maxWorkers=4` | **1619 files passed / 35 skipped（1654）**；**20132 passed / 243 skipped（20375）**，339.7 s |
| `tsc --noEmit -p tsconfig.node.json` | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| `eslint --no-cache` 11 个改动文件 | **0 error / 0 warning** |

新用例钉住的是判据本身，不是行数：

- 没有接缝时**不注册**两个计划工具；接了给 `generate_plan` 的等待预算 **30 分钟**（注册表默认 2 分钟会把「用户还在读计划」读成工具失败）；
- 带内容 ⇒ 交给服务、只回报服务给的裁决；只带 `decision` ⇒ 不重新提案；两者同时出现 / 都没有 / `task_summary` 为空 / `phases` 为空 ⇒ 四条各自具名拒绝；
- `update_step_status` 只接受四个状态，空 `notes` 不落一条空文本；
- 门在 `ask` 档对两个计划工具**放行且不问经纪**（记录 `source: 'tier'`）；
- 接缝把四种答复（批准 / 拒绝 / 仍在等 / 反馈）各翻成一句，读不懂的形状**明说读不懂**，不装扮成裁决；
- `createPlanDocumentV1` 在调用服务**之前**拒绝坏内容（实测 `call` 未被调用）；
- 系统提示里的计划政策**只随工具出现**（同一次运行里，有接缝那版含 `generate_plan`、无接缝那版不含）。

## 四 真窗口读数（同一天补上：`e2e/certification/builtin-agent-plan.spec.ts`，4 passed / 1.1 m）

上一节那四层判据全在单测里；这一节是同一个功能在真窗口里的读数。provider 是**桩**（没有厂商会按需吐出固定的
计划），除此之外每一段都是应用自己的代码：工具注册表 → Plan 服务 → 持久记录 → 投影事件 → 渲染层那张卡。

| 判据 | 读数（本机现取，逐字） |
| --- | --- |
| 工具真的在这个回合的工具表里 | `tools offered: read, write, edit, undo, list, repo_map, search, shell, verify, fetch, generate_image, generate_plan, update_step_status` |
| 计划卡上屏，且显示的是模型发来的那份 | `Plan ready for review … 1 phase · 1 delegation · 3 steps Open Dismiss Approve ● high confidence Respond to Plan` |
| 调用真的**停住**等回话 | 卡片可见后 3 s 内 provider 只收到 **1** 个请求（工具提前返回会立刻产生第二个） |
| 点 Approve 后模型读到什么 | `The user approved the plan (revision 2). 0 of 3 steps are complete. Start with the first unfinished step and record progress with update_step_status; nothing outside the plan may run.` |
| 同一回合继续执行（服务接受步骤记账） | `Recorded "in_progress" for step "Load the table and count rows per arm". 0 of 3 steps are complete.` |
| 回合收口后的界面 | 计划卡收起，出现 `button "Open plan, step 0 of 3, 1 running"`；会话里留下 `GENERATED · 1` 的 `plan-….json`（966 B） |
| 点 Dismiss（拒绝）后模型读到什么 | `The user rejected the plan. Do not execute it or any of its steps; wait for the user to say what to change, then propose a revised plan with generate_plan.` |
| 拒绝之后没有偷跑 | `update_step_status` 一次都没有被调用，`generate_plan` 只调用过 1 次 |
| 在计划卡里**打字**回话，模型读到什么 | `The user replied to the plan: "Split the third step into write-up and a median check.". That is feedback, not a decision: revise the plan and call generate_plan again, or, when the reply is an unambiguous verdict, call generate_plan with only decision "approve…` |
| 模型据此提出修订版，卡上屏的是修订那份 | `Plan ready for review Chart the difference and check it against the arms’ medians 1 phase · 1 delegation · 3 steps Open Dismiss Approve ● high confidence` |
| 批准修订版后模型读到什么 | `The user approved the plan (revision 3). 0 of 3 steps are complete. Start with the first unfinished step and record progress with update_step_status; nothing outside the plan may run.` |
| 打字回话是**一句明确的同意**时，模型只带 `decision` 记裁决 | `The user approved the plan (revision 2). 0 of 3 steps are complete. …`，且 `generate_plan` 带内容的调用**只有 1 次**（第二次只带 `decision: "approved"`，没有重新提案） |
| 记下裁决之后同一回合继续 | `Recorded "in_progress" for step "Load the table and count rows per arm". 0 of 3 steps are complete.`；卡收起，出现 `Open plan, step 0 of 3, 1 running` |

两处值得单独说：

1. **revision 是 2 而不是 1**：生成是计划产物的第 1 版，人的裁决本身写成了第 2 版。这条数字只有真服务会给出，
   桩给不了 —— 第一趟断言写死 `revision 1` 就是被这个读数纠正的（当场红，改的是断言不是产品）。
2. **步骤记账被接受**这件事比它看起来重：`updateStepStatus` 在服务侧要求「当前 interaction 绑定的正是已批准的那份
   计划产物版本」，所以它通过 ⇒ 批准真的把装配出来的这个回合绑到了那份计划上，而不是只在界面上换了个徽章。

## 五 第五例：计划跑完整份（同日补上，`5 passed / 1.4 m`）

前四例都停在一个步骤上。这一例让桩把三步一次跑到底（每一步都是 `completed`，服务本身的顺序约束让「跳步」不可能
发生），读的是「计划走完」这件事在三个地方各是什么样子：模型收到的句子、持久记录里的生命周期、窗口里还剩什么。

| 判据 | 读数（本机现取，逐字） |
| --- | --- |
| 三步各记一次，计数真的在爬 | `Recorded "completed" for step "Load the table and count rows per arm". 1 of 3 steps are complete.` → 第二步 `2 of 3 steps are complete.` → 第三步 `3 of 3 steps are complete.` |
| 服务接受了三次记账（不是桩自说自话） | `update_step_status` 调用计数 **3**；顺序是服务强制的，第一步未完成时第二步会被 `invalid-transition` 拒 |
| 持久记录的生命周期 | 经应用自己的桥 `api.acp.getPlanProjection(projectId, sessionId)` 读回：`lifecycle=completed`，`counts.completed=3` / `counts.steps=3`，`stepStates[SECOND_STEP].status = completed` |
| 窗口里的运行条 | 回合收口后 `Open plan, step …` 那个按钮**不存在**（`toHaveCount(0)`）—— 终态（`completed`/`blocked`/`rejected`）不挂运行条，`plan-progress.ts` 的既有口径 |
| 计划仍然读得到 | 输入框 `+` 菜单里的 `View plan` 条目读作 `View plan 3/3`；点开后的计划预览里三条步骤的状态名逐条是 `… status: completed` |

这张表里最要紧的是第三行：生命周期与计数来自**应用的持久记录**，不是桩的记账，也不是界面上的文案。第四条同样是
产品口径而不是巧合 —— `isPlanProgressVisible` 只对 `approved` / `in_progress` / `interrupted` 挂条，计划做完就把
条收掉，改由 `View plan` 承担“回头看”的入口（同一条 `plan-progress.ts` 注释写明）。

## 六 第六例：连提两轮修订（同日补上，`6 passed / 1.8 m`）

前几例每次只改一轮。这一例在**同一个回合里连提两条意见**，读两件事：第二轮修订会不会把第一轮那张卡替换掉（而不是
并排挂两张、或干脆不响应），以及批准时模型读到的那句 `revision N` 与持久记录里的 `revision` 是否同一个数。

| 判据 | 读数（本机现取，逐字） |
| --- | --- |
| 第一次意见后卡换成第一版修订 | `Plan ready for review Chart the difference and check it against the arms’ medians 1 phase · 1 delegation · 3 steps` |
| 同一张卡里再提一条意见，卡换成第二版修订 | `Plan ready for review Chart the difference, note the medians, and file the write-up on its own 1 phase · 1 delegation · 3 steps Open Dismiss Approve` |
| 两轮修订各自是一次真的提案 | `generate_plan` 带内容的调用 **3** 次（初版 + 两版修订），不是同一份改标题 |
| 批准第二版修订后模型读到什么 | `The user approved the plan (revision 4). 0 of 3 steps are complete. …` |
| 那句话里的 revision 与持久记录一致 | 经 `api.acp.getPlanProjection` 读回 `revision=4`、`lifecycle=approved`、`0/3 complete`；断言是「两者相等」，不是写死 4 |

**为什么不写死那个 4**：revision 是服务自己的计数（生成、裁决、再生成各占一版），写死等于把实现细节钉进判据；
断言「模型读到的那句话里的数与记录里的数相等」既证明了这句话不是桩编的，也不怕以后计数规则变化。这一例的 4 与
第三例的 3 之间差 1，正好是「第二次意见 + 第二次修订」这一段；具体怎么记属于服务的口径，这里只读、不解释成公式。

## 七 边界（具名，未做就是未做）

1. **两条被许可的分支现在都有读数**：打字回话要么被模型拿去做修订版（第三例），要么被它记成裁决（第四例，
   `generate_plan` 只带 `decision`）；连提两轮修订另有读数（第六例：卡被第二版修订替换、批准句的 revision 与记录相等）。
   仍未覆盖：修订之后的**拒绝**（第三版被 Dismiss 而不是批准）、以及「先拒绝、再被要求改一版」这条次序。
   另有一条**判据本身的口径**要写明：「这句话算不算一句明确的裁决」是**模型自己的判断**，服务侧只校验「有人的话在前」，
   不做语义判断 —— 所以第四例证明的是「这条支路能通、且不重新提案」，不是「服务能识别裁决」。
2. **桩的一处修正（读数是它逼出来的，不是产品改动）**：第一趟把「哪份计划被批准」按 `tool_call_id` 判，测试 1 当场红 ——
   日志显示批准那条工具消息**根本不带 `tool_call_id`**（`approval arrived for plan #1 (tool call id: )`），它由应用自己
   组装。改成按「本桩提过几份计划」判后三条全绿；同一处先前按 `approvals` 计数也错过（反馈路径上没人批准第一份，
   于是修订版的那次批准被当成第 1 次，测试 3 读到的是 `FINAL_APPROVED` 而不是 `FINAL_REVISED`）。
   ⇒ **判据只能是「桩自己知道的事实」，不能是应用会重写/缺省的字段**。
3. **真窗口读数只有 macOS 本机**：认证 spec 不进 `Nightly` / `Windows Full Test`（两车道都不跑 `e2e/certification`），
   所以这不是 Windows/CI 读数。
4. **「跑完整份」覆盖的是三步全 `completed` 这一条路**：`blocked` 与 `skipped` 的收尾、以及「做完之后再收到新的
   步骤记账」这两条已由 §八 补上读数（第七、八例）；仍未读的是「修订之后再被拒绝」与「先拒绝、再被要求改一版」这条次序。
5. **`PlanReviewBoard` 仍未接线**：它（工具调用级计划板）与这里接的 Session Plan 是两套东西；本轮接的是后者
   —— 与 ACP 路径同一张卡、同一份持久记录，没有新造表面。台账 N8 的措辞已按这个事实改写。

## 八 第七、八例：`blocked` / `skipped` 的收尾与「终态之后仍记账」（同日补上，`8 passed / 2.1 m`）

这两例补的是 §七 第 4 条点名没读的三件事，以及被它们逼出来的**一句假汇报**。

### 一 先修的那句话

`builtin-plan-seam.ts` 在步骤记账成功时一律回 `Recorded "<status>" for step "<title>".`。但服务在「重复记一条终态」时
返回的是 `{projection, changed: false}` 且**不 bump revision**（`plan-service.ts` 的 `sameTerminal` 分支）——原句会让
模型以为它刚改了计划。改成按 `changed` 分三支：`true` ⇒ `Recorded …`；`false` ⇒ `Nothing changed: step "…" is already
<status>.`；形状里没有这个字段 ⇒ `Recorded … The service did not say whether that was a change.`（第三种宁可说不知道，
也不把「没读到」说成「记上了」）。单测三条钉住三种形状。

### 二 第七例：一条步骤被阻塞之后

桩在批准后先记 `in_progress`、再记 `blocked`（`blocked` 只能从 `in_progress` 转移，服务的转移表如此），然后依次
尝试「把这条改成 completed」「开始下一步」「再记一次 blocked」。读数：

| 判据 | 读数（本机现取，逐字） |
| --- | --- |
| 阻塞被记下，且不计入完成数 | `Recorded "blocked" for step "Load the table and count rows per arm". 0 of 3 steps are complete.` |
| 想把阻塞的步骤改成 completed | `[tool] Invalid Plan step transition: "Load the table and count rows per arm" is blocked; the plan needs an explicit continuation authorized by the user before this step can change. — plan command refused: invalid-transition` |
| 想开始下一步 | `[tool] The Plan step dependencies are not satisfied: earlier steps in this delegation are not finished: "Load the table and count rows per arm"; start with "Load the table and count rows per arm" first. — plan command refused: dependency-not-satisfied` |
| 再记一次同一条 blocked（终态之后仍记账） | `Nothing changed: step "Load the table and count rows per arm" is already blocked. 0 of 3 steps are complete.` |
| 重复记账**没有**移动 revision | 阻塞生效时经 `api.acp.getPlanProjection` 读回 `revision=4`；整回合收口后再读仍是 `revision=4`（两次拒答与一次重复记账都没 bump） |
| 持久记录的生命周期与步骤状态 | `lifecycle=blocked`、`0/3 complete`、`stepStates` 第一条 `blocked`、后两条 `not_run` |
| `requiresExplicitContinuation` | **`false`** —— 见下面的口径说明 |
| 窗口 | 运行条 `Open plan, step …` **toHaveCount(0)**；`View plan` 条目读作 `View plan 0/3`；预览里三条 `aria-label` 逐字是 `… status: blocked`、`… status: not run`、`… status: not run`；记 blocked 时写的 notes `Arm B has no rows in the table.` 上卡 |

**`requiresExplicitContinuation` 为什么是 false**（这个名字容易被读反）：它的实现口径是「已批准 **且** 不是终态且没有活着的
interaction」（`plan-service.ts:614`）。被阻塞的计划里，剩余步骤投影成 `not_run`，`isPlanTerminalOutcome` 因此为真
⇒ 这是终态，运行时手里没有可续跑的东西。写 `true` 等于宣称「运行时可以自己接着跑」，那才是假的。

### 三 第八例：一条步骤被跳过之后

| 判据 | 读数（本机现取，逐字） |
| --- | --- |
| 跳过的记账句与计数 | `Recorded "skipped" for step "Compute the difference in means". 2 of 3 steps are complete.`（`skipped` 计入完成数，`isPlanComplete` 的口径） |
| 计划走完 | `lifecycle=completed`、`3/3 complete`、`stepStates[SECOND_STEP].status = skipped` |
| 窗口不把跳过说成完成 | 预览里 `… status: skipped` 与第一步 `… status: completed` 各自成立；`View plan` 条目 `3/3` |

### 四 边界

- 两例仍是 **macOS 本机真窗口**，不是 CI 读数（认证 spec 不进 `Nightly` / `Windows Full Test`）。
- 第七例的「重复记账」是**同一条终态**；把一条 `completed` 的步骤改回 `in_progress` 仍是 `invalid-transition`，那条
  只有服务侧单测（`plan-service.test.ts`）覆盖，本轮的窗口读数没有重读它。
- `notes` 只显示在 `blocked` / `skipped` 两种状态上（`PlanDocumentSurfaces.tsx` 的既有口径），这是渲染层的选择，
  本轮没有改动它，只在读数里确认了它按这个口径工作。

## 九 第九例：修订之后再被拒绝（同日补上，`9 passed / 2.4 m`）

§七 第 4 条点名「修订之后的拒绝」未读：前八例里，修订版**被批准**走过（第三、六例），被**拒绝**的只有**第一版**（第二例）。
这两条路径落到的不是同一个停住的调用 —— 第一版回话后被回答，修订版是**第二个** `generate_plan` 调用（`call-plan-2`）——
所以「拒绝」这件事要在第二份提案上再读一遍，不能由第一版代证。

### 一 判据与读数（本机现取，逐字）

| 判据 | 读数 |
| --- | --- |
| 修订版上卡且可被拒绝 | 修订卡（`REVISED_SUMMARY`）可见，`Dismiss` 按钮可见并点下 |
| 模型收到的裁决句 | `The user rejected the plan. Do not execute it or any of its steps; wait for the user to say what to change, then propose a revised plan with generate_plan.` |
| 这条裁决落在**第二份**提案上 | `toolResultFor(probe, 'call-plan-2')` 命中上句；`generate_plan` 带内容的调用 **2 次**（第一版、修订版） |
| 拒绝不执行任何步骤 | `probe.toolCalls()` 里 **没有** `update_step_status` |
| 持久记录 | `approval=rejected`、`lifecycle=rejected`、`0/3 complete` |
| 窗口 | 运行条 `Open plan, step …` **toHaveCount(0)**；修订卡上不再有 `Approve` |

### 二 为什么值得单独一例

`plan-service` 的拒绝路径不改步骤状态、只改裁决：如果它误落在第一份已答复的提案上，窗口会照样收掉运行条、
持久记录的 `0/3` 也照样成立 —— 只有「`call-plan-2` 的工具结果里有那句拒绝」与「`generate_plan` 带内容调用恰好 2 次」
这两条能把它区分开。本轮的断言就是钉住这两条。

### 三 边界

- 仍是 **macOS 本机真窗口**，不是 CI 读数。
- 「先拒后改」的次序（拒绝之后用户在后续回合要求改，模型再提一份新计划）原来未读，已由 §十 第十例补上。

## 十 第十例：被拒绝的一回合结束后，输入框必须能再发（同日补上）

### 一 缺陷与定因（真窗口取证）

现象：在窗口里 `Dismiss` 一份刚提出的计划之后，输入框的发送键**永久** disabled（117 秒无变化，之后也没有变）。

| 判据 | 读数（真窗口，逐字） |
| --- | --- |
| 主进程推了几个 `acp:state` 快照 | `pushCount: 4`（两个空 → 两个带 `prompt:["e2e-session-1"]`），**拒绝之后一个都没有** |
| 同一时刻的拉取路径 | `api.acp.getState()` → `promptInFlightSessionIds: []`、`promptInFlight: false` |
| 界面 | `runtimeInteraction:true`、`promptInFlight:["e2e-session-1"]`、`agentPromptInFlight:true`、`thinkingRow:true`、发送键 `disabled` |

根因在 `src/main/acp/runtime.ts` 的内置回合分支：`pushEvent({kind:'stop'})` 之后紧跟 `this.emitState()`，而释放 prompt
租约的 `sessionInteractions.release(builtinInteraction)` 在**它之后的 `finally`** 里 —— 最后一个快照仍把会话列在「在飞」，
此后再也没有任何快照。渲染层的发送门禁直接读这份列表（`WorkspacePage` 的 `activeSessionHasRuntimeInteraction`，
`canSendMessage` 里的一条），`session-store` 的 `agentPromptInFlight` 也由同一份列表派生 ⇒ 发送键与 `Thinking` 行一起卡死，
而主进程早就不认为在跑。上一轮猜的「`contentEditable=false`」是误判：编辑器一直可编辑。

### 二 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/acp/runtime.ts` | `emitState()` 从 `try` 里移到 `finally`，放在 `release(builtinInteraction)` **之后**（顺带覆盖「回合抛错」那条路径） |
| `src/main/acp/runtime.test.ts` | 新用例 *publishes the released prompt lease, so a finished turn leaves nothing in flight*：先断言本轮确实持有过租约（否则断言是空的），再断言**最后一个**快照 `promptInFlightSessionIds` 为空。修前 RED `expected [ 'builtin-lease' ] to deeply equal []`，修后 GREEN |

本机现取读数：

| 判据 | 读数 |
| --- | --- |
| `src/main/acp/runtime.test.ts` | **454 passed** |
| `src/main/acp` + `src/main/session-plan` + `src/main/agent-runtime` | **124 files / 1849 passed / 3 skipped** |
| 真窗口（第十例单跑，修后） | `pushCount: 5`，第 5 个快照 `prompt: []`、`agent: []`；门禁 `runtimeInteraction:false`、`promptInFlight:[]`、`agentPromptInFlight:null`、`thinkingRow:false`、`canSendMessage:true`；随后第二份计划提出 → 获批 → `update_step_status` 被接受 |

### 三 第十例：拒绝之后在下一回合换一份新计划，批准落在**新**那份上

| 判据 | 读数（本机现取） |
| --- | --- |
| 拒绝后发送键可用（先填草稿，再读门禁） | `toBeEnabled` 通过 |
| 新回合的提案是第二份 | `generate_plan` 带内容的调用 **2 次**；新卡摘要 `Compare the two arms and leave the write-up for later` 上屏 |
| 批准落在替换版上 | 模型收到 `The user approved the plan (revision 4)…`；`update_step_status` 结果含 ``Recorded "in_progress" for step "Load the table and count rows per arm"`` |
| 持久记录 | `approval=approved`、`lifecycle=interrupted`、`revision=5`、`0/3`（`interrupted` = 已批准但该回合已结束，没有活着的回合） |
| 窗口 | `Open plan, step 0 of 3` 可见 |

解读 `interrupted`：替换版被批准、第一步记成 `in_progress` 之后回合结束（探针没有继续跑步骤）；`in_progress` 会宣称还有回合在跑，
本例没有，所以记录的正确读法是 `interrupted`。

### 四 全文件跑红的那一格：不是产品，是 spec 的次序

修后第一次全文件跑 **9 passed / 1 failed (5.1 m)**：第十例在 `expect(send).toBeEnabled({ timeout: 60_000 })` 上红，
而同一用例单跑立刻通过。定因：

- `canSendMessage`（`WorkspacePage.tsx`）除了「没有在飞交互」还要求**草稿非空**：`(!docIsEmpty(draftDoc) || attachments.length > 0)`。
- 该用例把 `toBeEnabled` 放在 `composer.fill(REJECT_FOLLOW_UP_PROMPT)` **之前** ⇒ 空草稿天然 disabled，
  与回合有没有结束无关。单跑之所以绿，是那一趟的探针先 `fill` 再读门禁（读数里 `draft:"Drop the last step — just compare the tw"`）。
- 改法：**先填草稿，再读发送键**；注释写明「先 typing 才能把这条读成锁的读数，而不是草稿的读数」。第九例（修订版上拒绝）与第五例
  （计划跑完）的两处新断言原本就是先 `fill` 再读，未受影响。

### 五 第二次全文件红：`respondPlan` 抢在会话快照落盘之前（竞态 + `flushSessionPersistence`）

改完次序后再跑全文件：**9 passed / 1 failed (6.2 m)**，第十例红在批准句 `FINAL_APPROVED`；单跑却绿。
真窗口（`app-process.log`）给出主进程逐字拒绝：

```
PlanCommandError: The active Session Plan does not belong to the durable active Message Branch.
```

（`interaction-mismatch`，由 `assertVisibleToDurableBranch` 发出。）

| 判据 | 读数 |
| --- | --- |
| 单跑 | 1 passed（22 s） |
| `--repeat-each=3`（修前） | **2 failed / 1 passed** |
| `--repeat-each=6`（修前） | **5 failed / 1 passed** |
| 失败后数秒读持久记录（`DIAG-FAIL`） | 新回合的 prompt 消息**已经在**活跃分支上：`chain: [user:…-3, agent:…-2, user:…-1]`，`planOrigin = …-3` |

定因：渲染层的会话快照写入走 `createOrderedSessionPersistence`，有一个 **350 ms 合并窗口 + 串行队列**
（`LATEST_SAVE_COALESCE_MS = 350`），而主进程 `respondPlan` 的耐久分支检查读的是磁盘上的会话。
本地探针回得极快 ⇒ 点击 `Approve` 时最新快照还捏在渲染层手里，磁盘上还没有那颗挂计划的 prompt 消息。

修法：`src/renderer/src/pages/workspace/session-plan/respond-to-session-plan.ts` 在
`window.api.acp.respondPlan(request)` 之前 `await flushSessionPersistence()`；冲刷失败不吞响应（`try/catch` 后照发），
耐久判决仍归主进程。同目录 `respond-to-session-plan.test.ts` 新增 2 例（先 flush 后 respond 的次序；flush 拒了仍发响应），
文件 **7 passed**。

复测（重建 `out/` 后，2026-12-15 00:1x）：

| 判据 | 读数 |
| --- | --- |
| 第十例 `--repeat-each=3` | **3 passed（44.0 s）** |
| 全文件 `builtin-agent-plan.spec.ts`（10 例） | **10 passed（2.9 m）** |

### 六 边界

- 仍是 **macOS 本机真窗口**读数，认证 spec 不进 `Nightly` / `Windows Full Test`。
- 这次改动只修「租约释放后不发快照」这一条路径；`waiting-plan-approval` / `compacting` 等其它 `canSendMessage` 条件不属本轮。
- 租约的释放时机没有变（仍在回合收尾）；变的只是最后一个快照在释放**之后**才发。
