# S7 审计：DeepSeek / 国产开源模型「科研外骨骼」现状（2027-01-01）

定位：对 plan 2026-12-31 v3.2.8 §S7 三条目标逐条对照现有代码。**只写代码里能指到位置的结论**；没做到的写「未做」，不做功能空壳。

## S7.1 思考 / 执行分层路由 —— ⚠️ 部分具备（载体在，自动分层未做）

- 已有：`src/main/function-models/`（`detect.ts` 真调检测、`event-log.ts` 记录按功能路由与回落）与设置页「功能模型」分区（见 `docs/plan-2026-09-30-v1.77.0-M1-slices.md` 验收项：不配功能模型时按默认执行、指向不存在模型名时具名失败）。
- 已有语义：功能是按**用途**（技能自动选择、文献归类等）选模型，每个用途有回落链；不配置时用当前对话模型。
- 未做：按回合阶段（规划 / 复杂推理 / 报告综合 / 独立审稿 vs 批量摘要 / 压缩 / 格式清洗）**自动切换**主模型与轻量模型——目前需要用户在「功能模型」里逐功能指定，没有「阶段 → 功能」映射层。
- 结论：可作为下一版正式实现；本版不宣称完成。

## S7.2 长程证据账本（Evidence Ledger）—— ✅ 已有

- `src/main/agent-runtime/compaction.ts`：
  - `pinned` 条目（用户约束 / 指令）折叠时永不丢弃（第 17-18 行注释）。
  - PB-4：`summarizeFolded` 把被折叠轮次压成**四段固定结构**的 Evidence Ledger，钉在 transcript head（第 48-55 行）；超时 20 s 或缺段时降级为确定性 receipt，不失败回合。
- 待补（非本版改动）：账本细项是否逐项覆盖「已验证事实 + 锚点（PMID/DOI/PDB/数值）、已落盘文件 + 哈希、已排除路径 / 阴性结论」需再做一次实测抽样确认，本文档不替它打勾。

## S7.3 连接器参数容错泛化 —— ⚠️ 仅 UniProt 单点

- 已有：`src/main/connectors/descriptors/genes-proteins.ts` 第 89-140 行附近，PB-17 两重防御——`UNIPROT_FIELD_ALIASES` 字段名别名映射 + UniProt 仍拒参时剔除该字段重试一次并把剔除项回报调用方；有对应单测（`genes-proteins.test.ts` 第 157 行起）。
- 本版已做（2027-01-01）：把该模式抽成共享模块 `src/main/connectors/descriptors/field-recovery.ts` —— `aliasFieldNames`（别名映射 + 去重保序）、`fieldRejectorFromPattern`（按端点错误语法读被拒字段）、`withFieldRecovery`（剔除被端点点名的字段、重试一次并回报 `dropped`；点不到已发字段或剔空则原样抛错）。UniProt 改为调用该模块（行为与原有 PB-17 一致，既有用例全绿）；新增 `field-recovery.test.ts` 5 例（别名/保序、剔参重试、网络错不吞、剔空不重发、点错字段不误判）→ 2 files / 17 passed；`tsc -p tsconfig.node.json --composite false` = 0。
- 未做：把该中间件接入 PubMed / ChEMBL / ClinicalTrials / Ensembl / PDB 等其余 descriptor（各端点错误语法需实测，不盲接）。

## 小结（对照 plan §S7）

| 项 | 状态 | 证据 |
|---|---|---|
| S7.1 分层路由 | 载体已有，自动阶段路由未做 | `src/main/function-models/`、M1-slices 验收项 |
| S7.2 证据账本深化 | 折叠账本 + pinned 已有；细项覆盖待抽样核对 | `compaction.ts` 第 17/48 行 |
| S7.3 参数容错泛化 | 共享中间件已建、UniProt 已迁移；其余端点待实测接入 | `field-recovery.ts`(+`.test.ts`)、`genes-proteins.ts` |
