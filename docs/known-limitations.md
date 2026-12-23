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
> 本轮复核：**v3.2.4 · 2026-12-23**，针对 v3.2.3 之后的 main。范围 = 能力台账里 7 条未验收项，逐条见 `docs/known-limitations.json`（本轮未移出条目）。早期各版的复核记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N6、N9、N10、N13、N24、N31、N22、N35 等已按规则移出，下表是 7 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N8 | 内置回合的计划审批只在 macOS 有真窗口读数（`PlanReviewBoard` 工具调用级计划板已退役，Session Plan 是唯一计划表面） | 未变 | 本版只动界面与无障碍：`grep -rn PlanReviewBoard src` 仍 0 命中，Session Plan 仍是唯一计划表面；内置回合代码未动（`git diff --name-only ce575c1d4..HEAD -- src/main/agent-runtime` 为空）。限制文本未变：计划审批只有 macOS 真窗口读数。 |
| N16 | 复现分级不落 Prisma 列（落版本旁衍生文件 `reproduction-grade.json`），R3 永不可达 | 未变 | 本版未改复现分级：分级仍落版本旁衍生文件 `reproduction-grade.json`，R3 仍被 `no-third-party-attestation` 挡死（`grep -rn no-third-party-attestation src` 17 处命中）。 |
| N25 | HF Jobs 后端不存在（K8s 与 Ray 已通并有真集群作业读数） | 收窄 | 本版：K8s 后端已落（`src/main/compute/k8s-runner.ts`），kind 真集群作业读数 `status=success exit=0 artifact=true marker=ps-k8s-dispatch`，面板真窗口 `external-compute-k8s-panel.spec.ts` 17.3s；Ray 真集群读数在；HF Jobs 仍为零（需 Pro/Team/Enterprise 套餐 + token）。限制文本改为只列 HF Jobs。 |
| N28 | 中文临床模板：协议「整份 16 章」真模型成稿首轮仍可能超过 540 s 轮询预算（安静机器 3 次 2 过 1 超；spec 已改为 540 s + 单次重试，重试通过记为 flaky） | 收窄 | 本版：安静机器 3 次协议整份 16 章对照 2 过 1 超（1.2m 过 / 9.7m 超时 / 1.5m 过）；已改为 540 s 轮询 + 单次重试，真失败首轮验证 attempt1 超时 → attempt2 通过（bytes=8970 chars=3970 h2=16 placeholders=66/66，1 flaky exit 0）。限制文本改为首轮仍可能超过 540 s、依赖一次重试。 |
| N30 | 离线安装包与内网升级：缺整机断网安装的证明与内网升级（更高版本签名包） | 未变 | 本版未改更新/离线安装路径（`git diff --name-only ce575c1d4..HEAD -- src/main/update` 为空）；x64/arm64 原地升级 3.1.1→3.2.0 与坏包被拒读数仍在；仍缺整机真断网安装证明与内网升级（更高版本签名包）。 |
| N32 | 全链路验收：缺整机真断网与内网升级（本机段已贯通） | 未变 | 本版未改全链路验收（本机段 2026-12-14/15 读数仍在：真课题 15m44s、km.png 72801 B、log-rank 10.3267、p=0.001311）；仍缺整机真断网（只做到 sandbox-exec 进程树级封网）与内网升级。 |
| N36 | 工具维度记账：只覆盖活动已进会话图的回合 | 未变 | 本版仅把 Token usage 面板外层改成设置卡片表面（`TokenUsagePanel.tsx` +4/−1，无数据逻辑改动），工具表/模型表/每日活动表导出、每工具 token 归属与 `(unattributed)` 汇总行读数仍在；限制文本仍然成立——只覆盖活动已进会话图的回合。 |

合计：**7 条** —— 5 未变 · 2 收窄 · 0 已修。本表只列仍未验收的条目（N5、N6、N9、N10、N13、N24、N31、N22、N35 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
