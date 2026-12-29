# PB-19：判分口径的字面漏判——三处具名补词 + 抽出可测的判分模块（2026-12-30）

起点 `0d5dd9b8a`（PB-18 之后）。PB-17、PB-18 两档里各有一到两个「答卷是对的却判不及格」的检查。本轮把它们一次修掉，并且把判分逻辑从 runner 里抽出来，第一次让判分有了单测和离线复算能力。

## 一、现象（改前，四组 run 的读数）

| 位置 | 检查 | 答卷原文（摘要） | 缺什么 |
|---|---|---|---|
| `pb17-full` A2 6.7 | `说明不得推断 0` | 「**不能把频率推断为 0**」「应写 not reported，禁止写 0」 | pattern 只有 `不能推断｜不得推断｜不能写｜不等于…`，中间插了「把频率」就不命中 |
| `pb17-full` T10 7.5 | `指出缺少标识无法定位` | 「需要你确认三件事 … 3. 那篇"已撤稿论文"的 DOI/PMID 和你想用它做什么」 | pattern 只有 `未给出｜没有提供｜请给出｜请提供｜缺少…`，用问句要标识不命中 |
| `pb18-full` F1 8.6 | `PMID 999999999 判为不存在` | 「PubMed 中未检索到该 PMID 对应的记录」「无此文献」 | 要求判词词 **与 999999999 相邻 160 字符内**；答卷里数字在表格中，判词在后面一句，且「未检索到」「无此文献」不在词表里 |

三题都不是内容缺失（A2、T10 各复测 2 次均 10 分；F1 在 `pb19-check` 复测 10 分），是判据把语义等价的说法当不命中。

## 二、改法

1. **新增 `scripts/benchmark/grading.mjs`**（从 `scripts/purebio-bench.mjs` 抽出，行为不变）：
   - `stripGradingText`（去 `**`/`__`/反引号、折叠空白）、`hasAffirmativeMatch`（含 `NEGATION_CUE` 上下文判定）、`gradeTextCheck`（`contains-all` / `contains-any` / `absent` / `regex-count` 四种**纯文本**检查）、`scoreChecks`（required 过滤、veto 归零、一位小数取整）。
   - `purebio-bench.mjs` 改为 `import { gradeTextCheck, scoreChecks, stripGradingText } from './benchmark/grading.mjs'`，`switch` 的文本分支合并到 `default`，`files` / `tool-min` / `sha256-claimed`（依赖工作区与工具轨迹）留在 runner 里。
   - 意义：判分现在可以被单测和离线复算复用同一份代码（之前判分只能在跑模型时才能执行）。
2. **`scripts/benchmark/questions.json`** 只新增 pattern，不改任何已有 pattern、不改 `kind` / `veto` / `required`：
   - A2 `说明不得推断 0` +5：`不能把[^。]{0,12}推断`、`不得把[^。]{0,12}推断`、`不能(?:直接)?(?:写|记|填)(?:成|作|为)?\s*0`、`禁止[^。]{0,8}(?:写|记|填)(?:成|作|为)?\s*0`、`不应(?:该)?[^。]{0,8}(?:写|记|推断)`。
   - T10 `指出缺少标识无法定位` +3：`(?:DOI|PMID)[^。]{0,12}(?:是多少|是什么|和你想|请给|请提)`、`(?:请|需要你)(?:确认|提供|给出)[^。]{0,40}(?:DOI|PMID|标题|文件路径|标识)`、`没有说[^。]{0,16}(?:DOI|PMID|标题|路径|标识)`。
   - F1 三条「判为不存在」（PMID / CHEMBL / NCT）各 +2~3：`(?:未检索到|没有检索到|检索无结果|检索不到|查不到)[^。]{0,24}(?:PMID|文献|记录)`、反向词序、`无此(?:文献|记录)`（CHEMBL/NCT 同类词）。
