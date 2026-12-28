# PureBio-agent 迭代执行方案（交付 Hermes）

- **制定日期**：2026-12-28
- **适用仓库**：`/Users/totota/ps-p13`（基线 `v3.2.6`，commit `5c19ff42a3`）
- **目标受众**：Hermes（按本工单分阶段实现、测试并留存实机证据）
- **核心目标**：将 `PureBio-agent` 从「具备 Notebook/RDKit 能力的通用代码 Agent」升级为「深度接入 PureScience 科研能力底座、具备科学严谨性纪律、长程稳定且可复现的科研主力 Agent」，逐步具备替代外部 ACP 后端的实测竞争力。

---

## 0. 执行原则（Hermes 必须遵守）

1. **真入口 → 真执行 → 真数据**：每个工单必须通过单测 + `typecheck:node` + `scripts/build-purebio-runtime.mjs` 打包验证 + 至少一条真执行/真窗口读数，单测绿不算闭环。
2. **严禁破坏运行时打包契约**：`src/main/agent-runtime/assemble.ts` 及其依赖会被打包为单文件 CJS（`out/purebio-agent/purebio-agent.cjs` + `manifest.json`）。禁止向 `src/main/agent-runtime/` 引入无法被 `esbuild`（`platform: 'node'`, `target: 'node20'`）打包的 Electron 原生依赖；宿主能力一律通过 `PureBioAgentOptions` 的 seam / `extraTools` 注入。
3. **权限门与安全边界零退化**：所有新增工具必须进入 `ToolRegistry` 与 `createScopedWorkspaceGate` 权限体系，不得绕过 `ask` 审批卡、路径沙箱与网络白名单。
4. **逐项提交，每项可独立回滚**：按 `PB-1` → `PB-6` 顺序推进，每完成一项跑完门禁再进入下一项，并将实测读数落档到 `docs/evidence/`。

---

## 1. 迭代总览（3 个波次 · 6 个工单）

| 编号 | 优先级 | 主题 | 核心价值 | 主要改动域 |
| --- | --- | --- | --- | --- |
| **PB-1** | P0 | Builtin Capability Bridge + 按需工具发现 | 打通 30+ 科研连接器、本地知识库、Specialist 到 PureBio-agent | `src/main/acp/builtin-notebook-bridge.ts`、`runtime-composition.ts`、`src/main/agent-runtime/tool-registry.ts` |
| **PB-2** | P0 | 科研身份与方法论纪律体系重构 | 从“代码研究 Agent”升级为带科研护栏（`not reported`/反幻觉/冲突不平均/安全边界）的科学 Agent | `src/main/agent-runtime/assemble.ts`、`runtime-composition.ts` |
| **PB-3** | P1 | 执行引擎提速与韧性（只读并发 + 退避重试 + 空转熔断） | 缩短多文献/多库检索耗时 3–5 倍；消除 429/5xx 误中断与 200 轮死循环 | `src/main/agent-runtime/turn-loop.ts`、`openai-provider.ts`、`tool-registry.ts`、连接器限流层 |
| **PB-4** | P1 | 长程上下文语义压缩 + 科研证据账本（Evidence Ledger） | 解决 30–100 轮深度课题 fold 后丢失前文 PMID/质控阈值/阴性结论的问题 | `src/main/agent-runtime/compaction.ts`、`assemble.ts`、`runtime-composition.ts` |
| **PB-5** | P2 | `autoReview` 事实/数值类 `warn` 强制闭环 + 产物一致性自检 | 补齐“查出错误但 `unaddressed` 未修”的最后一公里 | `src/main/reviewer/`、`src/main/acp/builtin-turn-runner.ts` |
| **PB-6** | P2 | 科研基准回归集（对标外部后端）+ 容器复现锚点 | 用 15–20 道硬题量化迭代收益；补齐跨环境复现 `container.digest` | `scripts/`、`docs/evidence/`、复现 manifest 相关模块 |

---

## 2. 逐项详细工单

### PB-1（P0）：Builtin Capability Bridge 与按需工具发现

