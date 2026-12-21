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
> 本轮复核：**v3.2.2 · 2026-12-19**，针对 v3.2.1 之后的 main。范围 = 能力台账里 8 条未验收项，逐条见 `docs/known-limitations.json`（原 9 条：N22 于 12-21 取齐回退读数后移出，见 `docs/evidence/2026-12-21-n22-restore-no-8mb-cap.md`）。早期各版的复核记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N6、N9、N10、N13、N24、N31、N22 等已按规则移出，下表是 8 条。
> 已验收的 N5、N6、N9、N10、N13、N24、N31、N22 已按规则移出，下表是 8 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N8 | 内置回合的计划审批只在 macOS 有真窗口读数（`PlanReviewBoard` 工具调用级计划板已退役，Session Plan 是唯一计划表面） | 未变 | 本版没有动它（`ea978a559` 退役计划板后计划表面只有 Session Plan 一套，`grep -rn PlanReviewBoard` 0 命中）；`builtin-agent-plan.spec.ts` 10 passed、三档权限门读数在 `builtin-agent-permission.spec.ts`；限制文本仍然成立：只有 macOS 真窗口读数。 |
| N16 | 复现分级不落 Prisma 列（落版本旁衍生文件 `reproduction-grade.json`），R3 永不可达 | 未变 | 本版没有动它：分级落盘在版本旁的 `reproduction-grade.json`、同版本多次检查保留 history（上限 20 条），真窗口重启后读回（`artifact-reproduction-grade.spec.ts`）；R3 仍被 `no-third-party-attestation` 挡死。 |
| N25 | K8s 与 HF Jobs 后端不存在（Ray 已通并有真集群作业读数） | 未变 | 本版没有动它：`ExternalComputeKind` 仍只有 modal/nvidia_nim/ray；Ray 真集群作业 `raysubmit_PFsiArUzph2kFpcE` succeeded 读数在；K8s 与 HF Jobs 仍为零（HF Jobs 需 Pro/Team/Enterprise 套餐 + token）。 |
| N28 | 中文临床模板：整份 16 章（方案）用例负载高时偶发 300 秒不落文件（未定性） | 收窄 | 本版：三份剩余模板（伦理/统计分析计划/病例系列）整份全文真模型成稿已取 —— 12/14/12 章与模板逐条相等、占位符 55/55、61/61、51/51 原样保留、均落成工作区文件（`clinical-draft-real-model.spec.ts` `-g "writes all chapters of"` 2 passed 8.4m + 1 passed 3.6m，`docs/evidence/2026-12-21-n28-three-templates-whole-real-model.md`）；协议整份 16 章那条用例 300 秒偶发不落文件仍未定性。 |
| N30 | 离线安装包与内网升级：缺整机断网安装的证明与内网升级（更高版本签名包） | 未变 | 本版没有动它：x64 与 arm64 原地升级 3.1.1→3.2.0 读数与坏包被拒读数在；仍缺整机真断网安装与内网升级（更高版本签名包）。 |
| N32 | 全链路验收：缺整机真断网与内网升级（本机段已贯通） | 未变 | 本版没有动它：本机段 2026-12-14/15 贯通读数在（真课题 15m44s、km.png 72801 B、log-rank 10.3267、p=0.001311）；仍缺整机真断网（只做到 sandbox-exec 进程树级）与内网升级。 |
| N35 | 化学工具：开关粒度是整机（没有按项目/按会话关） | 收窄 | 本版：化学相似度三种度量仍在（`476d01262`）；12-21 取到 HTTP 传输真窗口读数 —— Claude Code 夹具下 `Routed transports: …,purescience_chemistry=http,…`，经该 http 端点调 `chem_descriptors` 得苯 C6H6 78.114（`chemistry-tools-http.spec.ts` 1 passed 25.9s，`docs/evidence/2026-12-21-n35-chemistry-http-real-window.md`）；开关粒度仍是整机（没有按项目/按会话关）。；12-21 拍板按「面窄低值」审计归档收口、不新增按作用域开关（ask 档可代偿），下个版本复核时移出本表（docs/evidence/2026-12-21-n35-switch-granularity-decision.md） |
| N36 | 工具维度记账：只覆盖活动已进会话图的回合 | 未变 | 本版没有动它：工具表/模型表/每日活动表导出、每工具 token 归属（`114b75ffd`，提案步所报总计 ÷ 该步调用数）与 `(unattributed)` 汇总行（`772053db1` 真窗口读数）在；限制文本仍然成立——只覆盖活动已进会话图的回合（老会话与不落活动的后端不进表）。 |

合计：**8 条** —— 6 未变 · 2 收窄 · 0 已修。本表只列仍未验收的条目（N5、N6、N9、N10、N13、N24、N31、N22 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
