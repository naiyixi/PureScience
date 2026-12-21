# N35 收窄：化学工具走 HTTP 传输的真窗口读数（2026-12-21）

N35 台账的缺口写着「HTTP 传输只有单测/parity 证据，真窗口读数走的是 stdio；开关粒度是整机」。
这一片取前一半：在真窗口里让会话以 **HTTP 传输**拿到化学 MCP（应用自己的 MCP http host），
并让夹具通过那个 http 端点真连上、列工具、调 `chem_descriptors`。

## 实现里已有的那一半（先确认不是重做）

- `src/main/acp/session-capability-owner.ts` 的 `buildHttpServers` 已有化学分支（`host.registerChemistry` +
  `type:'http'` 条目，注释写明「HTTP transport must not serve fewer capabilities than the stdio one」）；
  `src/main/acp/mcp-http-host.ts` 也有 `registerChemistry` 与 `createChemistryMcpServer` 的内进程分支。
  缺的只是**真窗口读数**（以及夹具的 http 客户端）。
- `claude-code` 框架声明 `acceptsStdioMcp: true, acceptsHttpMcp: true`，`resolveMcpTransport` 优先 http；
  `hermes` 只收 http。

## 改了什么（只动夹具与新增 spec）

- `e2e/fixtures/fake-opencode.mjs`
  - `withMcpClient` 新增 http 分支：`server.command` 仍走 `StdioClientTransport`（原行为不变）；
    否则（`server.url`）用 `StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } })`，
    把应用给的 `{name,value}` 认证头原样带上。
  - 新提示词 `List the routed MCP transports.` → 回复 `Routed transports: <name>=<http|stdio>,…`（按名排序），
    用于证明交付给 agent 的形态是 http 而不是只看服务器名列。
- `e2e/certification/chemistry-tools-http.spec.ts`（新）：opt-in `PURESCIENCE_E2E_FAKE_CLAUDE=1` +
  `PURESCIENCE_E2E_FRAMEWORK_OVERRIDE=0` + `PURESCIENCE_E2E_UNIQUE_SESSION_IDS=1` +（有 RDKit 时）
  `PURESCIENCE_CHEM_PYTHON=~/.purescience/runtime/envs/default-python/bin/python3`；真窗口切到 Claude Code 卡片
  （Anthropic 端点提供方 → Re-detect → `Use Claude Agent` → 确认 Switch），然后同一条会话先后发
  `List the routed MCP transports.` 与 `Verify the chemistry tools.`；Windows 跳过（假 claude 桩是 shell 脚本）。

## 真窗口读数（无重新构建也可跑：只改夹具与 spec；`out/` 已是 12-21 13:16 构建）

```
npx playwright test e2e/certification/chemistry-tools-http.spec.ts --workers=1
[chemistry-http] Routed transports: purescience_annotations=http,purescience_artifacts=http,purescience_chemistry=http,purescience_context_summary=http,purescience_endpoints=http,purescience_figure=http,purescience_goal=…
[chemistry-http] Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene C6H6 78.114
  ✓  1 e2e/certification/chemistry-tools-http.spec.ts:130:7 › chemistry tools over the HTTP MCP transport › a Claude Code session is handed chemistry over http and really calls it (25.9s)
  1 passed (26.3s)
```

- 断言：transports 行含 `purescience_chemistry=http` 且不含 `purescience_chemistry=stdio`；回复含三个工具名，
  且有 RDKit 解释器时含 `C6H6` 与 `78.114`（苯的真实读数，不是夹具编的）。
- 首次跑红（测试自身问题，非产品回归）：`switchToClaudeCode` 依赖 `getByRole('button', {name:'Settings'})`，
  而项目首页的齿轮可访问名是 `Model settings` ⇒ 改成两态 `.or()` 并先建项目再切框架，1 passed。

## 回归

```
npx playwright test e2e/certification/chemistry-tools.spec.ts e2e/certification/tools-switch.spec.ts --workers=1
[chemistry] Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene C6H6 78.114
  ✓  chemistry-tools.spec.ts › the agent session receives the chemistry MCP server and can call its tools (22.2s)
  ✓  tools-switch.spec.ts › the Tools switch decides whether the next session is handed chemistry tools (23.4s)
  2 passed (46.1s)
```

（stdio 化学路径与 Tools 开关的原读数不变；夹具改动对 stdio 是同一分支逐字不变。）

## 台账与已知限制

- N35 仍 ⚠️ 部分：`gap` 去掉 HTTP 那一半，只剩「开关粒度仍是整机（没有按项目/按会话关）」；`evidence`
  加本档与新 spec；`repro` 加一条 window（`npx playwright test e2e/certification/chemistry-tools-http.spec.ts --workers=1`）。
- `docs/known-limitations.{json,md}`：N35 限制文本改为只剩开关粒度，结论 `未变 → 收窄`，note/evidence 更新；
  合计句 8 未变 · 0 收窄 → **7 未变 · 1 收窄 · 0 已修**。`CHANGELOG.md` v3.2.2 复核块 N35 行同步为「收窄」。
- 未做（仍在缺口里）：按项目/按会话关化学工具；`Model settings` 命名与 `Settings` 不一致属界面文案，不在本条内。
