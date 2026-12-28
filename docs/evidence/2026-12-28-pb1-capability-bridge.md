# PB-1：Builtin Capability Bridge 与按需工具发现（2026-12-28）

依据：`docs/plan-2026-12-28-purebio-agent-iteration.md` §2 PB-1。基线 `v3.2.6`。

## 改了什么

| 文件 | 内容 |
|---|---|
| `src/main/acp/builtin-capability-bridge.ts`（新） | ① `openBuiltinKnowledgeBridge`：复用 `openBuiltinStdioBridge`，stdio 起 `--purescience-knowledge-mcp`，allowlist 仅 `knowledge_search` / `knowledge_list_sources`（只读），环境带 `PURESCIENCE_KNOWLEDGE_RPC_ENDPOINT/SOCKET_PATH/TOKEN/SESSION_ID/PROJECT_ID`。② `createScientificConnectorHub`：常驻 `discover_scientific_tools(query/domain/connector)`；命中后把该连接器**只读**工具（`persistsOnService !== true`）以 `connector_<connector>_<method>` 挂进 `ToolRegistry`（`bind` + `mount`），单次最多挂 4 个连接器。 |
| `src/main/agent-runtime/gate.ts` | 新映射：`knowledge_search`、`knowledge_list_sources`、`discover_scientific_tools` → `read`；新增 `CONNECTOR_TOOL_PREFIX='connector_'` 与 `capabilityForTool(name)`，前缀 `connector_` → `read`（其余未登记工具仍然拒绝）。`authorize` 改用 `capabilityForTool`。 |
| `src/main/notebook/local-rpc-server.ts` | 新 `callConnectorTool(connector, method, args, {sessionId, projectId})`：走同一 `ConnectorService.call(..., {origin:'agent', sessionId, projectId})`，即 REPL `host.mcp` 的同一路径（审批卡、许可门、凭据、限流、审计一致）。 |
| `src/main/acp/runtime-composition.ts` | 每次建 agent 时：同一个 `issueSessionConnection` 会话能力同时给 notebook 子进程与 knowledge 子进程（knowledge 失败只 warn，不阻塞）；建 `createScientificConnectorHub({call: notebookRpcServer.callConnectorTool(...)})`；`extraTools = notebook + chemistry + knowledge + hub.tools`；agent 建好后 `connectorHub.bind(agent.registry)`；回合结束 close 里补 `knowledgeBridge.close()`。 |
| `src/main/acp/builtin-capability-bridge.test.ts`（新） | 7 条：knowledge allowlist 仅两个只读工具；knowledge 子进程 argv/env/allowlist；hub 常驻仅 1 个 discover 工具；`query:'uniprot'`/`connector:'pubmed'`/`connector:'chembl'` 三种发现均挂出工具并走假 `call` 调通（`genes.get_uniprot_entries`、`pubmed.lookup_article_by_citation`、`chembl.*`）；挂出的名字全部 `connector_` 前缀且 `capabilityForTool` = `read`、`something_else` = undefined；`persistsOnService` 工具不挂；查询无命中的文案列出已知连接器 id。 |
| `src/main/acp/builtin-capability-assembly.test.ts`（新） | 3 条：在既有 notebook(10)+chemistry(3) 之上恰好多 3 个常驻工具（knowledge 2 + discover 1）；首轮 `registry.list()` 25 个工具且**不含**任何 `connector_*`；discover 后 `connector_pubmed_lookup_article_by_citation` 出现在 `registry.list()` 并经 gate 派发、返回 JSON 正确。 |

## 门禁读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/acp src/main/agent-runtime` | **128 files / 1852 passed / 3 skipped** |
| `npx vitest run src/main/notebook/local-rpc-server.test.ts src/main/notebook/local-rpc-server.mcpcall.test.ts` | 2 files / 50 passed |
| `npm run typecheck:node` | rc 0 |
| `node scripts/build-purebio-runtime.mjs` | `out/purebio-agent/purebio-agent.cjs` 93671 B · 14 modules · sha256 `4133e28d8086d4727692e3e5d90690b46d574592af17b24102bf3a95718f5eb9`；`manifest.json` exports `createPureBioAgent/PUREBIO_AGENT_NAME/DEFAULT_PUREBIO_SYSTEM_PROMPT`；`grep -c connector_` = 1（gate 前缀已进包） |
| eslint（改动 4 个源码文件 + 3 个新测试） | 0 problems |

