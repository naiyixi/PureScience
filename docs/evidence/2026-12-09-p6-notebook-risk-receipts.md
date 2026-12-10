# P6 第 6 问的另一半：Notebook 风险回执随包走 —— 2026-12-09

审计一页纸的第 6 问原来只回答「计划审批」，后面跟一句「tool-permission decisions and Notebook run-risk
receipts are not carried by this package」。这一轮把 **Notebook 风险回执**接进包里，并让校验器把
「判定 / 规则版本 / 代码摘要 / 命中条数」逐条印出来。

## 一、改了什么（端口 + 读出 + 页面）

| 层 | 文件 | 变化 |
| --- | --- | --- |
| 清单类型 | `src/shared/session-package.ts` | 新增 `SessionPackageNotebookRisk`（`runId / verdict / ruleSetVersion / codeHash / hitCount`）与 `SessionPackageApprovals`；`manifest.approvals` 可选，缺席即「没带」 |
| 打包 | `src/main/session-package/export.ts` | 接受 `approvals`，`notebookRisk` 为空时整段不写（免得出现一个空壳断言） |
| 计算 | `src/main/session-package/service.ts` | 新端口 `readNotebookRiskReceipts`，只留四项可核对字段；**证据原文（`hits[].excerpts`）不随包走** |
| 读取 | `src/main/session-package/notebook-risk.ts`（新） | `createNotebookRiskReader`：经 `NotebookRunRepository`（run.json 的唯一写入方）读，回执在仓储层已再校验，格式非法即丢弃；坏掉的 `run.json` **不让整个导出失败**，这一半按缺席处理 |
| 装配 | `src/main/ipc.ts` | `readNotebookRiskReceipts: createNotebookRiskReader({ storageRoot: resolveDataRoot(), projectName: … })` |
| 页面 | `scripts/verify-session-package.mjs` | 第 6 问三种状态都说清楚：`plan approval: …; tool-permission decisions are not carried…; Notebook run-risk receipts: …` |

为什么只带摘要：包里已经有会话正文与产物，再塞代码片段既超预算，又把「判定依据」变成又一份要接收方核对的
原文。摘要足够回答「这次运行被审过没有、按哪套规则版本、代码哪一版」。

## 二、读数

### 1. 单元 + 真实文件（`vitest`，152 passed）

```
npx vitest run src/main/session-package
→ Test Files 18 passed (18)   Tests 152 passed (152)
```

其中 `notebook-risk.test.ts` 四条，全部对着**真实 run.json**（临时目录、真实 `NotebookRunRepository`）：

| 用例 | 断言 |
| --- | --- |
| 读出应用写的回执、没审过的运行仍列在结果里 | `rows` 2 条，`rows[0].riskReview.verdict='review'`、`rows[1].riskReview` 缺席 |
| 项目或记录不存在 | 返回 `[]`，不猜 |
| 格式非法的回执 | 被丢弃（`riskReview` 缺席），不当作「没风险」 |
| **端到端**：导出真包 → 起子进程跑 `scripts/verify-session-package.mjs --markdown` | 第 6 问原文 = `Notebook run-risk receipts: \`run-1\`: review (rules 2026.11.1, code cccccccccccc…, 1 hit(s))`，且整份报告里**不出现** `requests.get`（证据原文没随包走） |
| 计划审批三种终态（`approved` / `pending` / 没有计划） | 页面分别印 `plan approval: approved;` / `pending;` / `not recorded;`，模型行印 `deepseek-chat` |

`service.test.ts` 另加两条：回执四项进 `manifest.approvals.notebookRisk`、清单 JSON 里不含 `requests.get`；
只有无回执的运行时不写 `approvals` 段。

### 2. 真窗口（`session-package-round-trip.spec.ts`，1 passed 14.5s）

```
✓ a session package can be produced from the UI and read back (14.5s)

[p6] audit page, six questions:
3. **Which model** — e2e-model.
6. **Approvals** — plan approval: not recorded; tool-permission decisions are not carried by this package;
   Notebook run-risk receipts: not carried by this package.
```

这一格要说清楚：**该 spec 的会话没跑过 Notebook，所以回执是「not carried」**——这是新写的第 6 问在
没有回执时的正确说法，不是「已带」。带审计回执的真包读数在上表第 4 行（真实 run.json → 真包 → 真校验器）。

## 三、仍然没带的两项（不改口径）