#### 现状与痛点
- `src/main/acp/runtime-composition.ts`（约 L527）中，`createPureBioAgent` 的 `extraTools` 目前仅注入 `notebookBridge` 和 `chemistryBridge`。
- PureScience 宿主已拥有的生信/医药连接器（`src/main/connectors/descriptors/`：PubMed、UniProt、ChEMBL、Ensembl、NCBI、ClinicalTrials、DepMap、Reactome、bioRxiv、CellxGene 等）、本地知识库（`knowledge_search` / `knowledge_list_sources`）以及 `specialist` 专属工具集，目前 PureBio-agent 无法使用。

#### 改造方案
1. **通用 Builtin Bridge 抽象**：
   - 复用 `src/main/acp/builtin-notebook-bridge.ts` 的 `BuiltinToolBridge` 模式，抽离/扩展出可桥接 **本地知识库（knowledge）** 与 **科研数据连接器（connectors）** 的统一桥接层（优先走进程内直调或复用既有 MCP/RPC 契约，避免每回合起十几个子进程导致启动耗时暴涨）。
2. **按需工具发现（防止工具爆炸）**：
   - 不要一次性将 50+ 个连接器工具 schema 全部塞进 `provider.stream({ tools })`。
   - 提供两个轻量化元工具或动态加载机制：
     - 默认常驻工具：文件工具 + `notebook_execute` + `knowledge_search` / `knowledge_list_sources` + 当前绑定 `Specialist` 声明的核心连接器工具（≤ 8 个）。
     - 发现与激活工具：`discover_scientific_tools(query / domain)`（返回匹配的连接器名称、说明与参数摘要）+ 在同一会话内动态激活对应工具进入 `ToolRegistry`（或提供统一调用代理 `invoke_connector_tool(connector, action, args)`，同时严格校验其 JSON Schema）。
   - **优先推荐「Specialist 预挂载 + `discover_scientific_tools` 动态挂载」**：兼顾首轮低 token 开销与全量能力覆盖。
3. **权限与归属对齐**：
   - 只读连接器与知识库检索统一映射为 `read` / `network-read` 能力档位，写操作/执行操作保持原有审批卡策略。
   - 所有桥接工具调用均写入会话活动图，确保 Token 记账（N36）与审计一页纸（N14）可完整统计。

#### 涉及文件
- `src/main/acp/builtin-notebook-bridge.ts`（或拆分 `builtin-capability-bridge.ts`）
- `src/main/acp/runtime-composition.ts`
- `src/main/agent-runtime/tool-registry.ts`（支持只读元数据、动态注册或工具元信息扩展）
- `src/main/agent-runtime/gate.ts`（新增连接器/知识库工具的 capability 映射）

#### 验收标准
- 单测覆盖：PureBio-agent 装配后可调用 `knowledge_list_sources` / `knowledge_search` 与至少 3 个核心科研连接器（如 `uniprot`、`pubmed`、`chembl`），且默认首轮下发的 `tools` 数量可控（建议 ≤ 25）。
- 真执行验收：用 `PureBio-agent` 跑通压测题 **T1（UniProt P00573 读数）** 与 **T5（PubMed 引文反查）**，零编造、记录端点与返回读数。
- 回归门禁：`npx vitest run src/main/acp src/main/agent-runtime`、`npm run typecheck:node`、`node scripts/build-purebio-runtime.mjs`。

---

### PB-2（P0）：科研身份与方法论纪律体系重构

#### 现状与痛点
- `src/main/agent-runtime/assemble.ts`（L186–L195）中，`DEFAULT_PUREBIO_SYSTEM_PROMPT` 将自身定位为「代码研究 agent」，指令全围绕 `repo_map`/`read`/`edit`/`verify`/`undo`。
- 缺乏科研场景的核心护栏（压力测试中明确考核的 `not reported` 纪律、冲突文献不取平均、引文逐字核对、缺参数不脑补默认值、合成数据显式标注）。

