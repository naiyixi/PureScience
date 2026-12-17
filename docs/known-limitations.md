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
> 本轮复核：**v3.2.1 · 2026-12-15**，针对 v3.2.0 之后的 main（`848149b83`）。范围 = 能力台账里 12 条未验收项，
> 逐条见 `docs/known-limitations.json`。v3.1.1 的补记与 v3.2.0 的复核分别记在 CHANGELOG 对应版本的「已知限制复核」块里；
> 已验收的 N5、N9、N13 已按规则移出；N24 于 2026-12-16 取齐 P15 判据读数后也移出，下表是 12 条。

## 一、本轮复核

| id | 已知限制 | 结论 | 这次看到什么 |
| --- | --- | --- | --- |
| N6 | 最小工具集没有 `fetch` | 未变 | 本版没有动它：`fetch` 与 `verify` 仍只在内建最小工具集（d03bf3d7a、e0895f3f6），与四个外部后端工具面等价的对照矩阵仍缺。 |
| N8 | 生产组合的计划与审批档位没接线（只判路径） | 未变 | 本版没有动它：生产组合仍是 `createScopedWorkspaceGate(cwd)`（`runtime-composition.ts:439`），`gate.ts` 的三档审批仍只在单测里被构造。 |
| N10 | 内建运行时的灰度开关：只剩四后端互切互不回归的矩阵读数 | 未变 | 本版没有动它：`setBuiltinAgent(100%)` 后的窗口读数仍在；与四个外部后端互切的矩阵仍未测。 |
| N16 | R0–R3 复现分级不落库，R3 永不可达 | 未变 | 本版没有动它：分级仍不落库（`reproducibility-service.ts` 按需算），R3 仍被 `no-third-party-attestation` 挡死。 |
| N22 | 图像版本回退单次上限 8 MB（更大的版本以 too-large 具名拒绝） | 收窄 | 显式出图入口已落（composer「+」→ Generate image 对话框 → POST /images/generations → finalized Version；假 provider 真窗口 1 passed 32.4s，同文件名再生成即 v2）；真实 Zhipu cogview-3-flash 真窗口 1 passed 40.5s（zhipu_probe.jpg 32,443 B / image/jpeg / 10.7 s）；仍缺：回退单次上限 8 MB。见 `docs/evidence/2026-12-16-n22-explicit-image-entry.md`。 |
| N25 | K8s / HF Jobs / Ray 三后端不存在 | 未变 | 本版没有动它：`ExternalComputeKind` 仍是 `modal | nvidia_nim | ray`（`src/shared/compute.ts:102`），K8s 与 HF Jobs 仍不存在。 |
| N28 | 中文临床文档模板：真实模型读技能正文并写成稿这一步没有读数（应用内链路已有真窗口读数） | 收窄 | 真模型整份 16 章成稿有读数（2026-12-14：`bytes=9629 chars=4223 h2=16 placeholders=66/66`、`profile=full`），旧「回合预算」结论撤回（07fadaba2）；仍缺伦理/统计分析计划/病例系列三份的真模型成稿（只有离线 `--check`）。 |
| N30 | 离线安装包与内网升级不存在 | 未变 | 本版没有动它：断网首启仍只有 syspolicyd 缓存判定、内网升级仍缺一个更高版本的签名包；篡改读数仍是 v3.1.1 dmg。 |
| N31 | 中文临床 benchmark 未公开（无脱敏数据 / 判分脚本 / 基线分） | 未变 | 本版没有动它：仍无脱敏数据集、判分脚本与公开基线分（`benchmarks/*.jsonl` 是公共子集原始日志）。 |
| N32 | 全链路验收没有一次贯通读数 | 收窄 | 本机段一次贯通已取到读数（2026-12-14/15，打包版 v3.2.0）：镜像包逐字节对 feed → 断网等效首启 → 真课题 15m44s（km.png 72801 B、log-rank 10.3267）→ 导出 83532 B → 仓库外 `env -i` 零依赖校验 ok → 导入后界面「运行重放」判「逐字节一致」；仍缺整机真断网（只做到进程树 OS 级禁网）与内网升级。 |
| N35 | 化学工具只覆盖 RDKit（描述符/子结构/相似度），没有 ChemCrow；HTTP 传输只到 parity 级证据 | 收窄 | 界面开关已落（053fbb919，设置 → 工具）；RDKit 描述符/子结构/相似度 MCP server 接进会话（929fe829a、472a405c0）；仍缺 ChemCrow 本体、相似度只 Morgan/Tanimoto 一种口径、HTTP 传输只有 parity 证据。 |
| N36 | 工具维度记账只能从会话图里的工具活动派生 | 未变 | 本版没有动它：记账只从会话图里的工具活动派生（857afba58 起），每工具 token 归属未做，老会话与不落活动的后端不进表。 |

合计：**12 条** —— 8 未变 · 4 收窄 · 0 已修。本表只列仍未验收的条目（N5、N9、N13 已验收移出，能力台账同时是 ✅）。

## 二、这一栏不做什么

- 不判断「这条限制重不重要」，也不排优先级 —— 那是排期档与 issue 台账的事；
- 不证明复核者读懂了代码：`未变` 需要写出这次看到的读数，`已修` 需要提交且台账同步，但「看得够不够细」
  机器判不了，也不假装能判；
- 不用「0」表示没测：N7 这种拿不到读数的格写「未复核」并写明原因。
