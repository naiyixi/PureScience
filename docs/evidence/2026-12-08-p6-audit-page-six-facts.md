# P6 / N14：审计一页纸的六项（2026-12-08）

判据（台账）：**导出的单页含六项且与真会话一致**。

## 体检先说清：之前是 4/6，不是"没测"

| 项 | 改之前 | 改之后 |
| --- | --- | --- |
| 谁 | ✅ 签名人 + session id/project | ✅ 同一行给出 |
| 何时 | ✅ `exportedAt` + 审计时刻 | ✅ |
| 产物哈希 | ✅ 逐文件"声明 vs 实际" | ✅ |
| 跑了什么 | ⚠️ 只有 `toolReadings` 摘要，一页纸没写 | ✅ 写进第 4 条（消息数 + 工具调用数／"没有工具调用"） |
| 哪个模型 | ❌ 清单里没有 | ✅ 会话文档 `agentModel` → 清单 `origin.model` |
| 审批 | ❌ 清单里没有 | ✅ 计划审批 `runtimeContext.plan.approval` → 清单 `origin.planApproval` |

## 改了什么

1. `src/shared/session-package.ts`：清单新增可选段
   ```ts
   origin?: { model?: string; planApproval?: 'pending' | 'approved' | 'rejected' }
   ```
   注释里写明：这一段的缺席是"没记"，不是"没问题"。
2. `src/main/session-package/export.ts`：`origin` 只在有内容时写入——空段会被读者当成"这半边没问题"。
3. `src/main/session-package/service.ts`：从**会话文档**取
   `loaded.session.agentModel` 与 `loaded.session.runtimeContext.plan.approval`，不从消息里再猜一遍。
4. `scripts/verify-session-package.mjs`：一页纸新增 `## The six questions`，六条一行一条；包没带的事实
   写 `not recorded`，并且第 6 条明说"tool-permission 决定与 Notebook 运行风险回执本包未携带"。

## 单元/脚本测试

```
npx vitest run src/main/session-package scripts/verify-session-package.test.ts
 Test Files  18 passed (18)
      Tests  156 passed (156)
```

新增用例：
- 导出：`origin` 有内容时进清单；`origin: {}` 时整段不出现；
- 校验器：带 `origin` 的一页纸六条齐全（含 `3. **Which model** — claude-sonnet-4.5.`、
  `6. **Approvals** — plan approval: approved;`）；老包（无 `origin`）两行都是 `not recorded`
  且含 `not carried by this package`。

## 真窗口 + 真包的读数

`e2e/certification/session-package-round-trip.spec.ts`（43.4s，绿）在真窗口从 UI 导出包，然后**用子进程
跑文档里的独立校验器**（`node scripts/verify-session-package.mjs <包> --markdown`），把一页纸打出来：

```
## The six questions

1. **Who** — totota; session `e2e-session-1` in project `cmxec0mff0000jq155gnpxogs`.
2. **When** — exported 2026-12-08T06:42:30.114Z, audited 2026-12-08T06:42:40.653Z.
3. **Which model** — e2e-model.
4. **What ran** — 2 messages carried, no tool calls in this session.
5. **Production hashes** — 4 files declared below, each with the digest the manifest names.
6. **Approvals** — plan approval: not recorded; tool-permission decisions and Notebook run-risk receipts are not carried by this package.
```

- 第 3 条是**真会话里的真值**（这条 lane 的 agent 记的是 `e2e-model`），不是写死的字符串；
- 第 6 条这个会话确实没有计划，所以如实 `not recorded`，同时点名"另外两类审批本包不带"；
- `Record vs bytes: **intact**`、`Authorship: **valid** — totota (key b94a19ac…)` 同页给出。

## 这份证据**不**证明的事

- **tool-permission 决定**与 **Notebook 运行风险回执（`NotebookRunRiskReceipt`）没有进包**：它们分别存放在
  工具调用过程与 `run.json` 里，导出路径读不到。一页纸第 6 条明确写出这一点，没有含糊。要补它们是下一件
  独立的事（要往 `session-package` 加端口并把 notebook 运行读进来），不在本轮声称完成。
- 计划审批 `approved/rejected` 的渲染由**单测**证明（构造清单），不是在这个 lane 的真会话上看到的——
  这个会话没有计划。真会话上看到的只有 `not recorded` 这一支。
