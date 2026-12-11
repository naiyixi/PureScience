# 化学工具入 MCP：RDKit 三项工具，真协议验证（2026-12-11，P2 第一格）

## 做了什么

新增一个独立的 stdio MCP server（`src/main/chemistry/mcp-server.ts`），把三件化学计算暴露成工具：

| 工具 | 作用 | 后端 |
| --- | --- | --- |
| `chem_descriptors` | 规范 SMILES、分子式、分子量、Crippen logP、TPSA、氢键供体/受体、可旋转键 | RDKit |
| `chem_substructure` | 子结构（SMARTS）匹配：命中数 + 重金属原子索引 | RDKit |
| `chem_similarity` | Morgan(r=2, 2048) Tanimoto 相似度 | RDKit |

入口：`--purescience-chemistry-mcp`（与图/PDF/宿主查询等同类，由 `src/main/index.ts` 分流）。它不依赖
应用状态，所以外部客户端（Claude Desktop / 脚本）也能直接拉起。

解释器：优先 `PURESCIENCE_CHEM_PYTHON`，否则在 `python3` / `python` 中挑第一个 `import rdkit` 成功的。
应用自带的运行时环境已经有 **RDKit 2026.03.5**（`runtime/envs/default-python`），不需要新增依赖。

## 怎么证明它是真的

`src/main/chemistry/mcp-server.test.ts` 用 **真实 MCP 协议**（SDK 的 `Client` + `InMemoryTransport`）
连上真正的 server，再调真工具，读真数字：

```
$ PURESCIENCE_CHEM_PYTHON=…/runtime/envs/default-python/bin/python3 \
    npx vitest run src/main/chemistry
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

六条断言（不是"能连上"就算）：

1. 三个工具名与共享常量一致；
2. 苯 `c1ccccc1` → 分子式 `C6H6`、分子量 78.114、TPSA 0、HBD 0、可旋转键 0；
3. 倒着写的乙酸 `OC(=O)C` → 规范 SMILES `CC(=O)O`、分子式 `C2H4O2`（证明是计算而非回显）；
4. 阿司匹林子结构 `C(=O)[OH]` → 命中 1 次，原子索引 `[[10,11,12]]`（RDKit 只报重原子，`[OH]` 的氢不占索引）；
5. 阿司匹林 vs 水杨酸 Tanimoto > 0.4，且明显高于 vs 辛烷（排序正确）；
6. 非法 SMILES `C1CC` → 返回 `invalid SMILES`，**不给假数字**。

**红/绿的证明**：在没有 RDKit 的解释器下（不设 `PURESCIENCE_CHEM_PYTHON`、系统 python 无 rdkit）同一文件
是 `Test Files 1 skipped / Tests 6 skipped`——skip 带原因，不冒充通过。

## 这一格没做到的（明写）

1. **还没接进 agent 会话**。要让它出现在 agent 的工具列表里，需要在会话能力装配处加一类 capability：
   `session-capability-owner` 的 `enabled`/`options` 两份类型、`buildChemistryEnvironment`、框架 descriptor
   的能力声明（`capabilities.includes('…')` 那一层，adopter/resumer 各一处）、以及设置开关。≥8 处联动，
   没做——所以**现在 agent 还用不上它**，只有外部 MCP 客户端能连。
2. **不是 ChemCrow 本体**。ChemCrow 自带合成规划、文献检索（paper-qa）等重工具，许可与依赖体积都未核；
   本版只落了 RDKit 三项确定性的描述符/检索类工具。想接它，先核许可再谈。
3. **没有界面开关**，也没有工具调用记账（用量页看不到 chemistry 调用）。
4. 相似度只报了 Morgan/Tanimoto 一种口径，没有 MACCS/ECFP 变体，也没有"这相似度能推出什么"的口径说明
   ——工具描述里已写"不要当活性预测"，但没有测试守着这句。

## 下一步（按价值排）

1. 把 chemistry 接进会话能力（上面第 1 条那 8 处），并加一条真窗口断言：agent 会话里 `listTools` 能看到
   `chem_descriptors`，调用后返回分子量；
2. 记账：把 chemistry 调用计入用量页（与 3.2.0 的归属台账同一条链路）；
3. 再议 ChemCrow：先核许可（GitHub 仓库 LICENSE + 依赖的 paper-qa/rdkit 版本约束），再决定是包成 MCP 还是
   只借它的工具清单。