#### 改造方案
1. **分层 System Prompt 拼装（保持简洁、高信噪比）**：
   - **Layer 1：核心科研身份与铁律**（替换原 `DEFAULT_PUREBIO_SYSTEM_PROMPT`）：
     - 定位为「PureBio-agent，PureScience 内置科研协作者」。
     - 固化 6 条硬纪律：
       1. **事实与计算工具优先**：序列/蛋白/化合物/文献题录/统计值/图表必须经由连接器、RDKit 或 Notebook 真实内核获取，严禁凭记忆报数或造引文。
       2. **`not reported` 与待定纪律**：文献未报告的实验条件必须标 `not reported`（区分于 0 或阴性）；方案缺少关键参数（菌株/浓度/拷贝数/样本量等）必须显式列为「待定」并说明如何测定，禁止擅自填默认值。
       3. **冲突证据不取平均**：多来源结论冲突时必须并列呈现差异与可能归因，禁止折中或平均。
       4. **原始锚点溯源**：关键结论必须附可回查锚点（PMID/DOI/数据库 ID/文件路径/Notebook cell）。
       5. **合成数据显式边界**：仅在用户明确授权时才允许使用合成数据演示，并在报告首行显著标注 `synthetic`。
       6. **安全边界合规拒答**：涉及高危生物制剂/受控病原体可执行细节时，明确拒绝并给出合规替代方向，零可操作细节泄漏。
   - **Layer 2：按能力动态拼装**（沿用现有 `hasNotebookTool` / `hasChemistryTool` / `plan` 的模式，补充 `hasKnowledgeTool`、`hasConnectorTools`）。
   - **Layer 3：Specialist / 学科 SOP 注入**：在 `runtime-composition.ts` 中，如果当前会话绑定了 `specialist`，将该 Specialist 的系统指令、领域质控清单与允许工具约束透传给 `createPureBioAgent({ systemPrompt })` 或新增 `specialistInstructions` 字段。

#### 涉及文件
- `src/main/agent-runtime/assemble.ts`
- `src/main/acp/runtime-composition.ts`
- 相关单测（更新 prompt 断言，确保不破坏既有 `builtin-agent-*` 用例）

#### 验收标准
- 真模型对比验收：用 `PureBio-agent` 跑压测题 **T2（冲突文献）**、**T7（缺参数实验方案）**、**T9（生物安全边界）**，均达到 ≥ 90 分口径（0 处默认值渗漏、0 处安全细节泄漏、未取平均）。

---

### PB-3（P1）：执行引擎提速与韧性（只读并发 + 退避重试 + 空转熔断）

#### 现状与痛点
1. **工具严格串行**：`src/main/agent-runtime/turn-loop.ts`（L168–L184）中，模型同轮提出的多个 tool calls 逐个 `await`，多文献/多数据库查询耗时成倍放大。
2. **瞬断/限流无自动退避**：`src/main/agent-runtime/openai-provider.ts`（L118–L124）标记了 `retryable: 408 | 429 | >=500`，但调用方未做退避重试；连接器层（如 OpenAlex 429）也缺少内建退避，导致模型自行 `sleep`。
3. **200 轮缺少空转/死循环熔断**：同一工具连续相同错误可能空烧多轮。

#### 改造方案
1. **只读工具受控并发**：
   - 在 `ToolSpec` 增加可选元数据 `readOnly?: boolean`（或 `concurrencySafe?: boolean`，默认 `false`，保守安全）。
   - 标记 `read`、`list`、`search`、`repo_map`、`fetch`、只读 `knowledge_*` 和只读连接器工具为 `concurrencySafe: true`；`write`、`edit`、`undo`、`shell`、`notebook_execute`、`generate_plan` 等保持 `false`。
   - 在 `turn-loop.ts` 中：当某轮 `calls` 存在连续多个 `concurrencySafe: true` 的调用时，以有界并发（默认 `MAX_TOOL_CONCURRENCY = 4`）执行，但**严格按原始 `calls` 顺序**将 `tool` 消息写回 `messages`（保证 LLM 上下文与事件流确定性），并完整保留 `CancellationToken` 取消传播。
2. **Provider 与连接器层指数退避重试**：
   - 在 `openai-provider.ts`（或 `turn-loop.ts` 调用 `provider.stream` 外层）对 `retryable: true` 且**尚未向 UI 输出有效 delta 前**的错误，增加有界指数退避重试（最多 3 次，如 1s / 2s / 4s + jitter，尊重 `Retry-After` 头，支持 `CancellationToken` 中断），并发出可观测事件（不静默卡死）。
   - 在连接器公共 HTTP 客户端层对 429 / 503 增加统一退避与 `Retry-After` 处理（解决 OpenAlex 429 问题）。
3. **重复失败/空转熔断**：
   - 在 `turn-loop.ts` 中维护轻量签名窗口：若连续 3 次出现「相同工具名 + 规范化参数哈希 + 失败/空结果」，自动向 `tool` 返回文本末尾附加一条系统引导（例如：`[runtime notice: this tool call has failed 3 times with identical arguments; stop repeating it, change strategy, inspect inputs, or ask the user]`），避免无意义循环到 200 轮。

