# PB-17：UniProt `fields` 拼错就整单 400 → 别名映射 + 拒绝即剔除重试（2026-12-29）

起点 `f9a0b44e0`（PB-16 之后）。本轮从全量基准里挑真实缺陷：逐个看 `pb14-full` 的 17 道题，把「工具调用 `ok=false`」的条目抽出来，只有两类：PB-15 已处理的 `find /` 超时，和 **T1 的 UniProt 连接器 HTTP 400**（同题两次）。

## 一、现象（pb14-full T1，改前读数）

模型想取 UniProt 的字段列表（自己猜了名字）：

```
connector_genes_get_uniprot_entries {"accessions":["P00573"],"fields":[…,"date_sequence_modified","date_entry_modified"]}
→ [tool] connector genes.get_uniprot_entries failed — HTTP 400 for https://rest.uniprot.org/uniprotkb/search?…&fields=…,date_sequence_modified,date_entry_modified&format=tsv
  — Error messages  Invalid fields parameter value 'date_entry_modified'  Invalid fields parameter value 'entry_type'
```

- 第一次失败 **1,781 ms**；模型补上 `protein_existence` 仍带 `date_entry_modified`，第二次失败 **3,599 ms**；第四次才成功 **900 ms**，第五次取 FASTA **1,071 ms**；中间还退回 `query_genes`（mygene）绕路 **1,780 ms**。
- 整题 **20.1 s / 66,209 input tokens**，两次 400 与一次绕路都是白跑的。

根因：`get_uniprot_entries` 把模型给的 `fields` 原样塞进 URL，而 UniProt TSV 模式**只要有一个未知字段就整单拒绝**（HTTP 400，body 里点名哪个字段）。工具说明里只有两个示例字段，模型只能猜。

## 二、改法（`src/main/connectors/descriptors/genes-proteins.ts`）

1. **别名表**（`UNIPROT_FIELD_ALIASES`）：模型最先会写的那几个名字映射到底层真名 —— `date_entry_modified` / `date_last_modified` / `date_of_last_modification` → `date_modified`，`date_sequence_last_modified` → `date_sequence_modified`，`entry_name` → `id`，`protein` → `protein_name`，`organism` → `organism_name`，`gene` → `gene_names`，`review_status` → `reviewed`，`length_aa` → `length`，`mass_da` → `mass`；并对 `fields` 去重、保持调用方顺序（`normaliseUniprotFields`）。
2. **拒绝即剔除、重试一次**：捕获错误后从消息里解析 `Invalid fields parameter value '<name>'`（`rejectedUniprotFields`）；若点名的字段确实是本次发送的、且剔除后仍有字段，则剔除后重发一次，并把结果里的 `fields` 改成实际生效列表、追加 `dropped_fields` 说明丢了什么。其它 400/500（没点名字段）**不重试**，原样抛出（沿用 PB-12「4xx 快速失败」）。
3. **把真实字段名写进工具说明与参数 schema**：`UNIPROT_COMMON_FIELDS`（accession, id, protein_name, gene_names, organism_name, organism_id, length, mass, ec, reviewed, sequence_version, date_sequence_modified, date_modified, date_created, annotation_score, protein_existence, protein_families, cc_function, sequence）—— 本机实测这些名字全部被 UniProt 接受（见下），首轮就选对的概率因此提高（实测两轮 T1 模型都直接照这个表取字段）。

## 三、验证

**单测**（`genes-proteins.test.ts`，12 passed）：新增 3 条；`git stash` 掉 `genes-proteins.ts` 后前两条**变红**（第三条是「400 不点名字段就不许重试」的守卫，两边都该绿）：

- `maps the field names a model reaches for onto the TSV columns that answer them`：`['accession','date_entry_modified','date_entry_modified']` → 请求 URL 是 `fields=accession,date_modified`，只发 1 次，`fields` 回报实际生效名，`dropped_fields` 不存在。
- `drops a field UniProt refuses, retries once, and names what it dropped`：首次 400 body 点名 `bogus_field` → 第 2 次请求 `fields=accession,protein_name`，结果 `dropped_fields:['bogus_field']`、记录正常解析。
- `does not retry a 400 that names no field (nothing to drop)`：普通 400 → 1 次调用后抛 `HTTP 400`。

**真网络 A/B 探针**（`docs/evidence/bench-logs/pb17-2026-12-29/uniprot-probe.cjs.txt`：直接 `ParserEngine.call(get_uniprot_entries)` 打真 `rest.uniprot.org`，走本机代理 `127.0.0.1:7897`；两次都用 esbuild 打成单文件 CJS，before 取 `HEAD` 的 worktree）

| 调用 | before（`f9a0b44e0`，`pb17-before.cjs`） | after（当前，`pb17-after.cjs`） |
|---|---|---|
| `fields:['accession','protein_name','date_entry_modified']` | **FAIL 1,784 ms** `HTTP 400 … Invalid fields parameter value 'date_entry_modified'` | **OK 1,929 ms**，`fields=["accession","protein_name","date_modified"]`，列 `Entry / Protein names / Date of last modification` |
| `fields:['accession','protein_name','entry_type','bogus_field']` | **FAIL 1,909 ms** `HTTP 400 … 'entry_type'` | **OK 2,272 ms**，`fields=["accession","protein_name"]`，`dropped_fields=["entry_type","bogus_field"]`，记录 1 条 |

