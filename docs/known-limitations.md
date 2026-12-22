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
> 本轮复核：**v3.2.3 · 2026-12-22**，针对 v3.2.2 之后的 main。范围 = 能力台账里 7 条未验收项，逐条见 `docs/known-limitations.json`（本轮移出 1 条：N35 按 12-21 审计归档收口决定判为已验收，能力台账同时改为 ✅，见 `docs/evidence/2026-12-21-n35-switch-granularity-decision.md`）。早期各版的复核记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N6、N9、N10、N13、N24、N31、N22、N35 等已按规则移出，下表是 7 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N8 | 内置回合的计划审批只在 macOS 有真窗口读数（`PlanReviewBoard` 工具调用级计划板已退役，Session Plan 是唯一计划表面） | 未变 | 本版：`grep -rn PlanReviewBoard src` 0 命中，计划表面仍只有 Session Plan 一套；本版新增的内置化学提示行（`src/main/agent-runtime/assemble.ts` `CHEMISTRY_FIRST_LINE`）不涉计划审批面；限制文本未变：计划审批只有 macOS 真窗口读数。 |
| N16 | 复现分级不落 Prisma 列（落版本旁衍生文件 `reproduction-grade.json`），R3 永不可达 | 未变 | 本版未改复现分级：分级仍落版本旁衍生文件 `reproduction-grade.json`（同版本 history 上限 20 条），R3 仍被 `no-third-party-attestation` 挡死（`grep -rn no-third-party-attestation src` 17 处命中）。 |
| N25 | K8s 与 HF Jobs 后端不存在（Ray 已通并有真集群作业读数） | 未变 | 本版未改外部算力后端：`src/shared/compute.ts` 的 `ExternalComputeKind` 仍为 `'modal' | 'nvidia_nim' | 'ray'`；Ray 真集群作业读数在，K8s 与 HF Jobs 仍为零（HF Jobs 需 Pro/Team/Enterprise 套餐 + token）。；补记（2026-12-22）：K8s 后端已落并取 kind 真集群读数（docs/evidence/2026-12-22-p16-k8s-backend.md），HF Jobs 仍缺 token/套餐未做；判定保持 unchanged，待到下一版复核。 |
| N28 | 中文临床模板：协议「整份 16 章」真模型成稿用例高负载下的对照复测未取（12-13 曾于 300 秒内未等到落盘，未定性；12-21 已对齐用例预算 540 s / 720 s） | 收窄 | 本版：三份剩余模板（伦理/统计分析计划/病例系列）整份全文真模型成稿已取（12/14/12 章、占位符 55/55、61/61、51/51）；协议整份 16 章用例预算对齐另三份整份模板（轮询 540 s / 用例 720 s，`fafdc71e5`）后真模型复跑 1 passed 3.6m（216 s，`bytes=11422 chars=5342 h2=16 placeholders=67/66`，`30bd07509`）；仍缺高负载下的对照复测。；补记（2026-12-22）：安静机器 3 次对照 2 成 1 败（1.2m / 9.7m 超时 / 1.5m），已改为轮询 540 s + 单次重试并实测 attempt1 超时 → attempt2 通过（1 flaky，bytes=8970 chars=3970 h2=16 placeholders=66/66，docs/evidence/2026-12-22-d-wave-closure.md）；判定保持 narrowed，待到下一版复核。 |
| N30 | 离线安装包与内网升级：缺整机断网安装的证明与内网升级（更高版本签名包） | 未变 | 本版 `8ec40142a` 是内置运行时已装卡「更新」键（走同一校验安装通道，真窗口 2 passed 46.2s），不是离线安装包/内网升级；x64 与 arm64 原地升级 3.1.1→3.2.0 读数与坏包被拒读数仍在；仍缺整机真断网安装与内网升级（更高版本签名包）。 |
| N32 | 全链路验收：缺整机真断网与内网升级（本机段已贯通） | 未变 | 本版未动全链路验收：本机段 2026-12-14/15 贯通读数在（真课题 15m44s、km.png 72801 B、log-rank 10.3267、p=0.001311）；仍缺整机真断网（只做到 sandbox-exec 进程树级）与内网升级。 |
| N36 | 工具维度记账：只覆盖活动已进会话图的回合 | 未变 | 本版未动工具维度记账：工具表/模型表/每日活动表导出、每工具 token 归属（`114b75ffd`）与 `(unattributed)` 汇总行（`772053db1` 真窗口读数）在；限制文本仍然成立——只覆盖活动已进会话图的回合（老会话与不落活动的后端不进表）。 |

合计：**7 条** —— 6 未变 · 1 收窄 · 0 已修。本表只列仍未验收的条目（N5、N6、N9、N10、N13、N24、N31、N22、N35 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
