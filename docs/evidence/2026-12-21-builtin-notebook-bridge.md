# 内置 PureBio-agent 接上会话笔记本：notebook MCP 桥 + 真窗口读数（2026-12-21）

## 起因（用户 3.2.2 实测：四智能体同题）

同一天 TF-X 题四个后端各跑一次，`builtin`（PureBio-agent）只调了 3 次工具（`repo_map`/`list`/`write`）直接写一稿 30 KB，
`hermes`/`deepseek-harness`/`codebuddy` 各调 `notebook_execute`/`repl_execute` 等 20–44 次并留下笔记本；用户看到
「PureBio-agent 跑的项目最差并且没有笔记本出现」。

结构原因：外部框架从 `session-capability-owner` 拿会话笔记本 MCP 服务器（stdio 或 HTTP），而内置运行时在进程内用
`createWorkspaceTools` 拼工具表——这张表里根本没有 notebook 工具，`runtime-composition.ts` 的 builtin 分支只传了
`gate`/`checkpoints`/`fetchUrl`/`verify`/`generateImage`/`plan`。所以内置回合永远不写 `<dataRoot>/notebooks/<projectName>/<sessionId>`。

## 改法

- **新 `src/main/acp/builtin-notebook-bridge.ts`**：以 stdio 拉起应用自己的 notebook MCP 服务器
  （`process.execPath` + `ELECTRON_RUN_AS_NODE=1`，args `[entryPath, --purescience-notebook-mcp]`，env 带
  `PURESCIENCE_NOTEBOOK_RPC_ENDPOINT/SOCKET_PATH/TOKEN/PROJECT_NAME/SESSION_ID/WORKSPACE_CWD`），用 MCP SDK `Client`
  `listTools` 后把白名单工具转成内置运行时的 `ToolSpec`：名字/描述（附 `Arguments (JSON schema): …`）/`requiredArguments`/
  超时（执行类 900s 或 600s，读类 120s）；`run` 调 `callTool`，文本拼接，图片只留 `[image/png: N base64 chars omitted]`
  占位，`isError` 抛 `AgentRuntimeError('tool', …)`。白名单 10 个：`notebook_execute / repl_execute / notebook_state /
  list_notebook_runtimes / notebook_bind_runtime / notebook_switch_runtime / notebook_restart / inspect_packages /
  manage_packages / manage_environments`（排除 `bash_execute`——与内置沙箱 `shell` 重复；排除 `notebook_shutdown`——
  不让一回合关掉用户还开着的内核）。turn 结束（生成器 `finally`）关闭子进程并 `release()` 本轮 RPC capability；
  失败只记 `builtin notebook bridge unavailable` 警告，不阻断 prompt。
- **`src/main/agent-runtime/assemble.ts`**：`PureBioAgentOptions.extraTools?: ToolSpec[]`，注册进同一个 `ToolRegistry`
  （同一道 gate）；有 `notebook_execute` 时系统提示追加一行「需要计算/统计/画图时用 notebook_execute 在真实内核执行，
  不要凭记忆给数值」；返回的 `tools` 含 extraTools。
- **`src/main/agent-runtime/gate.ts`**：`TOOL_CAPABILITIES` 为 12 个 notebook 工具逐一名名（执行类 `execute`、读类 `read`），
  不映射就默认拒绝的规则不变，权限卡片走现有 `requestApproval`。
- **`src/main/acp/runtime-composition.ts`**：builtinTurn 每回合用 `notebookRpcServer.issueSessionConnection(sessionId, projectName)`
  开 RPC 连接 → 桥；把 `bridge.tools` 作为 `extraTools` 传给 `createPureBioAgent`；若下载的运行时不认识 `extraTools`
  （`agent.registry.has('notebook_execute') === false`）打 `builtin runtime ignored extra tools` 警告。
- **`src/main/acp/runtime.ts`**：`builtinTurn` 入参新增 `projectName`（来自 `sessionRegistry` 快照），笔记本按
  `notebooks/<projectName>/<sessionId>` 落盘，与窗口笔记本面板读的是同一对键。

## 验证

- 新单测 `src/main/acp/builtin-notebook-bridge.test.ts`（真 SDK stdio MCP 客户端 ↔ `e2e/fixtures/fake-notebook-mcp-server.mjs`）：
  白名单过滤（`bash_execute` 不出现）、描述含 schema、`requiredArguments` 缺参拒绝、成功结果含 `stdout` 且图片只留占位、
  `isError` 变 `AgentRuntimeError`、关闭后命令失败会抛 `notebook MCP bridge failed`。**2 passed**。