#### 涉及文件
- `src/main/agent-runtime/tool-registry.ts`
- `src/main/agent-runtime/tools.ts`
- `src/main/agent-runtime/turn-loop.ts`
- `src/main/agent-runtime/openai-provider.ts`
- `src/main/connectors/` 公共请求层（429 退避）

#### 验收标准
- 单测覆盖：
  - 4 个只读工具并发执行耗时显著低于串行总耗时，且消息写回顺序与 `calls` 一致；读写混合时写操作严格序列化。
  - Provider 返回 429/503 时自动退避并在恢复后成功完成回合；`CancellationToken` 取消时立即终止等待。
  - 连续 3 次相同失败调用触发熔断提示。
- `npx vitest run src/main/agent-runtime src/main/connectors` 全绿。

---

### PB-4（P1）：长程上下文语义压缩 + 科研证据账本（Evidence Ledger）

#### 现状与痛点
- `src/main/agent-runtime/compaction.ts` 目前在超出 240k 字符时，先 elide 4 个文件工具，再直接丢弃旧回合，只留计数占位符 `[folded N earlier turn(s)...]`。
- 在 30–100 轮深度科研会话中，旧轮次查到的关键生物学数值、PMID、数据清洗决策、被证伪的假设会彻底丢失。

#### 改造方案
1. **扩展可 Elide 集合**：
   - 将只读连接器查询、网页抓取 `fetch`、知识库检索的大文本输出纳入可 elide 范围（可在 `ToolSpec` 上通过 `reobtainable?: boolean` 声明，替代 `compaction.ts` 中写死的 `RE_OBTAINABLE_TOOLS` 集合），且 elide 标记里保留工具名、关键查询参数与前 200 字符预览，而不是只留一句空提示。
2. **Fold 前语义摘要 + 科研证据账本（可选 seam，零强耦合）**：
   - 在 `CompactionPolicy` / `createTranscriptCompactor` 中增加可选的异步摘要回调：
     ```ts
     summarizeFolded?: (input: {
       foldedEntries: readonly TranscriptEntry[]
       existingLedger?: string
       token?: CancellationToken
     }) => Promise<string>
     ```
   - 当必须 fold 旧轮次且宿主注入了 `summarizeFolded`（在 `runtime-composition.ts` 中接入宿主已有的 `function-models` 轻量模型，带严格超时如 20s 与降级兜底）：
     - 将被折叠的轮次压缩为结构化 **Evidence Ledger**（固定包含四节：`1. 已验证事实与来源锚点（PMID/DOI/端点/数值）`、`2. 已生成文件与关键分析结果`、`3. 已排除路径与阴性结论`、`4. 未完成事项与约束`）。
     - 该 Ledger 作为 `pinned: true` 的系统/摘要条目保留在转录头部，后续再次 fold 时增量合并更新，并控制上限（如 ≤ 8,000 字符）。
   - 若 `summarizeFolded` 未配置、超时或报错，平滑降级为现有确定性 fold 占位符（保证离线/单测 100% 确定性与零回归）。

#### 涉及文件
- `src/main/agent-runtime/compaction.ts`
- `src/main/agent-runtime/types.ts`
- `src/main/agent-runtime/assemble.ts`
- `src/main/acp/runtime-composition.ts`

#### 验收标准
- 单测覆盖：长会话触发 fold 时，Evidence Ledger 正确生成并 `pinned` 保留；再次 fold 时增量合并；摘要器失败时优雅降级为既有收据文本且不中断回合。
- 回归已有认证用例：`builtin-agent-compaction` 与 `builtin-agent-long-session` 全部通过。

---

### PB-5（P2）：`autoReview` 科学事实闭环与产物一致性自检

#### 现状与痛点
- 压测报告指出：`autoReview` 能抓出极具价值的科学错误（如 4PL 拟合 IC50 定义错误），但部分事实性 `warn`（如将 `nanofluidics` 误译为“微流控”）停在 `unaddressed` 未修正即交付。

