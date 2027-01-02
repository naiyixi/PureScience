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
> 本轮复核：**v3.2.9 · 2027-01-02**，针对 v3.2.8 之后的 main。范围 = 能力台账里 7 条未验收项，逐条见 `docs/known-limitations.json`（本轮未移出条目）。早期各版的复核记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N6、N9、N10、N13、N24、N31、N22、N35 等已按规则移出，下表是 7 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N8 | 内置回合的计划审批只在 macOS 有真窗口读数（`PlanReviewBoard` 工具调用级计划板已退役，Session Plan 是唯一计划表面） | 未变 | 本版 11 个提交是 v3.2.9 止血批次（H1–H5）与存储清单修复：H4 只改 `plan-service.ts` 的步骤状态转移（in_progress/blocked 带 notes 可降级 skipped）与拒绝文案，计划审批表面未动（`git diff --name-only v3.2.8..HEAD | grep -ci builtin-agent-plan` = 0），Windows 真窗口读数仍缺。限制文本未变。 |
| N16 | 复现分级不落 Prisma 列（落版本旁衍生文件 `reproduction-grade.json`），R3 永不可达 | 未变 | 本版未改复现分级存储；`grep -rn "reproduction-grade.json" src` 仍 8 处命中、`grep -rn no-third-party-attestation src` 仍 17 处，R3 仍不可达。限制文本未变。 |
| N25 | HF Jobs 后端不存在（K8s 与 Ray 已通并有真集群作业读数） | 未变 | 本版未改外部算力后端；`src/shared/compute.ts` 的 `ExternalComputeKind` 仍为 `modal`、`nvidia_nim`、`ray`、`k8s` 四项，无 HF Jobs。限制文本未变。 |
| N28 | 中文临床模板：协议「整份 16 章」真模型成稿首轮仍可能超过 540 s 轮询预算（安静机器 3 次 2 过 1 超；spec 已改为 540 s + 单次重试，重试通过记为 flaky） | 未变 | 本版未动临床模板线（`git diff --name-only v3.2.8..HEAD | grep -ci clinical` = 0）；协议整份 16 章首轮超过 540 s 轮询预算仍走单次重试。限制文本未变。 |
| N30 | 离线安装包与内网升级：缺整机断网安装的证明与内网升级（更高版本签名包） | 未变 | 本版未动整机断网安装与内网升级证明（`git diff --name-only v3.2.8..HEAD` 对 `offline` 与 `uninstall` 均 0 命中）。限制文本未变。 |
| N32 | 全链路验收：缺整机真断网与内网升级（本机段已贯通） | 未变 | 本版 11 个提交集中在内置 Agent 运行时止血（H1–H5）与存储清单修复，未动全链路断网验收（`offline` 与 `uninstall` 均 0 命中）。仍缺整机真断网与内网升级。限制文本未变。 |
| N36 | 工具维度记账：只覆盖活动已进会话图的回合 | 未变 | 本版未扩工具记账范围（`git diff --name-only v3.2.8..HEAD | grep -ci TokenUsage` = 0）；仍只覆盖活动已进会话图的回合。限制文本未变。 |

合计：**7 条** —— 7 未变 · 0 收窄 · 0 已修。本表只列仍未验收的条目（N5、N6、N9、N10、N13、N24、N31、N22、N35 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