| 项 | 状态 | 为什么 |
| --- | --- | --- |
| 工具权限决定（tool-permission decisions） | ⛔ 未带 | 会话文档里没有「某次工具调用被谁批准/拒绝」的落盘记录；要带就得先加一条写入端口，属新功能，不在 P6 的原判据里 |
| 计划审批（plan approval） | ✅ 通路有读数（非窗口） | `manifest.origin.planApproval` 已在（`df5bb0809`）。本轮补了三种终态的真读数：同一段「真实会话文档 → 真包 → 真校验器」链路，`approved` / `pending` / 无计划分别印出 `plan approval: approved;` / `pending;` / `not recorded;`，模型行同时印出 `deepseek-chat`。**没有**做的部分说清楚：一个「先在窗口里点批准、再导出」的 spec 尚未写，所以审批 UI 本身不在这份读数里 |

## 四、门禁

```
npx tsc --noEmit -p tsconfig.node.json --composite false   → node=0
npx tsc --noEmit -p tsconfig.web.json  --composite false   → web=0
npx vitest run src/main/session-package                     → 152 passed
npm run build:e2e                                           → build=0
npx playwright test e2e/certification/session-package-round-trip.spec.ts → 1 passed (14.5s)
```

一次踩坑记录：`ipc.ts` 的 `createNotebookRiskReader` 导入漏了，`tsc` 立刻红（`TS2304`），而 `build:e2e`
用的是 esbuild、不查名字，**构建绿了但应用启动即 `ReferenceError`**，spec 于是「窗口 30s 没开」。
以后判断「改的装配有没有生效」，看的是 spec 打开窗口这一步，不是构建退出码。

## 五、第 4 问：「跑了什么」不再是一句次数

原先第 4 问印的是 `N tool calls recorded` —— 收到包的人知道跑了几次，不知道跑了**什么**。现在页面读的是
包内 `evidence/tool-calls.json` 的**字节**（不是清单自述），按工具名聚合：

```
4. **What ran** — 4 messages carried, 1 tool call: `write_file` 1×.
```

口径与取舍：

| 情形 | 页面上的话 |
| --- | --- |
| 有读数 | `N tool calls: \`web_search\` 2× (1.1 MB returned, slowest 1.9s); \`bash\` 1× (1 KB returned, slowest 0.3s)` |
| 工具多于 6 个 | 前 6 个按次数排序，其余折成 `+N more`（完整清单在包里那份 JSON） |
| 这次真的没调工具 | `no tool calls in this session` |
| 这一版导出器没采这段 | `not collected by this exporter` |
| 清单说「有」但包里没有 / 解析不了 | `declared but unreadable (file-missing / not-json / no-rows)` |

五种情形分开写，是因为它们是五件不同的事：把最后两种合成一句「没工具调用」，等于把「采不到」说成「没发生」。

读数：

```
npx vitest run scripts/verify-session-package.test.ts scripts/main/session-package
→ Test Files 19 passed (19)   Tests 166 passed (166)
  新增 3 条：逐工具聚合 + `+N more` 折叠 + 三种缺席互不冒充

npx playwright test e2e/certification/session-package-round-trip.spec.ts
→ ✓ 1 passed (1.1m)
  [p6] 4. **What ran** — 4 messages carried, 1 tool call: `write_file` 1×.
```

真窗口这一条怎么造出来的：该 spec 里同一个会话**多跑一轮**会调用工具的消息（夹具开关
`PURESCIENCE_E2E_FAILED_TOOL=1`，与 `failed-tool-row.spec.ts` 同一个假 `write_file`），再导出。
所以第 4 问那一行是「真的有一次工具调用」的读数，不是为了对断言而写死的一句。

## 六、P6 六项收口后的账

| 六项 | 状态 | 读数出处 |
| --- | --- | --- |
| 谁 / 何时 / 产物哈希 | ✅ | 真窗口 |
| 哪个模型 | ✅ | 真窗口（`e2e-model`） |
| 跑了什么 | ✅ | 真窗口（`1 tool call: write_file 1×`）+ 单测覆盖五种情形 |
| 计划审批 | ✅ | 链路级三终态 + 真窗口 `not recorded` |
| Notebook 风险回执 | ✅ | 真 run.json → 真包 → 真校验器 |
| 工具权限决定 | ⛔ 带不了 | 全仓只有运行时钩子回执（`path-guard-hook.ts` 的 `permissionDecision`），没有按会话落盘的记录；要带需先加写入端口，属新功能 |
