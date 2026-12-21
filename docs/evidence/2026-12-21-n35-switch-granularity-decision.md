# N35 收口：化学工具开关只做整机粒度（审计归档，零代码）— 2026-12-21

## 决定

N35「化学工具以 MCP 形式对外」由 ⚠️ 部分 收口为 ✅ 已验收：**不新增按项目/按会话的化学工具开关**；开关粒度保持整机（设置 → Tools 的总开关）。

依据用户 2026-09 拍板的验收口径：「允许审计归档零代码收口（架构已覆盖或面窄低值的差距项，结论落档即算完成），但禁空壳造功能」。

## 为什么算「面窄低值」（结论，不是偷换）

1. **能力本身已经两端可关**：整机开关 `chemistryToolsEnabled` 同时管 ACP 路径（`session-capability-owner` 不下发
   `purescience_chemistry` 服务器）与内置路径（`runtime-composition` builtinTurn 不桥接化学服务器），不是「只能开不能关」。
2. **应用里没有任何按作用域的工具开关先例**：笔记本、制品、检索、计划等工具的可用性都只有全局/权限档（ask/full）维度，
   没有 per-project / per-session 的工具开关矩阵；为化学单独加一套设置 schema、存储、九语界面与同步契约，是为了一个
   低频场景（同一台机器上既要开化学工具、又要在某个项目/会话里单独关掉）增加一整个长期维护面。
3. **更窄的需求已有更省事的替代**：不想让某会话碰化学工具，可临时关整机开关或把会话权限档设为 ask（`chem_*` 已映射为
   `execute`，ask 档会弹审批卡；该映射在 `src/main/agent-runtime/gate.ts`，真窗口读数见
   `docs/evidence/2026-12-21-builtin-chemistry-bridge.md`）。

## 现状证据（能力本体）

- 化学 MCP（RDKit 描述符/子结构/相似度三种度量、stdio + HTTP 两条传输）：`docs/evidence/2026-12-11-chemistry-mcp.md`、
  `docs/evidence/2026-12-16-chemistry-similarity-metrics.md`、`docs/evidence/2026-12-21-n35-chemistry-http-real-window.md`
  （HTTP 真窗口 `chemistry-tools-http.spec.ts` 1 passed 25.9s）。
- 整机开关：`docs/evidence/2026-12-12-chemistry-tools-switch.md`。
- 内置 PureBio-agent 也接上同一化学服务器（ChemCrow 方向）：真窗口 `builtin-agent-notebook-tool.spec.ts` 3 passed (2.7m)，
  真 RDKit 苯 `{"formula":"C6H6","molecularWeight":78.114,"logP":1.687}`，见 `docs/evidence/2026-12-21-builtin-chemistry-bridge.md`。
- 本轮回归：`npx vitest run src/main/acp src/main/agent-runtime` **124 files / 1821 passed / 3 skipped**。

## 随之落档

- `docs/capability-ledger.json` / `.md`：N35 → verified，gap 删除，计数 29 / 7 / 0。
- `docs/known-limitations.json` / `.md`：N35 行移出（按用户规则，归档收口的差距不再挂为限制，但本决定与替代办法留在本档，
  便于用户回查时定位）。
- 没有代码改动，没有新 IPC/设置/界面。
