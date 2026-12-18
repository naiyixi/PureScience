# Hermes / DeepSeek Harness 会话里没有笔记本与执行记录（2026-12-18）

## 用户报的症状

在 3.2.1 里用不同框架跑同一道题：Hermes 与 DeepSeek Harness 两个会话看不到笔记本，也没有任何执行记录。

## 现场读数（用户机器 2026-12-17 的主日志 `~/Library/Logs/PureScience/main.log`）

- **Hermes**：`session capabilities built` 一行是

  ```
  {"framework":"hermes","role":"primary","transport":"none","count":0,"servers":"","groups":"5 core,0 deferred"}
  ```

  一个应用 MCP 服务都没有交给 Hermes，因此笔记本（`purescience_notebook`）与执行记录（笔记本运行记录）都不会出现。
  根因：`src/main/agent-framework/hermes.ts` 的 `acceptsStdioMcp`/`acceptsHttpMcp` 都是 `false`（initialize 回包没有
  `mcpCapabilities`，当时不敢开），`resolveMcpTransport` 因此返回 `none`。

- **DeepSeek Harness**：拿到 15 个服务（含 `purescience_notebook`），但每个连接都失败：

  ```
  [MCP] Failed to connect server "purescience_artifacts": SSE error: Non-200 status code (401)
  [MCP] Failed to connect server "purescience_notebook": SSE error: Non-200 status code (401)
  …（15 个全部 401）
  ```

  根因在该框架自带的 MCP 客户端（`deepseek-harness-acp@0.1.9`，`lib/mcp/client.js`）：
  1. URL 型服务一律用**旧版 SSE 客户端**（`SSEClientTransport`），而应用的本地 MCP 宿主只提供 Streamable HTTP；
  2. 它对 `headers` 的期望是对象，而 ACP 会话参数传的是 `{name, value}` 列表，`Authorization` 头没带上，于是 401；
  3. 它同时支持 `stdio` 型服务（ACP 的 `{name, command, args, env}` 形状）。

## 真模型探针读数（2026-12-18，本机安装的 `hermes acp` 1.0.2 与 `deepseek-harness-acp` 0.1.9）

探针：一个真实 tool（`echo_probe` → `PROBE_OK <text>`）的 MCP 服务 + 一个 ACP 客户端，
`initialize` → `session/new`（带 `mcpServers`）→ `session/prompt`（DeepSeek 真模型），自动应答权限请求。
脚本在 `~/.hermes/cache/scratch/ps-probe/`（本地探针，未入仓）。

- **Hermes + Streamable HTTP MCP**（服务端配置与产品同构：`{name, type:"http", url, headers:[{name:"authorization", value:"Bearer <token>"}]}`）：

  ```
  http.log: request HEAD /mcp → GET /mcp → POST /mcp (×4) → echo_probe called "hello"
  probe:    tool tool_call: mcp__editor_probe_http_be456093__echo_probe: hello (completed)
  agent 答复: PROBE_OK hello   （stopReason=end_turn，21.2s）
  ```

  结论：Hermes 的 ACP `session/new` 支持收 `mcpServers` 并通过带 Authorization 头的 Streamable HTTP 连上应用的
  本地宿主，工具真被模型调用。→ `acceptsHttpMcp: true`（`acceptsStdioMcp` 保持 `false`：没有子进程读数）。

  Hermes 给 ACP 来源的服务名带会话级前缀：`mcp__editor_<server>_<8-hex>__<tool>`。已在
  `resolveCanonicalMcpToolIdentity` 里加识别（只认解析得到的已配置服务，其它形状仍不解析），并加单测。
  否则权限身份/工具归属这条线上 Hermes 的 MCP 工具名对不上账本。

- **DeepSeek Harness + stdio MCP**（`{name, command:"/opt/homebrew/bin/node", args:[脚本], env:[…]}`）：

  ```
  stdio.log: started → connected → echo_probe called "hello"
  probe:     tool tool_call: echo_probe status=completed；答复 PROBE_OK hello（4.7s，stopReason=end_turn）
  ```

  结论：stdio 通道可用 → `acceptsStdioMcp: true`（已有）、`acceptsHttpMcp: false`（新改），让传输选择落到 stdio。

## 改了什么

- `src/main/agent-framework/hermes.ts`：`acceptsHttpMcp: true`，注释写明读数来源。
- `src/main/agent-framework/deepseek-harness.ts`：`acceptsHttpMcp: false`，注释写明 401 的原因与 stdio 读数。
- `src/main/agent-framework/app-mcp-names.ts`：`resolveCanonicalMcpToolIdentity` 识别 Hermes 的
  `mcp__editor_<server>_<hash>__<tool>` 形状。
- 同步单测：`hermes.test.ts`、`registry.test.ts`（两处钉 `acceptsHttpMcp`）、`app-mcp-names.test.ts`（新增 Hermes 形状用例）。

## 验证

- `npx vitest run src/main/agent-framework src/main/acp/mcp-transport-choice.test.ts src/main/acp/session-capability-owner.test.ts src/main/acp/permission-policy.test.ts`
  → 11 files / 348 tests passed。
- `npm run typecheck:node`（`NODE_OPTIONS=--max-old-space-size=6144`）→ rc=0；改动文件 `eslint` 无 error。

## 还没做到 / 边界

- 还没有在**带窗口的产品进程**里用一个真 Hermes / DeepSeek Harness 会话复测「笔记本出现 + 有执行记录」；
  上面是探针级读数（真实框架二进制 + 真模型）与配置/单测层证据。下一格：真窗口会话。
- 探针的 Hermes 用了一个已有的 HERMES_HOME（宿主常驻的 hermes gateway 会拒绝为新建的空 home 再起一个
  gateway），这属于探针环境，不是产品行为。
- 未改：DeepSeek Harness 走 stdio 后工具名是裸名（如 `notebook_execute`），是否给服务名传 `prefix` 以对齐
  `<server>_<tool>` 身份形状，待真窗口会话里看工具归属/权限卡片表现再定。
- 用户报的另外两条（同一目录切项目卡、PureBio-agent 要可下载）另开工作，不在本笔里。
