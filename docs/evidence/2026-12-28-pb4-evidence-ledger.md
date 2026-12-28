# PB-4：长程上下文语义压缩 + 科研证据账本（Evidence Ledger，2026-12-28）

依据：`docs/plan-2026-12-28-purebio-agent-iteration.md` §2 PB-4。基线 `v3.2.6`（承接 PB-3 `ec210196a`）。

## 改了什么

| 文件 | 内容 |
|---|---|
| `src/main/agent-runtime/tool-registry.ts` | `ToolSpec.reobtainable?: boolean`（默认 `false`）+ `ToolRegistry.reobtainable(name)`（未注册 ⇒ `false`）。 |
| `src/main/agent-runtime/tools.ts` | `read` / `list` / `search` / `repo_map` / `fetch` 标 `reobtainable: true`（`shell`/`verify`/写类维持 `false`）。 |
| `src/main/acp/builtin-notebook-bridge.ts` / `builtin-capability-bridge.ts` | 桥接选项 `reobtainableNames`；knowledge 双只读查询与挂载的 `connector_*` / `discover_scientific_tools` 标 `reobtainable: true`。 |
| `src/main/agent-runtime/compaction.ts` | ① `CompactionPolicy` 新可选字段：`reobtainable?: (toolName) => boolean`（默认回落 `READ_ONLY_REOBTAINABLE_TOOLS`，替代原写死的 `RE_OBTAINABLE_TOOLS`）、`summarizeFolded?`、`summarizeTimeoutMs?`（默认 20 s）。② `TranscriptEntry` 新 `toolArguments?`、`ledger?`。③ **elide 标记升级**：`[elided <tool> output (<关键参数≤4个，每个截 80 字>): N characters removed… call <tool> again to see it. Preview: <前 200 字符>…]`，预览长度自适应（标记总长必小于原文，否则跳过）。④ 新 `compactTranscriptAsync(entries, policy, {token})`：先算同步确定性结果；仅当真有 fold 且配置了 `summarizeFolded` 时调用摘要器拿 Ledger（校验四节关键词、补 `# Evidence Ledger · 科研证据账本` 标题、截断 ≤ 8000 字符、作为 `pinned:true, ledger:true` 条目置顶、替换掉旧 ledger 防止堆叠）；摘要器抛错/超时/缺节/空串 ⇒ 原样返回同步结果 + `ledgerFallback: 'summarizer-failed' \| 'summarizer-timeout' \| 'sections-missing'`；token 取消 ⇒ 抛 `cancel`。⑤ 适配器按 `toolCallId` 从 assistant 的 `toolCalls` 回填 `toolArguments`，并把 `compactTranscript` 换成 `compactTranscriptAsync`。 |
| `src/main/agent-runtime/assemble.ts` | 建 compactor 时合并 `policy.reobtainable = (name) => registry.reobtainable(name)`——由工具自己声明，compaction.ts 不再维护真值表。 |
| `src/main/acp/builtin-evidence-ledger.ts`（新） | `createEvidenceLedgerSummarizer(target)`：用宿主已解析的 `resolveAuxiliaryChatTarget()`（`target.key` 作 apiKey，`providerName` 作 name）建 `OpenAiCompatibleProvider`（timeout 18 s、`maxRetries:0`、不开 usage），一条 system+user 提示词要求增量合并并逐字输出四节标题、每条带原始锚点、≤8000 字符；任何异常返回 `''` 让 compactor 走收据降级。含 `buildEvidenceLedgerUserPrompt`（每条 folded entry 截 4,000 字、全量 transcript 截 60,000 字，`existingLedger` 段落要求「必须增量合并」）。 |
| `src/main/acp/runtime-composition.ts` | 传入 `policy: { summarizeFolded: createEvidenceLedgerSummarizer(target), summarizeTimeoutMs: EVIDENCE_LEDGER_SUMMARIZE_TIMEOUT_MS }`。 |
| 测试 | 新 `src/main/agent-runtime/compaction-ledger.test.ts`（11 条：置顶 pinned ledger+四节、foldedEntries 只含被折叠 turn、再次 fold 增量合并且只有 1 个 ledger 且 `existingLedger` 传旧账本、超 8000 截断、摘要器抛错回退为与同步结果逐字相同并标 `summarizer-failed`、超时 30ms 回退 `summarizer-timeout`、缺节回退 `sections-missing`、仅 elide 不调摘要器、token 已取消 rejects `cancel`；marker 含工具名+关键参数+Preview、`reobtainable` 谓词对 `fetch` 生效、适配器从 `toolCalls` 回填参数进 marker）；新 `src/main/acp/builtin-evidence-ledger.test.ts`（3 条：标题+四节+entry 头、existing ledger 原文带入且要求增量合并、超大条目与超长 transcript 截断）。`compaction-elide.test.ts` 首条用例改 `big(1200)`/`maxCharacters:700`（200 字预览使 400 字样本的「elide 后仍装得下」不再成立），并补断言 `Preview: xxx`。 |

