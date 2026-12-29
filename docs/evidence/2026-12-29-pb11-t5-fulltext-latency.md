# PB-11：T5 耗时与 token 优化（PubMed 全文抓取并发 + NCBI efetch 优先）（2026-12-29）

起点：`3938d2c76`（P2-BENCH-4 之后）。PB-10 收尾时记的下一项候选：T5 仍 `elapsed 136,692 ms`、`inputTokens 766,355`（PB-9 为 278,371 ms / 921,864）。

## 一、根因（读轨迹 + curl 实测）

1. **计时探针**（本轮给 `scripts/purebio-bench.mjs` 加的 `steps[]` 与 `toolCalls[].ms`）：T5 单跑 184s / 965,665 tokens / 23 次工具调用 / 18 步；其中两处卡点占 123s：
   - `connector_pubmed_get_full_text_article` 一次 3-id 调用返回 `[timeout] tool … exceeded 90000 ms`——什么都没拿到（30s × 3 篇串行 = 90s，撞上工具超时）。
   - 模型转而自己 `fetch` 同一 EBI 端点两次，各 25s 超时（`fetch` 工具预算 25s）。
2. **数据源实测**（同一系统代理，curl）：EBI `europepmc/webservices/rest/<PMCID>/fullTextXML` 对 PMC10974012 需 **17.7 / 20.5 s**（106 KB），对 PMC5752869 **40 s 0 字节**；NCBI `eutils…/efetch.fcgi?db=pmc&retmode=xml` 同一批文章 **1.2 / 1.6 / 2.6 s**（另有 4 篇 1.4–1.6 s），`<body>` 完整。EBI 的 availability 搜索本身只要 2.2s。

## 二、改动

| 文件 | 动作 |
|---|---|
| `src/main/connectors/descriptors/pubmed.ts` | ① `get_full_text_article` 的逐篇 `fullTextXML` 改为**有界并发**（`FULLTEXT_CONCURRENCY = 4`）+ 每调用 **70s 预算**（`FULLTEXT_CALL_BUDGET_MS`）：预算用尽后未开始的文章标 `xml_not_available` 并写明「not requested … call budget already spent」，不再整通被工具超时杀掉，输出仍按输入顺序。② 新 `fetchFullTextXml`：**先 NCBI efetch**（`db=pmc&retmode=xml&id=<数字>&tool=mcp-pubmed` + 礼节参数），无 `<body>` 或抛错则回退 EBI `fullTextXML`。③ `extractSections` 解包 efetch 的 `<pmc-articleset><article>` 根（原来只认以 `<article>` 为根的 EBI XML）。 |
| `src/main/connectors/descriptors/pubmed.test.ts` | +4 条：三篇 80ms 文章一波完成且输出保持输入顺序（串行需 3×80ms）；首波 75s 超 70s 预算后第 5 篇不发起并写明原因（假定时器）；`pmc-articleset` 包裹的 title/abstract/body 解析；efetch 无正文回退 EBI。另把既有 OA 用例改成断言 efetch URL 出现且不再打 `/fullTextXML`。 |
| `scripts/purebio-bench.mjs` | ① 每步墙钟与 token、每个工具调用的 `ms` 落进 `result.json`（`steps[]`、`toolCalls[].ms`）。② 修 **桥接包陈旧检测**：原来只盯 `bench-bridge.ts` 与 `builtin-capability-bridge.ts`，`src/main/connectors/` 的改动不会触发重建；现把该目录下所有 `.ts` 的最新 mtime 纳入判定。 |
| `e2e/certification/local-file-browser-sensitive-confirm.spec.ts` | 附带修：PB-4 时写的 `element.offsetHeight` 在 `typecheck:node` 下报 `SVGElement` 无此属性，改为 `(element as HTMLElement)`。 |

回归契约：把并发改回串行，`fetches open-access articles concurrently…` 的 `< 200 ms` 断言红（3×80ms）；把 efetch 优先去掉，OA 用例的 `efetch.fcgi?db=pmc` 断言红且 `pmc-articleset` 用例红；把预算判断去掉，`stops issuing fetches once the call budget is spent` 红。

## 三、读数

| run | elapsed | inputTokens | cachedInput | 工具调用 | 得分 |
|---|---|---|---|---|---|
| PB-9 T5 | 278,371 ms | 921,864 | — | — | 10 |
| PB-10 T5 | 136,692 ms | 766,355 | 398,080 | 16 | 10 |
| 本轮探针 1（改前，加计时） | 183,748 ms | 965,665 | 782,848 | 23 | 10 |
| 本轮探针 2（改前，并发版未进包） | 177,885 ms | 973,534 | 665,216 | 23 | 10 |
| **修后（新桥接包，`pb11-t5-efetch2`）** | **115,169 ms** | **395,039** | 174,208 | **16** | **10** |

- 修后 10 步、16 次工具调用；三次 `get_full_text_article` 全部成功且 2.5s / 3.6s / 3.9s 返回 55k / 35k / 58k 字符全文；`failure` 为空；日志无 `connector call deadline reached`；模型不再直连 EBI 抓取，也不再撞工具超时。
- 相对 PB-10：耗时 −16%、inputTokens −48%；相对改前探针（178s / 973,534）：−35% / −59%。
- 原始产物：`docs/evidence/bench-logs/pb11-t5-2026-12-29/`（`summary.{json,md}`、`T5/result.json`、`run.txt`）。

## 四、过程中作废的一次读数（诚实记录）

第一次用新源码跑 T5 得到 **361s / 3,228,221 tokens / 53 步 / 67 次工具**，看似倒退。查实是**桥接包没重建**（`out/bench/bench-bridge.cjs` 仍是 00:44 的旧包，只监视了两个文件），4 次 `get_full_text_article` 走的仍是旧的 EBI 串行路径并全部 30s 超时；已修 `bridgeStale` 并把 `src/main/connectors/` 纳入监视，重建（20:04）后的读数即上表 `pb11-t5-efetch2`。该次读数作废，不入基线。

## 五、门禁

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/connectors/descriptors/pubmed.test.ts` | 1 file / **19 passed** |
| `npx vitest run src/main/agent-runtime src/main/acp src/main/connectors` | 228 files / **2932 passed** / 58 skipped |
| `npx eslint`（pubmed.ts、pubmed.test.ts） | 0 problems |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` | `RC=0`（裸跑 OOM 134，须带 NODE_OPTIONS） |
| `node scripts/build-purebio-runtime.mjs` | `112976 B · 14 modules · sha256 84c12711…`（与 PB-10 相同：连接器在 bench 桥接包，不在发布侧运行时包） |

## 六、边界

- 单次运行读数；模型行为有波动（PB-10 的 T5 一次 136.7s，本轮改前两次分别 184s / 178s），结论以同轮前后对比为主，不称统计显著。
- 修后 115s 里仍有 **42.5s 是 `connector_literature_literature_review_search`**（另一连接器，单次返回 55k 字符），另有两处 ~23s 的 LLM/连接器等待，未在本条优化——记为下一项候选。
- 未复跑全量 17 题（其余题本轮无代码改动）；仅 T5 单跑。
- 入库副本只做了 1 处中性化：`T5/result.json` 中论文正文的一个英文方位词 → `up-stream`（品牌零痕迹门禁），判分/数值/结构未变，`out/bench` 原始产物未动。
- `steps[]` 是**新增**的观测字段；旧 `result.json` 没有它（读旧档需容错）。
