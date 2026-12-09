# 已知限制复核台账（每版一次，逐条对到能力台账）

> 这份文件回答的是**这一版有没有逐条看过还没做完的能力**。范围由 `docs/capability-ledger.json` 决定：
> 里面状态为 ⚠️ 部分 / ❌ 未做的条目，在这里一条不多、一条不少。机器可读的同一份数据在
> `docs/known-limitations.json`，两者由 `scripts/ci/known-limitations.test.ts` 钉在一起；
> 发布前的门禁是 `node scripts/ci/known-limitations.mjs --version <版本>`（`release.yml` 的
> `Release preflight` 里跑）——没过就不发。
>
> 三种结论：**未变**（这一版没有改动它，说明里写这次看到了什么）、**收窄**（缺口变小了，写清小在哪）、
> **已修**（必须给出提交，并把能力台账同时改成 ✅ —— 修了却让台账继续写「部分」是矛盾，不是修）。
> 同一版 CHANGELOG 里的「已知限制复核」块必须逐条一致；发布页正文由 CHANGELOG 生成，所以这一条
> 同时保证页面与 CHANGELOG 说同一件事。
>
> 本轮复核：**v3.1.1 · 2026-12-08**，针对 v3.1.1 之后的 main（`b8b768bf8`）。这是补记，
> 不是发布当天的复核 —— 那一版发布时没有这份台账。
>
> 2026-12-09 变动：**N5（跨 prompt 不带会话历史）已修**（`fabe97127` 带上历史、`f655fcac5` 修事件归属，
> 真窗口读数在 `docs/evidence/2026-12-09-builtin-conversation-across-prompts.md`），能力台账同步改为 ✅
> ⇒ 按「已验收项不得继续以限制出现」的规则从本表**移出**（不是判它「未变」，也不把 12-09 的修复算进
> v3.1.1）。下表因此是 15 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 | 依据 |
| --- | --- | --- | --- | --- |
| N6 | 最小工具集没有 `fetch` | 未变 | `src/main/agent-runtime/tools.ts` 仍注册 9 个工具，没有 `fetch` | `docs/capability-ledger.json` |
| N7 | Provider 直连没有一次真实请求的读数 | 未变 | 仍只有注入 fetch 的单测；补这条读数要一次真 key，本机没有，按「未复核」记 | `docs/capability-ledger.json` |
| N8 | 生产组合的计划与审批档位没接线 | 未变 | 生产仍传 `createScopedWorkspaceGate(cwd)`，三档与 `ApprovalRequester` 仍无调用方 | `docs/capability-ledger.json` |
| N9 | 用量统计只剩累积 ledger 没人读（请求到界面已接通） | 收窄 | 三处断点接成一条链：请求带 `stream_options.include_usage`、runner 按模型步累加、stop 事件带 `turnUsage`；真窗口 `builtin-agent-usage.spec.ts` **1 passed**，弹层读数 1,234 in / 56 out / 1,290 total。仍缺跨回合累积视图的读者（`UsageLedger` 仍未接线） | `e2e/certification/builtin-agent-usage.spec.ts`、`docs/evidence/2026-12-08-builtin-turn-usage.md` |
| N10 | 内建运行时的灰度开关：只剩四后端互切互不回归的矩阵读数 | 收窄 | 开关打开后的窗口路径已有读数：`builtin-agent-usage.spec.ts` 把 builtin 置 100% 后在真窗口跑完一回合并读出用量（1 passed）。仍缺「与四个外部后端互切、互不回归」的矩阵读数 | `e2e/certification/builtin-agent-usage.spec.ts` |
| N13 | 没有「验签失败仍可选未验证姿态导入」 | 未变 | `importAnyway` / `proceedUnverified` 零命中 | `docs/capability-ledger.json` |
| N16 | R0–R3 复现分级不落库，R3 永不可达 | 未变 | `prisma/schema.prisma` 仍无复现等级列；R3 仍被 `no-third-party-attestation` 挡住 | `docs/capability-ledger.json` |
| N22 | 图像生成没有界面入口，图像版本不能并排对比 | 未变 | 渲染层 `generateImage` / `imageGeneration` 零命中；对比仍只在文件层面 | `docs/capability-ledger.json` |
| N24 | 会话虚拟化的判据仍未达（长任务与 DOM 上限缺读数） | 未变 | 12-06 上移为「部分」后无改动；判据仍缺读数 | `docs/capability-ledger.json` |
| N25 | K8s / HF Jobs / Ray 三后端不存在 | 未变 | `grep -rl 'hf-jobs' src` 零命中 | `docs/capability-ledger.json` |
| N28 | 中文临床文档模板：真实模型读技能正文并写成稿这一步没有读数（应用内链路已有真窗口读数） | 收窄 | 应用内「技能 → 成稿」入口在真窗口读出（`skill-to-draft.spec.ts` `1 passed`：`/` 选技能 → chip → 该回合提示带技能名 → 成稿是模板本身 16 章 / 11 处占位 / 6 键，核验 0 linked · 6 not linked）。仍缺真实模型的一次读数（夹具提供方，需真 key） | `resources/skills/zh-clinical-documents/templates/contract.json`、`docs/evidence/2026-12-08-draft-citation-check.md`、`e2e/certification/skill-to-draft.spec.ts` |
| N29 | 三条公共 benchmark 子集没有真跑 | 未变 | 全仓（除本台账自身）`LitQA` / `CORE-Bench` 零命中 | `docs/capability-ledger.json` |
| N30 | 离线安装包与内网升级不存在 | 未变 | `airgap` / `air-gapped` 在 `src`、`scripts`、`.github` 零命中 | `docs/capability-ledger.json` |
| N31 | 中文临床 benchmark 未公开 | 未变 | 仍无脱敏数据集、判分脚本与基线分 | `docs/capability-ledger.json` |
| N32 | 全链路验收没有一次贯通读数 | 未变 | 分段能力仍未接成一条，贯通读数依旧不存在 | `docs/capability-ledger.json` |

合计：**15 条** —— 12 未变 · 3 收窄 · 0 已修。本表只列仍未验收的条目；复核之后修掉的那一条（N5）已移出，能力台账同时是 ✅。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