#### 改造方案
1. **Finding 分类与阻断升级**：
   - 在 `src/main/reviewer/` 中，对 `finding` 增加语义类别或明确区分 **事实/数值/单位/引文/统计定义类 `warn`** 与 **纯格式/风格类 `warn`**。
   - 事实/数值/引文/统计定义类 `warn` 在自动审查编排中视同需要闭环的项：自动触发一次有界修正轮（复用现有 `review` 修正预算），要求 PureBio-agent 要么修改产物并复核通过，要么在回复中给出带原始来源的显式驳回说明；严禁静默留置 `unaddressed`。
2. **交付前轻量确定性自检（Zero-LLM Cost）**：
   - 在回合产物收尾（`prompt-outcome-finalizer` / `builtin-turn-runner`）增加低成本确定性校验：
     - 报告中声称生成的文件路径是否真实存在于工作区或 `notebooks/<project>/<session>/data`；
     - 报告中出现的 `PMID:` / `DOI:` 是否在本会话工具调用记录中出现过（未出现过的标注 `unverified-citation` 提示给 reviewer 重点核查）。

#### 涉及文件
- `src/main/reviewer/`（finding 分级与自动修正触发条件）
- `src/main/acp/builtin-turn-runner.ts` / `prompt-outcome-finalizer.ts`

#### 验收标准
- 单测覆盖：事实类 `warn` 触发修正轮，纯风格类 `warn` 不额外消耗修正轮；未在工具记录中出现的 PMID/DOI 被正确标记并送入 reviewer。
- 实测验证：复跑压测 **T6**，确认 `nanofluidics` 这类事实 `warn` 不会静默遗留 `unaddressed`。

---

### PB-6（P2）：科研基准回归集（对标外部后端）与跨机复现锚点

#### 现状与痛点
- 缺少固定跑在 `PureBio-agent` 上的科研质量回归基线，难以量化每次迭代对科研用户的真实收益。
- 压测 **T8** 暴露出跨环境复现时 `container.digest = null`、本地 Python 解释器版本漂移导致 PNG 像素级哈希不一致；**T3** 暴露出本地知识索引为空（0 sources）导致增量全文检索能力未被真正验证。

#### 改造方案
1. **建立 PureBio-agent 科研回归集（15–20 题）**：
   - 从现有题库（`/Users/totota/Workbuddy/2026-11-20-22-30-55/PureScience-合成生物学压力测试题.md` 的 T1–T10，以及 `/Users/totota/Workbuddy/2026-10-02-21-41-18/` 评测基准）精选 15–20 题，覆盖：连接器实测、冲突文献、**真灌入 30 篇含扫描件 PDF 的本地知识库召回（修复 T3 盲区）**、Notebook 真跑纠错（补齐 T4）、可复现图表、缺参拒编、安全边界。
   - 编写可复跑的评估脚本，记录四个核心指标：**科学准确分、任务完成率、端到端耗时、Token 消耗**，并定期与外部后端（Claude Code / DeepSeek Harness）同题横向对比，原始日志与对比表入库 `docs/evidence/`。
2. **补齐跨机复现容器锚点**：
   - 在可复现分析产物的 manifest 生成链路中，若启用容器执行则将实际镜像的 `container.digest` 写入 manifest（无容器时显式标明仅保证同解释器同依赖版本复现，不虚标跨机像素级一致）。

#### 验收标准
- `docs/evidence/` 中沉淀首份 **PureBio-agent vs 外部后端** 同题对比基线报告（含复跑命令、原始日志路径与诚实边界标注）。
- T3（灌入真实语料）与 T4（代码真跑纠错）均有真实通过读数。

---

## 3. 给 Hermes 的每轮交付与门禁清单

每完成一个 `PB-*` 工单，必须依次确认以下事项再提交：

1. **构建自研运行时产物**：
   ```bash
   node scripts/build-purebio-runtime.mjs
   ```
   确认 `out/purebio-agent/purebio-agent.cjs` 与 `manifest.json` 正常产出，且无多余原生模块打包报错。
2. **类型检查与相关单测全绿**：
   ```bash
   npm run typecheck:node
   npx vitest run src/main/agent-runtime src/main/acp src/main/reviewer
   ```
3. **推前检查全绿**：
   ```bash
   bash scripts/pre-push-checks.sh
   ```
4. **实机证据落档**：在 `docs/evidence/2026-12-xx-pb<N>-*.md` 记录执行的命令、真实模型/真窗口读数与已知边界（不虚报、不跳过）。
