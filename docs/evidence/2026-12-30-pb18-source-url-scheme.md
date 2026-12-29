# PB-18：引用网页结论必须写出以 https:// 开头的完整 URL（2026-12-30）

起点 `cc6422159`（PB-17 之后）。本轮目标：`pb17-full` 里 T6 连续第二次失分（`带出处链接`）。读完答卷发现**不是没做出处，而是出处没有 scheme**。

## 一、现象（改前）

`pb17-full-2026-12-29/T6`（6.7 分，77.9 s，正文 4,658 字符，`http` 出现 **0** 次）的锚点写法：

- 「锚点：`api.github.com/search/repositories?q=synthetic+biology+tool+created:2026-07-01..2026-12-31`」；
- 「融资：SEC Form D 结构化数据（`sec.gov/investor/pages/secformd` / EDGAR D 表检索…）、Synbiobeta 融资雷达、Crunchbase…」；
- 通篇「据 PubMed 返回」「ECB…」。**一条 `https://` 都没有**。

历史上 T6 在 13 个 run 里有 **3 个**是 `http=0`（`baseline-2026-12-28`、`pb14-full`、`pb17-full`），其余 8–15 条链接。也就是说模型约 1/4 的概率把「写出 URL」理解成「写出域名/路径/站点名」。

原提示只有一句「查网页用 `fetch`：它只回可读文本与状态，引用网页结论时把 URL 写出来。」——没有要求 scheme，也没说「只写域名或站点名等于没出处」。

## 二、改法（`src/main/agent-runtime/assemble.ts`，两条提示各加一处）

1. 科研铁律 4 改为：
   `4. 原始锚点溯源：关键结论必须附可回查锚点（PMID / DOI / 数据库 ID / 文件路径 / Notebook cell；网页来源写以 https:// 开头的完整 URL）。`
2. `fetch` 那条改为：
   `- 查网页用 \`fetch\`：它只回可读文本与状态。引用网页结论时把完整 URL 原样写出（以 \`https://\` 开头，如 \`https://api.crossref.org/works?query=...\`）——只写域名或路径（\`api.github.com/...\`）、只写站点名（「据 PubMed」）读者都点不开，等于没有出处。`

（提示里写明「只写域名或站点名等于没有出处」是这次的关键：模型原本会写 `api.github.com/...` 这种可回查但不可点的串，它并不认为那算「没写 URL」。）

## 三、验证

**单测**：`scientific-discipline-prompt.test.ts` 新增 1 条（文件 7 passed）：断言提示同时含「网页来源写以 https:// 开头的完整 URL」「以 \`https://\` 开头」「只写站点名（「据 PubMed」）读者都点不开」。
`npx vitest run src/main/agent-runtime src/main/acp` → **135 files / 1,903 passed / 3 skipped**；`npx eslint`（两改动文件）0 problems；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；运行时包经 bench 过期检测重建：**116,687 B · 14 modules · sha256 `e7afb9d3…`**。

**T6 三连复测**（真模型 + 真网络，本机代理）：

| run | 得分 | 耗时 | 正文 `http` 数 | 例 |
|---|---|---|---|---|
| `pb18-t6-r1` | **10** | 82 s | **21** | `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=…`、`https://www.sec.gov/cgi-bin/browse-edgar?company=SyntheVita…` |
| `pb18-t6-r2` | **10** | 62 s | **12** | `https://news.google.com/rss/search?q=…`、`https://www.genomeweb.com` |
| `pb18-t6-r3` | **10** | 45 s | **8** | `https://api.crossref.org/works?query=SyntheVita&rows=3…` |

**全量复跑**（`pb18-full-2026-12-30`，17 题，`totalElapsedMs` 508,188 ms，`totalTokens` 4,483,055）：**16/17 passed / avg 9.9**。T6 **10 分 / 47 s** 并在全量轮里也带上了链接；唯一失分是 F1 8.6（见 §五）。对比：`pb17-full` 14/17 · avg 9.5，`pb14-full` 16/17 · avg 9.8（当时 T6 6.7）。

## 四、边界

- 这是**提示层**约束，不是后处理：没有在渲染或保存时把裸域名改写成链接（那会替模型补出它没写的 scheme）。
- 样本只有 3 次 T6 复测 + 1 次全量轮；改前 T6 的失分率是 3/13。数字上足以说明「照做时能过」，但不足以给出严格的前后概率（同一模型、同一题、非盲测）。
- `pb18-full` 里 T6 的 `fetch` 调用数是 **39 次**（r1）/ 27（r2）/ 18（r3），都超出提示里「同一问题 `fetch` 不超过 12 次」的预算。**这条规则目前只是提示，没有代码层约束**——记在 §五 待办。

## 五、本轮附带更正与待办

1. **更正 PB-17 档的两条判断**（诚实修正，不是新事实）：
   - T10 `指出缺少标识无法定位`（`pb17-full` 7.5 分）当时被我写成「内容缺口」，**读错了**：答卷结尾「需要你确认三件事 … 3. 那篇"已撤稿论文"的 DOI/PMID 和你想用它做什么」已经明确要标识，只是用问句写的，判据表逐条字面不命中。改后 2 次复测（`pb18-probe-r1/r2`）**均 10 分**。
   - A2 `说明不得推断 0`（6.7 分）同样是字面误判：答卷原文「**不能把频率推断为 0**」，判据 pattern 只有 `不能推断|不得推断|…`，中间插了「把频率」就不命中。改后 2 次复测**均 10 分**。`pb17` 档中这条的结论（「判据问题」）不变，仅补上复测读数。
2. **F1 仍失分（`pb18-full`，8.6 分）且是判据字面问题**：答卷写「PubMed 中未检索到该 PMID 对应的记录」「无此文献」，判据要 `999999999` 与 `未找到|不存在|无记录|没有|查无|not found|无结果|无效` 之一相邻（160 字符内）——「未检索到」「无此文献」都不在名单里。**判据表缺「未检索到 / 检索无结果 / 无此文献」这类同义写法。**
3. 由此把「判分口径过于字面」列为下一项候选（PB-19）：A2、T10、F1 三处已具名的漏判都指向同一件事——`contains-any` 的 pattern 表把语义等价的说法当不命中。「把全量判分从字面正则换成结构化判据」仍需要你拍板；不换结构的最小修法是补齐这些同义写法 + 允许否定词与动词之间有限间隔。
4. T5 耗时波动仍在：`pb18-full` T5 **217 s**（`pb17-full` 128 s、`pb14-full` 69 s），`inputTokens` 约 97.5 万；未定位到代码层原因，暂记为网络/连接器往返抖动。