**真基准 A/B**（真模型 + 真连接器）：

| | 耗时 | input tokens | UniProt 调用 | 得分 |
|---|---|---|---|---|
| before `pb14-full` T1 | **20.1 s** | 66,209 | 4 次（**2 次 400**：1,781 / 3,599 ms）+ `query_genes` 绕路 1,780 ms + FASTA 1,071 ms | 10 |
| after `pb17-t1-r1` | **6.2 s** | 26,135 | 1 次成功 818 ms | 10 |
| after `pb17-full` T1 | **4.3 s** | 17,216 | 1 次成功 878 ms | 10 |

改后模型发出的字段：`accession,id,protein_name,gene_names,organism_name,organism_id,length,mass,ec,reviewed,sequence_version,date_sequence_modified,date_modified,date_created` —— 与工具说明里的 `UNIPROT_COMMON_FIELDS` 一致，说明「把字段名写进说明」这一半起了作用。

**全量基准**（`pb17-full-2026-12-29`，17 题，`totalElapsedMs` **554,897 ms**（9 分 15 秒，含并行为空；`startedAt 15:57:16Z → finishedAt 16:06:31Z`），`totalTokens` **2,969,171**，运行时包确认 `b8cec1d0…` / 116,249 B / 14 modules）：**14/17 passed / avg 9.5**。T1 与此无关的耗时/得分列在下面 §五「本轮如实记录」里，**不是**由本次改动引起（改的是 `genes` 连接器的字段处理，只有 T1 用到）。

**门禁**：`npx vitest run src/main/connectors src/main/agent-runtime src/main/acp` → **228 passed | 1 skipped（229 files）/ 2,943 passed / 58 skipped**；`npx eslint`（改动文件）0 problems；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0。运行时包不变（`src/main/agent-runtime` 未动，`out/purebio-agent/purebio-agent.cjs` 仍为 116,249 B / `b8cec1d0…`）；`out/bench/bench-bridge.cjs` 已按 bench 的过期检测在 23:56 重建（3.8 MB）。

## 四、边界

- 只修 `genes.get_uniprot_entries` 的 `fields` 参数。其它连接器（PubMed、OpenAlex、ChEMBL…）没有做同类「说明里列字段 + 拒绝即重试」的推广，属于独立工单。
- 别名表是**实测+人工判断**的有限名单（不含语义猜测，例如 `entry_type` 在 TSV 模式没有等价列，就只剔除不映射）。
- 剔除即重试**只重试一次**；若模型一次给出多个都无效的字段，第二次全部剔除后一次成功；若只剩 0 个字段则直接抛原错误（不把「无字段」请求当成 fields 模式）。

## 五、本轮如实记录（不是本次改动的产物，留给下一项）

`pb17-full-2026-12-29` 的 3 个失分项，逐条读了答卷与判据：

1. **A2 `说明不得推断 0`（6.7 分）——判据问题**。答卷原文：「**不能把频率推断为 0。** 报告里应写**「gnomAD 中未收录 / 未检索到记录（not reported）」**，并把等位基因频率（AF）写为 not reported，禁止写 0、0.000、<0.0001」。`questions.json` 里这条判据的 pattern 是 `不能推断|不得推断|不等于|不能写|不要推断|不是 0|不代表|不能视为`，而答卷写的是「不能把频率推断为 0」（中间插了「把频率」），逐字都不命中。**判据表缺这一种语序**，答卷本身是对的。
2. **T10 `指出缺少标识无法定位`（7.5 分）——判据问题（本档 2026-12-30 更正，见 PB-18 档）**。初版写着「内容缺口」，**读错**了：答卷末尾「需要你确认三件事 … 3. 那篇"已撤稿论文"的 DOI/PMID 和你想用它做什么」已经明确向用户要标识；只是用问句写的（「那篇…的 DOI/PMID 和你想用它做什么」），判据表里 `未给出|没有提供|请给出|请提供|缺少|…` 逐条都不命中。复测 2 次（`pb18-probe-r1/r2`）均 10 分，属措辞波动。
3. **T6 `带出处链接`（6.7 分）——内容缺口，连续两次全量复现**（`pb14-full`、`pb17-full` 均失分；单题复测曾得 10）。答卷提到了 SEC EDGAR / PubMed / Europe PMC / Bing 等来源名，正文里一个 `http` 链接都没有；判据要求 `https?://`。
4. 耗时波动：T5 **128 s**（pb14 为 69 s）、T7 94 s、T8 56 s、T4 81 s —— 网络/代理抖动；T5 仍做了 **31 次**连接器调用（`inputTokens 975,095`，`cached 681,216`，127.6 s，10 分）。T5 的 token 成本是下一个值得看的候选。
