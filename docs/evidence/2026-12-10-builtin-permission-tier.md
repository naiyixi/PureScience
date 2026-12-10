# 内置运行时的权限档位：`ask` 不再等于 `full-access`（N8 审批半）

日期：2026-12-10 · 隔离树 `/tmp/ps-exec-1210`（基于 `origin/main` `0a109076d`，提交时 rebase 到 `d2a7afaa4`）

## 一 缺口（改动前现取）

`src/main/acp/runtime-composition.ts:425` 是生产路径**唯一**构造内置工作区闸门的地方，它传的是
`createScopedWorkspaceGate(cwd)` —— 只判路径。于是：

- 会话在 composer 里选的档位（`permissionProfile.selectedProfile`）在内置回合里**是装饰**：`ask` 与
  `full-access` 行为完全相同，`write` / `shell` / `fetch` 都不弹卡；
- `src/main/agent-runtime/gate.ts` 里那套完整的三档 + `ApprovalRequester` **没有任何生产调用方**；
- 判据：`grep -n "createScopedWorkspaceGate\|approvals" src/main/acp/runtime-composition.ts` 在改动前只命中
  那一行裸调用。

## 二 改法（一份实现，两个入口）

| 文件 | 内容 |
| --- | --- |
| `src/main/acp/builtin-runtime-routing.ts` | 新增 `permissionTierFor(profile)`（full→`full-access`、auto→`auto-edit`、缺省/未知→`ask`）、`describeBuiltinApproval`、`TOOL_KIND_FOR_CAPABILITY`；`createScopedWorkspaceGate(root, { tier, approvals })` 改成**包一层 tier 闸门**：路径围栏保留（绝对路径先译成相对路径，越界即拒且不弹卡），能力判定/授权/审批全部委托 `createWorkspaceGate` |
| `src/main/acp/runtime.ts` | `builtinTurn` 输入新增 `permissionTier` + `requestApproval`；档位在**每次 prompt 现读**会话快照（改档下一轮生效）；审批走 `requestAppApproval` → 与 ACP provider 同一张卡、同一张 pending 表、同一套取消 |
| `src/main/acp/runtime-composition.ts` | 生产门改成 `createScopedWorkspaceGate(cwd, { tier: permissionTier, approvals })`；拒绝理由具名 |
| `src/main/acp/permission-broker.ts` / `permission-context.ts` | `requestAppApproval` 增可选 `toolKind`，卡片的图标与标题走 provider 同一套词汇 |
| `src/main/acp/builtin-runtime-routing.test.ts` | 新增 7 例：档位映射、`ask` 写前必问且拒则拒、读不问、`auto-edit` 写不问而 shell 必问、`full-access` 从不问、越界不问直接拒、未分类工具不问直接拒 |
| `e2e/certification/builtin-agent-permission.spec.ts`（新） | 真窗口：默认 `ask` 档发 `write` → 卡片上屏 → Deny → 文件不存在且模型收到具名理由 → 第二轮 Approve → 文件字节落盘 → `read` 不问 |

## 三 真机读数（`npx playwright test e2e/certification/builtin-agent-permission.spec.ts --workers=1`）

**1 passed (28.2s)**，日志逐字：

```
[permission] card on screen: Edit files? File change Edit files? json { "tool": "write", "path": "agent-note.csv",
             "arguments": { "path": "agent-note.csv", "content": "sample,value\nalpha,1\nbeta,2\n" } } Allow once Deny
[permission] denied result to the model: [permission] "write" was not authorized — the user declined "write" (write); nothing was run
[permission] file after deny: exists=false
[permission] approved write: bytes=28 equals="true"
[permission] approved result to the model: wrote 28 bytes to agent-note.csv
[permission] read result to the model: sample,value
alpha,1
beta,2
```

四条读数各自证明的东西：

1. **卡片真的上屏**，并且写着它要动的东西（`agent-note.csv` 与调用参数），不是一个泛化的「允许吗」；
2. **拒绝就是拒绝**：模型收到的是具名理由而不是空串（空串会被模型读成「成功了」），并且**文件不存在**；
3. **放行真的执行**：28 字节逐字节相等，模型收到的结果与磁盘一致；
4. **读不问**：`read` 没有走到 broker（`allow-primary` 计数为 0），即档位是「窄」不是「无门」。

## 四 同轮回归（真窗口，`--workers=1`）

| spec | 结果 |
| --- | --- |
| `builtin-agent-tool-turn.spec.ts` | passed（10 回合：write/edit/shell/search/list/fetch/verify/undo） |
| `builtin-agent-image-generation.spec.ts` | passed（`generate_image` 按 write 归类） |
| `builtin-agent-compaction.spec.ts` | passed（只读工具，默认 `ask` 下不问） |

前两条在本轮里显式经应用自己的设置通道 `setDefaultPermissionProfile({ profile: 'full' })` 切成
`full-access` —— 它们测的是工具本身，不是审批；弹卡那条由新 spec 在默认档上取证。

## 五 门禁（本机现取）

| 环 | 读数 |
| --- | --- |
| `typecheck:node` | exit 0（需 `NODE_OPTIONS=--max-old-space-size=8192`，默认 2 GB 堆会 OOM） |
| `typecheck:web` | exit 0 |
| `vitest run src/main/acp src/main/agent-runtime` | **119 files / 1763 passed / 3 skipped** |
| `eslint --no-cache`（9 个改动文件） | 0 error |
| `build:e2e` | exit 0（39.6s） |

## 六 仍然缺的（具名）

N8 的另一半 —— **计划审批（review-gated plan）** —— 仍未接线：`src/main/agent-runtime/plan-review.ts` 的
`PlanReviewBoard` 只有 `index.ts` 的导出，`grep PlanReviewBoard src/main` 无生产调用方，内置回合里也没有计划
面板。这一半保持 `partial`，不在本轮声称完成。
