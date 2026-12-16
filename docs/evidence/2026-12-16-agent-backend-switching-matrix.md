# 内建运行时与外部后端互切矩阵（2026-12-16，真窗口读数）

对应能力台账 N10 的缺口：`docs/known-limitations.json` 里 N10 的 note 写着「与四个外部后端互切的矩阵仍未测」。
本轮在真窗口里把**互切**这条路径跑通了三家（OpenCode / CodeBuddy / 内置运行时），逐家核对请求真的到了
哪个后端、落盘会话记的是哪一家；claude-code 与 codex 这一轮还没有读数（边界见 §四）。

## 一 读数怎么取的

`e2e/certification/agent-backend-switching.spec.ts`（新，`npx playwright test e2e/certification/agent-backend-switching.spec.ts --workers=1`，
本机 **1 passed / 1.4 m**）。流程全部走 UI 与点击，不用 IPC 捷径切换框架（只有「切内置运行时的当前 provider」
与「读落盘会话」两处走 bridge）：

1. 打开应用、完成 onboarding，配好假的 OpenCode 二进制 → 建项目 → 发一轮带唯一标记的 prompt → 读假 agent
   复述的 `Routed servers:`，并从 `sessions.loadAll()` 按标记过滤出 `agentFrameworkId`。
2. Settings → Agent → **Re-detect** 找到假的 CodeBuddy 二进制 → 点 CodeBuddy 卡片 → 确认框 **Switch**。
3. 建第二个项目 → 发 CodeBuddy 标记的 prompt → 请求经 codebuddy 框架到达假 agent，落盘归属 `codebuddy`。
4. 在 Settings → Agent 里把当前 provider 指向本地 OpenAI 兼容 SSE 桩（一条 content 帧 + stop + usage + `[DONE]`），
   点内置运行时卡片打开（Off → On），关闭设置后**重启应用** → 新项目发一轮 → 回复 `Measured answer.`，
   落盘归属 `builtin`。
5. Settings → Agent 点 OpenCode 卡片（会先把内置运行时关掉，再弹一次 Switch 确认）→ 新项目再发一轮 →
   请求再次经 OpenCode 到达假 agent，落盘归属 `opencode`。
6. 最后一趟把四轮的 `agentFrameworkId` 一起对账（每条标记只许一条记录，值就是它自己那一家）。

## 二 现取读数（逐字）

```
[backend-switch] opencode: Routed servers: purescience_annotations,purescience_artifacts,purescience_chemistry,purescience_context_summary,purescience_endpoints,purescience_figure,purescience_goal,purescience_host_query,purescience_knowledge,purescience_memory,purescience_notebook,purescience_pdf,purescience_plan,purescience_routine,purescience_skills
[backend-switch] codebuddy: Routed servers: purescience_annotations,purescience_artifacts,purescience_chemistry,purescience_context_summary,purescience_endpoints,purescience_figure,purescience_goal,purescience_host_query,purescience_knowledge,purescience_memory,purescience_notebook,purescience_pdf,purescience_plan,purescience_routine,purescience_skills
[backend-switch] builtin preference stored=true
[backend-switch] opencode again: Routed servers: purescience_annotations,purescience_artifacts,purescience_chemistry,purescience_context_summary,purescience_endpoints,purescience_figure,purescience_goal,purescience_host_query,purescience_knowledge,purescience_memory,purescience_notebook,purescience_pdf,purescience_plan,purescience_routine,purescience_skills
[backend-switch] matrix: {"opencodeBaseline":["opencode"],"codebuddy":["codebuddy"],"builtin":["builtin"],"opencodeAgain":["opencode"]}
[backend-switch] inventory: ["cmxq0ez1h0000jq7mteiulomf:e2e-session-68374-1:List the routed MCP servers. (opencode baseline):opencode","cmxq0fa7u0002jq7m68o418mg:e2e-session-68777-1:List the routed MCP servers. (codebuddy turn):codebuddy","cmxq0fq680000jq6urn5a7q3o:e2e-session-69564-1:Answer briefly so the usage line has a count to ...:builtin","cmxq0fvus0002jq6upsa4xdwz:e2e-session-69813-1:List the routed MCP servers. (opencode again):opencode"]
```

四轮各自独占一个项目（`Backend switch baseline` / `Backend switch codebuddy` / `Built-in switch turn` /
`Backend switch opencode again`），`inventory` 的四个 projectId 互不相同；每条的 `agentFrameworkId` 与它
当轮点中的卡片一致。OpenCode 与 CodeBuddy 两轮各收到同一份 15 个 MCP 服务器路由；内置回合的真实回复
来自本地 SSE 桩（不是假 agent 的固定答复），说明请求确实走了内置运行时的 provider 路径。

## 三 这轮顺手修掉的两处（否则这条路径跑不起来）

1. **内置运行时关着时卡片不可点（产品缺陷）**：`AgentFrameworkCard` 只让 `ready` 的卡可点/可读作 radio，
   而内置卡的 `ready` 就是 `builtinAgent.enabled`；GeneralPanel 里的旧开关已删 ⇒ 内置运行时从 Off 状态
   **在界面上没有任何办法打开**。本轮把「可选」与「就绪」解耦（`selectable` 属性，内置卡恒 `selectable: true`），
   Off 时仍可点、`aria-checked=false`、`aria-label="Use PureBio-agent (built-in)"`；`AgentFrameworkCard.render.test.tsx`
   加了一例（not-ready 但 selectable 的卡仍可点、可被读作 radio），该文件 **22 passed**。
2. **夹具的会话 id 跨进程碰撞**：假 agent 每个进程的 `nextSessionId` 从 1 起，一轮里会起多个假 agent 进程
   （不同后端各一个、重启后又一次），而应用把 agent 回话的 sessionId 当作自己的会话文档 id ⇒ 第二个进程又
   发出 `e2e-session-1`，把前一份文档覆盖（修复前实测 `loadAll()` 只剩 2 条、标题被新 prompt 覆盖）。夹具加
   opt-in 环境变量 `PURESCIENCE_E2E_UNIQUE_SESSION_IDS=1`（默认不加前缀，读字面量 `e2e-session-1` 的既有 spec
   不受影响），该 spec 打开它后四条文档各自独立。另加 `PURESCIENCE_E2E_FAKE_CODEBUDDY=1`（多放假二进制）
   与 `PURESCIENCE_E2E_FRAMEWORK_OVERRIDE=0`（关套件级 `PURESCIENCE_AGENT_FRAMEWORK=opencode` 覆盖，否则
   Settings 里选什么都不生效）。

## 四 边界与具名缺口

1. **claude-code 与 codex 还没有互切读数**：claude-code 的 spawn 走 `claude-agent-acp` 适配器（不是
   `claude` 本体）、codex 走 `codex-acp` + 原生 codex 两件套且 ready 以一次真 ACP `initialize` 冒烟为准；
   现有假 agent 是单一 ACP 二进制，冒充不了这两条启动链。N10 台账保持「未变」还是收窄，等这两家补上再定。
2. **夹具是假后端，不是真 CLI**：这三轮证明的是「切换后请求被路由到新框架、落盘归属正确、切回来不回归」，
   不证明各家真实 CLI 自己的行为（真 CLI 的协议形状另有 N6 工具面矩阵与既有 ACP 读数覆盖）。
3. **内置回合用的是本地 SSE 桩**，不是真实模型厂商；`builtin-agent-usage.spec.ts` 那条读数仍是用量口径的来源。
4. **只在 macOS 本机读到**；Windows/Linux 的 P0 套件没有这条 spec。
