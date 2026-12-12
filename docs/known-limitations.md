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
> v3.1.1）。同一天 **N9（用量统计）** 由 `811e25296` 收口翻 ✅，同样移出；**N13（未验证姿态导入）** 也在本轮复核后收口翻 ✅（真窗口 1 passed），一并移出。下表因此是 11 条。

## 一、本轮复核

| id  | 已知限制                                                                               | 结论 | 这次看到什么                                                                                                                                                                                                                       | 依据                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N6  | 最小工具集没有 `fetch`                                                                 | 收窄 | `fetch` 与 `verify` 都已上岗并有真窗口读数（提交 d03bf3d7a、e0895f3f6）；仍欠与四个外部后端工具面等价的对照矩阵。                                                                                                                  | `docs/capability-ledger.json`                                                                                                                                    |
| N8  | 生产组合的计划与审批档位没接线                                                         | 未变 | 生产组合仍是 `createScopedWorkspaceGate(cwd)`（只判路径）；`gate.ts` 的三档与 `ApprovalRequester` 仍无调用方。                                                                                                                     | `docs/capability-ledger.json`                                                                                                                                    |
| N10 | 内建运行时的灰度开关：只剩四后端互切互不回归的矩阵读数                                 | 收窄 | 开关打开后的窗口路径已有读数（`setBuiltinAgent(100%)` 后真窗口跑完一回合并读出用量）；仍缺与四个外部后端互切的矩阵读数。                                                                                                           | `e2e/certification/builtin-agent-usage.spec.ts`                                                                                                                  |
| N16 | R0–R3 复现分级不落库，R3 永不可达                                                      | 未变 | 分级仍不落库，R3 仍不可达；本版新增一条实测结论：`request.declaredComparison` 全应用无赋值 ⇒ R2 对任何用户结构上不可达（docs/evidence/2026-12-08-p11r2-bytes-match-gap.md）。                                                      | `docs/capability-ledger.json`                                                                                                                                    |
| N22 | 图像生成没有界面入口，图像版本不能并排对比                                             | 收窄 | `generate_image` 已接进内置 agent（工具按「能不能真的工作」决定是否注册，提交 78c6c6a74）；仍缺界面入口、预览面板不渲染图像版本、且未向真厂商发过请求。                                                                            | `docs/capability-ledger.json`                                                                                                                                    |
| N24 | 会话虚拟化的判据仍未达（长任务与 DOM 上限缺读数）                                      | 未变 | 虚拟化与 V8 缓存已落地；长任务与 DOM 上限仍缺读数，主进程启动归因仍待运行时探针。                                                                                                                                                  | `docs/capability-ledger.json`                                                                                                                                    |
| N25 | K8s / HF Jobs / Ray 三后端不存在                                                       | 收窄 | Ray 后端已通：真集群作业 `raysubmit_PFsiArUzph2kFpcE` succeeded、调度路径读数 `status=success exit=0 artifact=yes`（6dc4286b0、ca7d9858d）；K8s 与 HF Jobs 仍为零（`ExternalComputeKind` 只有 modal/nvidia_nim/ray）。             | `docs/capability-ledger.json`                                                                                                                                    |
| N28 | 中文临床文档模板：真实模型读技能正文并写成稿这一步没有读数（应用内链路已有真窗口读数） | 收窄 | 真实模型读技能正文并成稿已有读数：真 DeepSeek 真窗口连续两轮 1 passed，四个章标题为 `templates/01-protocol.md` 原话、占位符保留（docs/evidence/2026-12-08-p18-builtin-skill-wired.md）；范围限于前四章，整份 16 章受回合预算限制。 | `resources/skills/zh-clinical-documents/templates/contract.json`、`docs/evidence/2026-12-08-draft-citation-check.md`、`e2e/certification/skill-to-draft.spec.ts` |
| N30 | 离线安装包与内网升级不存在                                                             | 未变 | 公开产物一侧有读数：v3.1.1 dmg 篡改后应用层 `codesign/spctl` exit 1、映像层 `hdiutil attach` exit 1；断网首启仍未能证明（判定来自 syspolicyd 缓存），内网升级仍缺一个更高版本的签名包。                                            | `docs/capability-ledger.json`                                                                                                                                    |
| N31 | 中文临床 benchmark 未公开                                                              | 未变 | 仍无脱敏数据集、判分脚本与公开基线分；仓里的 `benchmarks/*.jsonl` 是跑公共子集的原始日志，不等于本项交付物。                                                                                                                       | `docs/capability-ledger.json`                                                                                                                                    |
| N32 | 全链路验收没有一次贯通读数                                                             | 未变 | 没有一次贯通的真机读数；分段能力里 N30 的断网安装仍未证明、内网升级未做。                                                                                                                                                          | `docs/capability-ledger.json`                                                                                                                                    |
| N35 | 化学工具只有 MCP 这一条通路，且没有界面开关；HTTP 传输只到 parity 级证据               | 未变 | ChemCrow 本体（合成规划 / paper-qa）未接；相似度只有 Morgan(r=2,2048)/Tanimoto 一种口径；许可与依赖体积未核。                                                                                                                      | `docs/capability-ledger.json`                                                                                                                                    |
| N36 | 工具维度记账只能从会话图里的工具活动派生                                               | 未变 | 每工具的 token 归属未做（provider 只按回合报总量）；没有 conversationGraph 的老会话与不落活动的后端不进表；无时间序列；渲染证据来自 jsdom 容器而非打包态窗口。                                                                     | `docs/evidence/2026-12-12-tool-usage-accounting.md`                                                                                                              |

合计：**13 条** —— 8 未变 · 5 收窄 · 0 已修。本表只列仍未验收的条目；复核之后已验收的三条（N5、N9、N13）已移出，能力台账同时是 ✅。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
