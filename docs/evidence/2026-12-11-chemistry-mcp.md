# 化学工具入 MCP：RDKit 三项工具，真协议验证（2026-12-11，P2 第一格）

## 做了什么

新增一个独立的 stdio MCP server（`src/main/chemistry/mcp-server.ts`），把三件化学计算暴露成工具：

| 工具                | 作用                                                                     | 后端  |
| ------------------- | ------------------------------------------------------------------------ | ----- |
| `chem_descriptors`  | 规范 SMILES、分子式、分子量、Crippen logP、TPSA、氢键供体/受体、可旋转键 | RDKit |
| `chem_substructure` | 子结构（SMARTS）匹配：命中数 + 重金属原子索引                            | RDKit |
| `chem_similarity`   | Morgan(r=2, 2048) Tanimoto 相似度                                        | RDKit |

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

## 第二格：接进会话能力（已做）

按 figure/query 的同款接缝，加了一类 `chemistry` capability，共 9 处：

| 位置                                                               | 改动                                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `CURRENT_PRIMARY_CAPABILITIES`                                     | 追加 `'chemistry'`（策略白名单，`policyAllowsSessionCapability` 认它）                                  |
| 能力快照 `enabled`（类型 + 返回值）                                | `chemistry: framework.acceptsStdioMcp && options.chemistry && 策略允许`                                 |
| `buildStdioServers`                                                | 追加 `createChemistryMcpServerConfig({ command, entryPath, pythonPath })`                               |
| `buildHttpServers`                                                 | 类型里带上该字段并注明"HTTP 主机无法托管本地解释器子进程，只走 stdio"                                   |
| 两处调用点                                                         | 传 `chemistry: chemistryAllowed`                                                                        |
| descriptor 的 `capabilities` 推导                                  | `hasServer(CHEMISTRY_MCP_SERVER_NAME)` → `'chemistry'`                                                  |
| `SessionCapabilityChemistryOptions` / `AcpRuntimeChemistryOptions` | 新类型（`mcpEntryPath` / `mcpCommand?` / `pythonPath?`）                                                |
| `runtime-base-composition` / `runtime-composition`                 | 透传 + 用 `pythonBin(envPrefix(runtimeRoot(resolveDataRoot()), DEFAULT_PY_ENV))` 指向托管环境里的解释器 |

单测：`session-capability-owner.test.ts` 新增「attaches the chemistry server with the managed interpreter
and no RPC lease」——断言 descriptor 的 `capabilities == ['chemistry']`、`canonicalMcpServerNames ==
['purescience_chemistry']`、以及真正交给 ACP 的 server 配置带 `args: [... '--purescience-chemistry-mcp']`
和 `PURESCIENCE_CHEM_PYTHON`。这条在接线之前是红的（字段不存在，`provision` 直接不含该 server）。

## 第三格：按生产入口真跑一遍（已做）

`scripts/chem-mcp-roundtrip.mjs`：用**应用自己的 Electron 二进制**（`ELECTRON_RUN_AS_NODE=1`）+ 构建产物
`out/main/index.js` + `--purescience-chemistry-mcp` 启动，再拿真 MCP 客户端走 stdio 握手、调三个工具：

```
$ node scripts/chem-mcp-roundtrip.mjs
[chem-roundtrip] tools: chem_descriptors,chem_similarity,chem_substructure
[chem-roundtrip] benzene: formula=C6H6 mw=78.114 tpsa=0
[chem-roundtrip] aspirin acid matches: 1 at [[10,11,12]]
[chem-roundtrip] aspirin-vs-salicylic tanimoto: 0.448276
[chem-roundtrip] PASS
```

这一条堵的是单元测试堵不住的三种坏法：入口路径写错、argv 旗标没到、Electron 二进制不肯当 node 用。

## 第四格：活会话里 agent 真的看到并调到了（已做，真窗口）

`e2e/certification/chemistry-tools.spec.ts` + fixture 的 `CHEMISTRY_PROBE_PROMPT`：起真窗口、配假 agent、
发一句 "Verify the chemistry tools."，fixture 收到后**连上应用路由给它的 MCP server**，先 `listTools`，再
真调 `chem_descriptors`，把结果拼进回复：

```
$ npx playwright test e2e/certification/chemistry-tools.spec.ts
[chemistry] Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene C6H6 78.114
  ✓  1 … (14.6s)
```

这一条是三次红换来的，每次红的成因都不同，都记在这里：

1. 首跑：`benzene undefined undefined` —— 工具被调用了但没返回字段；
2. 把原始 payload 打出来后现形：`{"error":"RDKit is not available: no Python interpreter with the rdkit
module was found."}` —— e2e 用的是**临时 storage root**，里面没有托管 Python 环境，而组合层当时无条件
   把「托管环境的解释器路径」传给服务器，等于指着一个不存在的文件；
3. 修法分两半：① `runtime-composition` 只在**路径真的存在**时才 pin（`existsSync`），否则让 resolver 回退
   到 env → PATH（生产上"没装 RDKit"和"指了个空路径"从此是两件事）；② spec 在临时 root 下把
   `PURESCIENCE_CHEM_PYTHON` 指向本机托管环境，并注明解释器是本 spec 的前提、不是被测对象。