- 相关单测：`assemble.test.ts` + `tools.test.ts` + `gate.test.ts` + `builtin-runtime-routing.test.ts` +
  `builtin-turn-runner.test.ts` + 桥 = **6 files / 96 passed**；`acp/runtime-composition-wiring.test.ts` +
  `runtime-base-composition.test.ts` + builtin 两件 = **4 files / 39 passed**（改 projectName 之前一刻跑的；改后
  `typecheck:node` rc=0、eslint 0 再复核）。
- 运行时可下载件重打：`node scripts/build-purebio-runtime.mjs` → v3.2.2 · **88,724 B · 14 modules · sha256
  `62af9673dc1520f9447d7d6eabf9e24f9de15a1937ab2b944fb028f14ecc0171`**（含 `extraTools` 支持）。
- **真窗口** `e2e/certification/builtin-agent-notebook-tool.spec.ts`（两条用例，共 **2 passed (1.9m)**）（stub OpenAI 流式提供者发出固定 `notebook_execute`
  调用，其余全是应用自己的代码）：`PURESCIENCE_RUNTIME_PACK_CACHE=~/.cache/purescience/runtime-pack-cache npx playwright
  test e2e/certification/builtin-agent-notebook-tool.spec.ts --workers=1 --reporter=line` → **1 passed (1.3m)**。读数：
  - 发给模型的工具名 23 个：`edit,fetch,generate_image,generate_plan,inspect_packages,list,list_notebook_runtimes,
    manage_environments,manage_packages,notebook_bind_runtime,notebook_execute,notebook_restart,notebook_state,
    notebook_switch_runtime,read,repl_execute,repo_map,search,shell,undo,update_step_status,verify,write`（无 `bash_execute`）。
  - 返回给模型的工具结果：`{"runId":"notebook-run-1797854892413-1","kernelKind":"python","status":"completed",
    "executionCount":1,"environment":"default-python","stdout":"2\n",…}`。
  - 窗口笔记本：`Open notebook` 按钮出现 → 点开 `notebook-cell` 首格文本
    `[0] python Run this cell 1 print(1 + 1) Protection level: Unprotected ▸ Hide output 2`。
  - 持久化：`notebook.state` 读回 `cells: 1`。
  - 首跑失败是测试自身的竞态（等到 `Open notebook` 就断言第二次请求，实际回合未结束，Received 1）；改成先等最终回复
    再读请求后通过，非产品回归。
- `typecheck:node` rc=0（0 error）；改动文件 eslint 0；`npm run build:e2e` rc=0。

### 权限 `ask` 档读数（同一 spec 第二条用例）

`setDefaultPermissionProfile({ profile: 'ask' })`，stub 先要 `print(1 + 1)` 再要 `print(6 * 7)`：

- 第一回合停在审批卡：`Run command? Command execution … { "tool": "notebook_execute", "arguments": { "code": "print(1 + 1)" } } Allow once Deny`；点 Deny。
- 模型收到的拒绝：`[permission] "notebook_execute" was not authorized — the user declined "notebook_execute" (execute); nothing was run`；「Open notebook」按钮计数 0（没留下笔记本）。
- 第二回合点 `allow-primary`：cell `[0] python 1 print(6 * 7) → 输出 42`。
- 即 `gate.ts` 的 notebook 执行类映射在真窗口生效：ask 档逐次弹卡、拒了不跑、批了真跑。

## 边界 / 尚未做（下一版发版事项）

- **已装 3.2.1 下载运行时的用户不会自动获得这个能力**：bundle 只支持 `extraTools` 才生效，代码会打
  `builtin runtime ignored extra tools`；发布下个版本时需要带上重打的 bundle（版本号随 package.json 走）并
  补「已装版本 → 新版本」的更新入口（目前 `resolvePureBioRuntime` 只按已安装的 manifest 解析，设置卡没有对
  已装用户显示更新键）。
- 权限档 `ask` 读数已补（见上）；`auto-edit` 档对执行类同样要弹卡，未单独跑。
- 未跑 `builtin-agent-tool-turn.spec.ts` 等既有内置真窗口全套（本轮只跑新 spec + 单测 + typecheck）。