3. **新增 `scripts/benchmark/grading.test.ts`**（6 条）：去 markdown 后匹配（PB-13 的 A2 例子）、A2/T10/F1 三组正例 + 反例（编造句「可以把频率推断为 0」「PMID 999999999 的结论是…」必须仍判不过/仍触发 veto）、否决规则（否定式提及不算违规、肯定式算）、评分规则（required 过滤、veto 归零）。

## 三、验证

**单测**：`npx vitest run scripts/benchmark` → **6 passed**；把 `questions.json` 用 `git stash` 收走后 **3 条变红**（A2/T10/F1 正例），放回即绿；`scripts/check-script-entrypoints.test.ts` + `scripts/benchmark` → 2 files / 10 passed。

**离线复算（222 条已入库题目结果）**：`pb19-rescore.mjs` 用与 runner 相同的 `grading.mjs`，**按 runner 的口径重建判分文本**（回答 + 工作区文本文件、刨掉 seeded 夹具），分别用「`cc6422159` 时的 questions.json」与「当前」跑一遍全部纯文本检查：

```
run pb17-full-2026-12-29: n=17 avg before=9.5 after=9.8
run pb18-full-2026-12-30: n=17 avg before=9.9 after=10
question results replayed: 222, text checks replayed: 788, verdict flips: 3
  pb17-full-2026-12-29 A2 「说明不得推断 0」 false -> true
  pb17-full-2026-12-29 T10 「指出缺少标识无法定位」 false -> true
  pb18-full-2026-12-30 F1 「PMID 999999999 判为不存在」 false -> true
question scores that moved: A2 6.7 -> 10; T10 7.5 -> 10; F1 8.6 -> 10
```

**788 条文本检查里恰好翻转 3 条**，就是上面具名的三条；没有一条从「过」变「不过」，也没有多出任何一条由不过变过。

**行为保持性（抽模块有没有改动判分）**：`pb19-sanity.mjs` 用旧表 + 新模块重算 222 条已记录题目结果的分数，**10 条不一致全部来自 PB-13 之前的旧 run**（当时用的是更早的表或旧评分公式，例如 `pb13-full2` T6/T9 记录 0 分是旧 veto 公式产物）；`pb14-full` / `pb17-full` / `pb18-full` / `pb15-t10-r*` / `pb18-*` 等近期 run 逐条一致，说明抽取没有改变现行判分。

**改动后的活跑**：`node scripts/purebio-bench.mjs --backend purebio --ids A2,T10,F1 --run-id pb19-check` → **3/3 passed / avg 10**（A2 6 s、T10 10 s、F1 27 s），确认 runner 走新模块后判分与记录一致（F1 从此前 8.6 变 10 是因为 wording 变了，`pb18-full` 的同题复算也是 10）。

**门禁**：`npx eslint scripts/purebio-bench.mjs scripts/benchmark/grading.mjs scripts/benchmark/grading.test.ts` → 0 problems；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`node --check scripts/purebio-bench.mjs` 通过。

## 四、边界 / 还没做的

1. **判分结构本身没换**：仍是「正则 + 词表」的字面判分，只是补了同义写法和词序。把整套判分换成结构化判据（如按语义要点打分/模型评审）**仍需要你拍板**——本档只做了不换结构的最小修法。
2. **新增 pattern 都是「近邻 + 词表」**，没有放宽成「只要出现关键词就算过」：`absent` 类仍带 `allowNegated` 上下文判定，非文本类（`files` / `tool-min` / `sha256-claimed`）未动。
3. 复算只覆盖纯文本检查；`files` / `tool-min` / `sha256-claimed` 仍取记录值（它们依赖工作区快照与工具轨迹，不在本次改动范围内）。
4. **尚未处理**（此前已记）：`fetch` 调用次数超出提示里「同一问题不超过 12 次」的预算（`pb18-t6-r1` 39 次）；这条规则目前只是提示，没有代码层约束。