## 门禁读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/agent-runtime src/main/acp src/shared/session-compaction.test.ts` | **134 files passed · 1887 passed / 3 skipped** |
| 新测试 | `compaction-ledger.test.ts` 11 passed；`builtin-evidence-ledger.test.ts` 3 passed；`compaction.test.ts`+`compaction-elide.test.ts` 15 passed |
| `npm run typecheck:node` | rc 0（两次修：测试 mock 入参类型 `LedgerSummaryInput`；`compaction.ts` 解构去掉不存在的 `ledgerFallback`） |
| `npx eslint`（改动文件+新测试） | 0 problems |
| `node scripts/build-purebio-runtime.mjs` | `out/purebio-agent/purebio-agent.cjs` **111,191 B · 14 modules · sha256 `89c9779f4677d88cb71b2c03f7bcdebd2ce349d88bda1c40ea34c2209c5ce960`** |
| `bash scripts/pre-push-checks.sh` | 全过 |

## 真模型读数（真 DeepSeek + 真摘要器，`/tmp/ps-gate/pb4-real-run.cjs`）

用 esbuild 把 `compaction.ts` + `builtin-evidence-ledger.ts` 打成一包直调（`/tmp/ps-gate/pb4-helpers.cjs`），target=`DeepSeek / deepseek-chat`，policy `maxCharacters:600, keepTailTurns:1, summarizeTimeoutMs:20000`。原始记录 `/tmp/ps-gate/pb4-real.json`：

- **第 2 次 fold**（fold turns 1,2,3；`fallback=undefined`；ledger 数 = 1）：模型产出完整四节，事实带锚点，例：
  `## 1. …` `- UniProt P00573（Entry Name: RPOL_BPT7）：T7 RNA polymerase… EC 2.7.7.6，长度 883 — anchor: connector_genes_get_uniprot_entries…`
  `- 引文 Science 1987…Palmenberg 对应 PMID 3026048 — anchor: connector_pubmed_lookup_article_by_citation`；`## 2.` `- 写入 notes/qc.md…`；`## 4.` `- (无)`。
- **第 3 次 fold**（fold turns 4–11；仍只有 1 个 ledger）：增量合并后仍保留 `PMID 3026048`、`RPOL_BPT7/883`，并新增 `读数 results/hits.csv…批次 B 样本量 ss=2`、`RDKit 描述符结果：aspirin 180.16 C9H8O4`、`已写入 chem/mw.json`，且把「批次 B 不进入最终统计」归入 `## 3. 已排除路径与阴性结论`。
- 第一次调用 `status=within-budget`（该构造总长 < 600 未触发 fold），摘要器未被调用——符合「真 fold 才摘要」。

## 已知边界

- 计划中写的回归用例名 `builtin-agent-compaction` / `builtin-agent-long-session` 在仓库中不存在同名文件；本轮跑的是全部等价回归：`compaction.test.ts`、`compaction-elide.test.ts`、`src/shared/session-compaction.test.ts`、`src/main/acp/builtin-*.test.ts` 及 `runtime-*` 共 134 文件（见上）。
- 摘要器走 `resolveAuxiliaryChatTarget()` 的普通聊天模型（宿主没有名为 compaction 的 function-model 槽，`FUNCTION_MODEL_IDS` 只有 `skill-selection`），超时由 compactor 20 s 硬截止；若安装的下载版运行时仍是旧包，`policy.summarizeFolded` 会被忽略并保持旧收据行为（降级非报错）。
- 租户/离线环境不配 provider target 时 `builtinTurn` 直接返回（既有行为），Ledger 不产生、也不会进入 turn。
- 真模型只验了「生成 + 增量合并」两步；降级路径（抛错/超时/缺节/取消）只有单测。
- 每条 elide 标记现在 ≥ ~110 字符 + 预览（≤200），对极小输出（几百字符）本身就不再值得 elide（标记长度自适应保证永不比原文长）；`compaction-elide.test.ts` 相应把样本放大到 1200 字。
