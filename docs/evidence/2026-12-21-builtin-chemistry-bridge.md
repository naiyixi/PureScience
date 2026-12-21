# 内置 PureBio-agent 接上化学工具（RDKit）：与 notebook 同一 stdio 桥（2026-12-21）

## 背景

用户说「之前说可以参考 ChemCrow 等魔改成自己的 Agent」。上一个提交（`032ee75da` / `64fe9543c`）给内置运行时
接上了会话笔记本（ChemCrow 式「真实计算」的载体），但 ACP 路径的另一个真实计算服务器——化学 MCP（RDKit 描述符 /
子结构 / 相似度）——仍只挂给外部框架；内置回合的工具表里没有 `chem_descriptors` 等，问分子式/分子量只能靠模型回忆。

## 改法

- `src/main/acp/builtin-notebook-bridge.ts` 重构成通用 `openBuiltinStdioBridge`（entry + 旗标 + allowlist +
  env 覆盖 + label，错误串 `<label> MCP bridge failed: …`），在它上面保留 `openBuiltinNotebookBridge` 并新增
  `openBuiltinChemistryBridge`：旗标 `CHEMISTRY_MCP_SERVER_ARG`，白名单 `chem_descriptors` / `chem_substructure` /
  `chem_similarity`（各 120 s），`pythonPath` → 子进程 env `PURESCIENCE_CHEM_PYTHON`。
- `src/main/acp/runtime-composition.ts` builtinTurn：与 notebook 桥同一位置、同一开关语义（`chemistryToolsEnabled()`
  + `mcpEntryPath`），受管 Python 存在时 pin `pythonBin(envPrefix(runtimeRoot(resolveDataRoot()), DEFAULT_PY_ENV))`
  （与 ACP 路径同一规则），否则不 pin 让服务器自己探测；桥失败只记 `builtin chemistry bridge unavailable` 警告；
  `extraTools = notebook 工具 + chemistry 工具`；`finally` 一起关闭；运行时不认识 `extraTools` 时记
  `builtin runtime ignored chemistry tools`。
- `src/main/agent-runtime/assemble.ts`：`extraTools` 含 `chem_descriptors` 时系统提示追加「分子式/描述符/子结构/相似度
  用 chem_* 让 RDKit 算，不要凭记忆报数值」。
- `src/main/agent-runtime/gate.ts`：`TOOL_CAPABILITIES` 加 `chem_descriptors/chem_substructure/chem_similarity: 'execute'`
  （各起一个受管解释器计算；ask 档走现有审批卡，full 档放行）。
- 重打运行时 bundle：**89,512 B · 14 modules · sha256 `83ea0f3f113add99efc8d67ad90cfa3228a769f809d2dcf21b4fc961900bd302`**。

## 验证

- 单测 `builtin-notebook-bridge.test.ts` 新增第三条：`openBuiltinChemistryBridge` 对假 MCP（`FAKE_MCP_MODE=chemistry`）
  只暴露三个 chem 工具（无 `notebook_execute`），调 `chem_descriptors` 得 `C6H6` / `78.114`，且子进程 env 收到
  `PURESCIENCE_CHEM_PYTHON=/opt/example/python3`。桥测试 **3 passed**；`assemble.test.ts` + `gate.test.ts` +
  `runtime-composition-wiring.test.ts` + 桥 = **4 files / 31 passed**；`typecheck:node` rc=0；eslint 0。
- **真窗口** `e2e/certification/builtin-agent-notebook-tool.spec.ts` 新增第三条用例（stub 模型发出
  `chem_descriptors { smiles: "c1ccccc1" }`；`PURESCIENCE_CHEM_PYTHON` 由 spec 的 `beforeAll` 经
  `scopeEnvironmentToThisSpec` 指到本机受管环境；E2E 临时根不装 RDKit 时改为断言工具报告
  `RDKit is not available`）。三条用例一次跑 **3 passed (2.7m)**。读数：
  - 内置回合向模型提供的工具名含 `chem_descriptors,chem_similarity,chem_substructure`（以及 notebook 10 个）。
  - 返回给模型的工具结果（真 RDKit）：`{"canonicalSmiles":"c1ccccc1","formula":"C6H6","molecularWeight":78.114,
    "logP":1.687,"tpsa":0,"hBondDonors":0,"hBondAcceptors":0,"rotatableBonds":0}`。
- 首跑红是环境前提而不是产品：E2E 临时根 provision 出来的 Python 没有 RDKit，而桥按 ACP 同一规则 pin 了受管解释器；
  改为与 `chemistry-tools.spec.ts` 同样的 env 指针（且本用例不再先 provision，避免受管空环境抢先）后通过。

## 边界

- 与 notebook 桥相同：需要新版 bundle（`extraTools`）才在内置运行时生效；已装旧运行时的升级入口是上一提交的「更新」键。
- 全局关闭化学工具（设置 → Tools）时，内置回合也不桥、不广告 chem_* 工具（与 ACP 路径同样 `chemistryToolsEnabled()`）。
- 按项目/按会话关闭化学工具的粒度仍未做（N35 的剩余缺口，本轮未动）。