## 记账：先查清了底，不是"接一下就行"

原本以为"化学调用计入用量页"是接线活。查过之后必须先说清事实：`src/main/storage/usage.ts`（392 行）里
**没有任何 per-tool / per-server 的记账字段**——3.2.0 的"Usage 记名"记的是"这次请求由哪个框架、哪个模型
发出"，不是"调了哪个工具"。所以"化学调用出现在用量页"不是接线，是**新功能**（要设计一张工具维度的账：
字段、去重口径、与 turn 的关联、UI 分组）。

本轮做到的是它的**前置条件**：`purescience_chemistry`/三个工具在命名层可解析（
`appMcpServerAliases` 接受 `purescience-chemistry` 旧拼写，`resolveCanonicalMcpToolIdentity` 归一到
`purescience_chemistry/chem_descriptors`），并有断言钉住（`app-mcp-names.test.ts`）。权限目录刻意**不收**
chemistry——那是"闭的 v1 66 条清单"，跟着 figure/reviewer 一起排除，且用断言把排除本身钉住，防以后
"顺手都声明了"。

## 这一格没做到的（明写）

0. **工具维度的记账没有做**：没有这张账，也没有 UI（见上一节：这是新功能，不是接线）；
1. **没有界面开关**：`chemistry` 跟着 `acceptsStdioMcp` 自动挂载，用户不能单独关掉它；
2. **HTTP 那条路只有单测级的证据**（`registerChemistry` + parity 计数），没有"http 框架的会话真调到工具"
   的真窗口读数——本轮真窗口走的是 stdio（假 agent 走 stdio）。
3. **不是 ChemCrow 本体**。ChemCrow 自带合成规划、文献检索（paper-qa）等重工具，许可与依赖体积都未核；
   本版只落了 RDKit 三项确定性的描述符/检索类工具。想接它，先核许可再谈。
4. **没有界面开关**，也没有工具调用记账（用量页看不到 chemistry 调用）。
5. 相似度只报了 Morgan/Tanimoto 一种口径，没有 MACCS/ECFP 变体，也没有"这相似度能推出什么"的口径说明
   ——工具描述里已写"不要当活性预测"，但没有测试守着这句。

## 下一步（按价值排）

1. 把 chemistry 接进会话能力（上面第 1 条那 8 处），并加一条真窗口断言：agent 会话里 `listTools` 能看到
   `chem_descriptors`，调用后返回分子量；
2. 记账：把 chemistry 调用计入用量页（与 3.2.0 的归属台账同一条链路）；
3. 再议 ChemCrow：先核许可（GitHub 仓库 LICENSE + 依赖的 paper-qa/rdkit 版本约束），再决定是包成 MCP 还是
   只借它的工具清单。

## 2026-12-12 补记：真窗口 spec 在干净 runner 上必须能判

Nightly 的 P0 认证第一次跑到这一步就红了，唯一失败项是 `e2e/certification/chemistry-tools.spec.ts`：

```
[chemistry] Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene
  {"error":"RDKit is not available: no Python interpreter with the rdkit module was found. Set PURESCIENCE_CHEM_PYTHON to an int…"}
1 failed | 148 passed (55.4m)
```

也就是说：这个 spec 原本把「本机装了 RDKit」当成硬前提。它因此**在任何干净 runner 上必然红**，
而它真正要证的那件事——「应用把 chemistry 服务器挂给了会话，agent 连上后看得到三个工具、调得动」——
根本不需要解释器。把前提塞进断言只会让这条门禁变成噪声。

现在分成两支，断言都不放宽：

- 有解释器（本机）：照旧断言苯的真实读数 `C6H6` / `78.114`；
- 没有解释器（干净 runner）：断言工具把原因如实报出来（`RDKit is not available`），
  而不是编一个分子量。数字的判据仍由 `mcp-server.test.ts`（真 RDKit 单测）与本机
  `scripts/chem-mcp-roundtrip.mjs` 各自提供。

本机复跑（有解释器这一支）：`[chemistry] … benzene C6H6 78.114`、**1 passed (21.0s)**。
另一支的读数等下一次 Nightly 的 P0 作业给出——不在本机伪造。

顺带：`scripts/chem-mcp-roundtrip.mjs` 也从离线门禁里摘了（`kind: "manual"`），因为它在没有
解释器的机器上 exit 2；同一条道理，门禁只跑在任何机器上都成立的行。

### 另一支的读数（2026-12-12，CI 给的，不是本机）

Nightly `48986476475`（`27ce0df22`）的 macos-arm64 作业跑到了没有解释器这一支，并整条转绿：

```
[chemistry] Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene {"error":"RDKit is not available: …
[chemistry] no interpreter with rdkit on this machine — asserting the reported cause
1 passed (25.9s)
```

同一次作业的门槛读数：`P0_OUTCOME: success`、`A11Y_OUTCOME: success`、`MACOS_SMOKE_OUTCOME: success`；
整个 Nightly（Verify + 四个平台构建 + publish）**全绿**——这是 3.2.0 之后第一次 Nightly 通过。
