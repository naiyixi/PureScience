# 关窗时那三条回声：读不到就保持原状态，别再让它们变成 pageerror

日期：2026-12-07（执行器，本轮）
相关文件：`src/renderer/src/stores/session-job-store.ts`、`src/renderer/src/stores/specialist-store.ts`、
`src/renderer/src/pages/workspace/handoff-lifecycle-source.ts`（+ 三份用例）

## 1 读数（现取，`gh api .../actions/jobs/146293458868/logs`）

`Nightly` run **47714923240** 的 `build / Build windows-x64`（job **146293458868**）里，P0 那一格的结算是
**`failed`**（`1 failed`，`131 passed (47.2m)`）。失败的不是某条产品断言，而是夹具的失败门在
`ElectronAppHarness.dispose` 处抛出（`storage-migration.spec.ts:37`）：

```
AggregateError: Renderer emitted errors during Electron E2E.
  at fixtures/renderer-failure-gate.ts:38
  at ElectronAppHarness.dispose (e2e/fixtures/electron-app.ts:781)

Error: [renderer pageerror] Error invoking remote method 'specialist:get-handoff-events':
       Error: Application caller lease registry is disposed.
Error: [renderer pageerror] Error invoking remote method 'compute:jobs:list':
       Error: No handler registered for 'compute:jobs:list'
Error: [renderer pageerror] Error invoking remote method 'specialist:list':
       Error: No handler registered for 'specialist:list'
```

三条消息各自点名了通道 ⇒ 只可能由渲染层对这三个通道的 `invoke` 产生。窗口开始关闭时主进程按顺序
撤掉调用方租约与 IPC 处理器，而渲染层最后一次读还在飞，拒绝没有接收方 ⇒ 未处理 rejection ⇒
`pageerror` ⇒ 门判红。这一趟失败的两处（`00:18:14` 与 `00:19:49`）都发生在 `dispose` 结算时，
且失败的测试体本身没有断言失败。

## 2 三处调用的形状（全树唯一）

| 通道 | 调用点 | 形状 |
| --- | --- | --- |
| `compute:jobs:list` | `components/RemoteJobBadge.tsx:37` → `stores/session-job-store.ts` `hydrate` | `void hydrate(sessionId)`，`hydrate` 内 `await` 裸跑 |
| `specialist:list` | `pages/workspace/WorkspacePage.tsx:971` → `stores/specialist-store.ts` `load` | `void loadSpecialists()`，`load` 内 `await` 裸跑 |
| `specialist:get-handoff-events` | `pages/workspace/useHandoffLifecycleEvents.ts:17` → `handoff-lifecycle-source.ts` `load` | `void source.load(sessionId)`，`load` 内 `await` 裸跑 |

三处都是**观测性读取**：答不上来时应保持原状态，不该把「主进程没回答」变成要上屏的错误。同一形状
此前已修过一次（`notebook-env:status` 的 `void initEnv()`，见计划档 §二百一十七 §三）——这次补的是同族的
最后三处。

## 3 修法

在三个读的边界吸收拒绝，并保持可重试的状态：

- `hydrate`：读失败即 return，`isLoaded` 仍为 `false`、`hydratedSessionId` 仍为空 ⇒ 下一次挂载会重读；
- `specialist.load`：读失败即 return，`items` 保持 `[]`、`isLoaded` 仍为 `false` ⇒ 下一次挂载/目录变更会重读；
- `IpcHandoffLifecycleClient.load`：读失败即 return，已合并的快照原样保留（投影是只读的，不因一次读不到而清空）。

**不改门**：门继续对窗口存活期的任何 pageerror 判红；这里修的是「产品不该产生未处理 rejection」，
不是「门不该看见它」。两条判据因此仍然可分辨：真断链（处理器缺失但窗口还活着）会被门抓到；
关窗回声不再出现。

## 4 判据（本机现取）

| 环 | 读数 |
| --- | --- |
| 三个用例文件 | **3 files / 20 passed**（新增 3 例） |
| 变异（把三个实现退回原样、只留新用例） | **3 failed / 17 passed** —— 三条断言真的在守这件事 |
| `eslint --no-cache`（六个改动文件） | **0 error / 0 warning** |
| `typecheck:node` / `typecheck:web` | 见提交时的读数（本文件随后补记） |
| 本机 e2e：`playwright test e2e/certification/storage-migration.spec.ts` | **3 passed (47.2s)** —— 修复前就是绿的，**macOS 上复现不出这条 Windows 回声**（如实记：本机不是这条红的复现环境） |

## 5 边界

1. 本机（macOS）复现不出：同一份 spec 在修复前跑 **3 passed**，说明这是时序/平台相关的关窗回声
   （Windows runner 上关闭更慢）。因此「修好」的唯一判据是下一次 Windows P0 的 `pageerror` 计数为 0。
2. 只修了门点名的三个通道；渲染层还有别的 `void` 读（如 `notebook:state` 一族），若下一趟 Windows P0
   再点名，按同一形状补，不预先改动未观测到的通道。
3. 不把门改成「关窗后不判红」：那会让真正的关窗期缺陷（例如本该完成的持久化冲刷）一起失声。