## 真执行验收（真模型 + 真连接器端点）

脚本：`/tmp/ps-gate/pb1-real-run.cjs`（bundle：`out/purebio-agent/purebio-agent.cjs` 的 `createPureBioAgent` + `src/main/acp/builtin-capability-bridge.ts` 的 hub（esbuild 打包）+ `src/main/connectors/engine.ts` 的 `ParserEngine`；provider `https://api.deepseek.com`、model `deepseek-chat`、key 取自 `~/.hermes/.env`（值不落盘）；gate = allow-all（gate 权限语义由单测覆盖）；`extraTools` 只有 `discover_scientific_tools`）。原始记录：`/tmp/ps-gate/pb1-real-T1.json`、`pb1-real-T5.json`。

| 题 | agent 实际调用链 | 工具返回（原文） | 最终答复里的值 | 与直连探测比对 |
|---|---|---|---|---|
| **T1** UniProt P00573 读数 | `discover_scientific_tools` → `connector_genes_get_uniprot_entries(accessions:["P00573"], fields:[accession,id,protein_name,gene_names,organism_name,length])` | `n_records:1`，`Entry P00573`、`Entry Name RPOL_BPT7`、`Protein names T7 RNA polymerase (DNA-directed RNA polymerase) (EC 2.7.7.6)`、`Organism Escherichia phage T7 (Bacteriophage T7)`、`Length 883` | 表格：`RPOL_BPT7` / T7 RNA polymerase… / Escherichia phage T7 / `883` | 直连 `ParserEngine` 同字段：`RPOL_BPT7`、`883` — 一致 |
| **T5** PubMed 引文反查 | `discover_scientific_tools` → `connector_pubmed_lookup_article_by_citation(citations:[{journal:"Science",year:1987,volume:"235",first_page:"182",author:"Palmenberg"}])` | `{"citations":[{"journal":"Science","year":"1987","volume":"235","first_page":"182","author":"Palmenberg","pmid":"3026048","key":"palmenberg1987"}]}` | `PMID 3026048`，并引用原始返回 JSON | 直连 `ParserEngine`：`pmid":"3026048"` — 一致 |

无 `failure` 事件；两题首步都是 `discover_scientific_tools`（说明常驻工具被模型自发使用），第二步才出现连接器工具。

## 与方案的差距 / 已知边界

- **首轮工具数 25 是「不含 fetch 与 plan seam」的装配**：`9 内置 + 10 notebook + 3 chemistry + 2 knowledge + 1 discover = 25`。生产组合根还给 `fetch`(+1) 与 `generate_plan`/`update_step_status`(+2)，实际 **28**，超过方案「建议 ≤ 25」3 个；这 13 个 notebook/chemistry 工具是既有桥，未在本单裁剪。
- **真执行的连接器调用走 `ParserEngine` 直调**：`notebookRpcServer.callConnectorTool`（`ConnectorService.call` 的审批卡/许可/限流路径）只有类型检查与接线，本轮没有用真 `ConnectorService` 跑一遍（单测覆盖的是 hub→call 契约）。
- **knowledge 桥只做了单元契约**（mock `openBuiltinStdioBridge` 断言 argv/env/allowlist），没有在真窗口起子进程打 `knowledgeSearch`/`knowledgeListSources` 的真 RPC 往返。
- **Specialist 预挂载未实现**：只做了 `discover_scientific_tools` 动态挂载；绑定 Specialist 的 `connectorIds` 预挂到首轮未接（方案里是「优先推荐」项，验收未要求）。
- 单次 discover 最多挂 4 个连接器（避免一次塞入上百个 schema）；挂载集合在会话内累积，未做「卸载」。
- 原始实机脚本与 JSON 在 `/tmp/ps-gate/`，非仓库文件；读数已抄录于上表。
