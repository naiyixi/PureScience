# 化学相似度只回一种口径：三种度量 + MACCS 指纹可选（2026-12-16）

## 一 缺口

N35 的复核行写着「相似度只有 Morgan/Tanimoto 一种口径」：`chem_similarity` 只回一个数字
（`{'tanimoto': …}`），指纹写死 Morgan radius 2 / 2048 bits（`src/main/chemistry/tools.ts` 的
`CHEM_SCRIPT`）。用户问「Dice 相似度」或「MACCS keys 相似度」时，工具给不出那个口径；
`tanimoto` 与 `dice` 在二值指纹上**不是同一个数**（Dice 恒 ≥ Tanimoto），报错口径会让数字对不上文献。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `src/shared/chemistry.ts` | 新增 `CHEMISTRY_FINGERPRINT_NAMES = ['morgan', 'maccs']` 与 `ChemFingerprint`；`ChemSimilarityResult` 增 `fingerprint` / `bits` / `dice` / `cosine`（`tanimoto` 保留，旧调用方不改）；工具描述写明默认 Morgan(r=2, 2048)、`"maccs"` 为 166 MACCS keys（RDKit 的 167 位向量）、三个度量同出一对指纹且 Dice 恒 ≥ Tanimoto |
| `src/main/chemistry/tools.ts` | `similarity(smilesA, smilesB, fingerprint='morgan')`：Morgan 或 `MACCSkeys.GenMACCSKeys`，一次算 `TanimotoSimilarity` / `DiceSimilarity` / `CosineSimilarity`（各 round 6 位），返回 `fingerprint` 与 `fp.GetNumBits()`；未知 `fingerprint` 抛 `unknown fingerprint: '<name>'`；`computeSimilarity` 增可选末尾参数 `fingerprint`（`pythonPath` 仍在第三位，签名只加不改） |
| `src/main/chemistry/mcp-server.ts` | `chem_similarity` 入参增可选 `fingerprint: z.enum(CHEMISTRY_FINGERPRINT_NAMES)`，handler 透传；标题改 `Fingerprint similarity (Morgan / MACCS keys)` |
| `src/main/chemistry/mcp-server.test.ts` | 既有排序用例补断言（`fingerprint=morgan` / `bits=2048` / `dice > tanimoto` / `cosine ≥ dice` / 远对也分得开）；新增 3 例：同结构两指纹各三度量 = 1、MACCS 回 `fingerprint='maccs'` + `bits=167`、未知指纹回具名错误 |
| `scripts/chem-mcp-roundtrip.mjs` | 真进程冒烟多打一条 MACCS 读数，PASS 判据增 `fingerprint`/`bits`/三度量单调性 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1212`）

### 真进程（Electron 二进制 + `--purescience-chemistry-mcp` + 真 MCP stdio 客户端 + RDKit 2026.03.5）

`node scripts/chem-mcp-roundtrip.mjs` ⇒ **PASS**（exit 0），逐字：

```
[chem-roundtrip] tools: chem_descriptors,chem_similarity,chem_substructure
[chem-roundtrip] benzene: formula=C6H6 mw=78.114 tpsa=0
[chem-roundtrip] aspirin acid matches: 1 at [[10,11,12]]
[chem-roundtrip] aspirin-vs-salicylic morgan (2048 bits): tanimoto=0.448276 dice=0.619048 cosine=0.625463
[chem-roundtrip] aspirin-vs-salicylic maccs (167 bits): tanimoto=0.73913 dice=0.85 cosine=0.851064
[chem-roundtrip] PASS
```

### 单测（真 RDKit，两个解释器各跑一遍）

| 环 | 读数 |
| --- | --- |
| `PURESCIENCE_CHEM_PYTHON=…/default-python/bin/python3 npx vitest run src/main/chemistry/` | **2 files / 12 passed**（RDKit **2026.03.5**） |
| 同文件 `mcp-server.test.ts`，`PURESCIENCE_CHEM_PYTHON=…/mdff/bin/python npx vitest run …` | **9 passed**（RDKit **2026.09.2**，两版本数字一致） |
| 变异 ① `dice` 改回 `TanimotoSimilarity` | **2 failed / 7 passed**；恢复后 9 passed |
| 变异 ② handler 不再透传 `fingerprint` | **2 failed / 7 passed**；恢复后 9 passed |
| `npx vitest run src/main/agent-framework/app-mcp-names.test.ts` | **168 passed**（工具身份目录不受影响） |
| `tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0 / exit 0** |
| `eslint --no-cache` 五个改动文件 | **0 problems** |
| `npx electron-vite build` | **BUILD_EXIT=0**（built in 6m 32s） |

## 四 边界

1. **没有重跑真窗口 e2e**：`e2e/certification/chemistry-tools.spec.ts` 只走 `chem_descriptors` 与路由层，
   本轮没改路由、没改前端；新参数由真进程 stdio roundtrip（同一个 Electron 入口、同一份构建产物）覆盖，
   真窗口里让假 agent 调一次 `chem_similarity --fingerprint maccs` 的读数**未取**。
2. **没有新增指纹生成器参数**（radius / fpSize / 其它指纹如 RDKit FP、原子对）：本轮只回答「一种口径」，
   `morgan` 仍是 r=2 / 2048 固定，`maccs` 是第二种指纹；再多的指纹类型不在这一格。
3. **`bits` 对 MACCS 报 167**：RDKit 的 `GenMACCSKeys` 返回 167 位向量（bit 0 不用，1–166 是 166 个 MACCS key），
   描述里写「166 MACCS keys（RDKit's 167-bit vector）」，读数里 `bits=167` 是实际向量长度。
4. **N35 仍为「部分」**：台账 gap 的另两条（HTTP 传输只有 parity 证据、开关粒度只有整机）与
   ChemCrow 本体未接都没动；本单元只把复核行里的「相似度只有 Morgan/Tanimoto 一种口径」这一句划掉。
5. **本地 `git push` 仍被 cron 审批拦截**：改动在隔离树提交，未推送。
