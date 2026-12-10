# 会话归属与用量记名：真实读数的一半（2026-12-10）

## 用户报的现象

「用 PureBio（内置运行时）跑，Usage 却显示 Claude Code。」

## 读到的实情（三级）

| 层 | 谁在记 | 实测结论 |
| --- | --- | --- |
| 会话目录 `catalog.agentFrameworkId` | 主进程落盘的会话文件 | **已经是 `builtin`**（e2e 真窗口：`persisted framework ids: ["builtin"]`） |
| Runtime Segment `frameworkId` / `agentName` | `synchronizeSessionGraph` 在发送时建 | `listCatalog` 不含 Segment（目录层）；`loadAll` 里也读不到 `agentName` |
| 用量脚注 | 读 Segment，不读会话 | 代码里 Segment 的 `frameworkId` 类型是 `AgentFrameworkId`，**该联合按设计不含 `builtin`** |

关键反证：把 `labelRuntimeOwner` 的调用改成 `if (false && …)` 重新构建后，会话目录**仍然是 `builtin`**。
也就是说会话标签本来就不是错的，用户看到的名字来自别处 —— 我原先的假设（新会话被写成 `claude-code`）被读数否掉。

## 这一版实际改了什么

1. `AcpRuntimeEvent` 增加 `frameworkId` / `backendId` / `agentName`；内置分支的 `stop` 事件带上
   `builtin` / `builtin` / `PureBio-agent`。
2. `session-store` 新增 `labelRuntimeOwner(sessionId, frameworkId, backendId, agentName)`：
   只改身份字段，不碰 `status` / `interrupted`（单测钉住）；并把最新一个 Runtime Segment 标上后端与名字。
3. 用量脚注优先显示 `agentName`（内置运行时没有可查的框架 id），有框架 id 时照旧用框架显示名与图标。
4. e2e `workspace-adoption.spec.ts` 增加第四条断言：会话目录里落盘的归属必须是 `builtin`。

## 读数

```
$ npx vitest run src/renderer/src/stores/session-store.test.ts src/renderer/src/pages/workspace/WorkspaceMessageItem
Tests  143 passed (143)

$ npx playwright test e2e/certification/workspace-adoption.spec.ts
[adoption] artifact rows for adopted-report.csv: 1
[adoption] persisted framework ids: ["builtin"]
  ✓ 1 … (19.7s)   spec=0
```

类型：`tsc -p tsconfig.web.json` / `tsc -p tsconfig.node.json` 均 0 错误。

## 没做成的那一格（不许当成已修）

**Segment 上的 `agentName` 落不了盘**：写了一条「`loadAll` 里必须出现 `PureBio-agent`」的断言，
在当前构建上**红**（`segment agent names: []`），改完再跑**还是红**。两次都红说明问题不在我改的那一行：

- 可能一：`stop` 事件里的新字段没到达渲染层的处理函数（这条路径的事件可能不是由 `workspace-events`
  处理的，或另有规范化把未知字段丢掉）；
- 可能二：Segment 在持久化时被 `synchronizeSessionGraph` 重新算了一遍，我改的那份被覆盖。

两种都要单独定位（各需一次真窗口读数），所以这条断言已从 spec 中撤掉 —— 留着一条永远红的断言等于
把「没验证」伪装成「已覆盖」。

## 结论

- 会话级归属：**已达标**（真窗口读数）。
- 用量脚注显示：**改了一半**（代码 + 单测在，真窗口没有绿读数；用户抱怨的那一处是否因此变好，未证明）。
- 下一步：先定位 `stop` 事件在渲染层的实际入口，或确认 Segment 是否被重建覆盖；定位后再补一条能红的断言。
