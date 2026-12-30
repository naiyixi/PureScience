# PureScience

> 中文 · [English](README.en.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [Français](README.fr.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Русский](README.ru.md) · [繁體中文](README.zh-Hant.md)

[![Download](https://img.shields.io/badge/Download-Latest%20Release-2f9e44?style=for-the-badge&logo=github)](https://github.com/naiyixi/PureScience/releases/latest)
[![Version](https://img.shields.io/github/v/release/naiyixi/PureScience?label=Version&style=for-the-badge&color=4dabf7)](https://github.com/naiyixi/PureScience/releases/latest)
[![License](https://img.shields.io/badge/License-Apache--2.0-4dabf7?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-2f9e44?style=for-the-badge)](https://github.com/naiyixi/PureScience/releases/latest)

![The PureScience workspace — project cards naming the artifact types each holds, with the session list beside them](docs/screenshots/workspace-1.68.0.png)

![A potency chart the agent produced from a real run — EGFR T790M inhibitors, ranked](docs/demo-verification/egfr_t790m_ic50.png)

_From a real run, not a mock-up: the code, parameters and environment fingerprint behind this chart are archived step by step under [`docs/demo-verification/`](docs/demo-verification/)._

**PureScience is a local-first research workbench that keeps every step of your science inspectable.** It runs on your own computer — **macOS, Windows, and Linux** installers ship with every release — connects to the model provider you already use, and turns a plain-language task into an agent session that reads files, runs Python and R, searches the web, and calls scientific data connectors. What comes back is reproducible: reports, tables, and figures linked to the exact activity history that produced them.

Where it differs: agents can say what they actually did in a project, evaluate and author reusable skills, and check figures against publication-grade rules before you see them. Every notebook run is audited, every memory carries its source, and nothing leaves your machine unless you allow it. The deepest coverage today is bioinformatics, computational biology, genomics, structural biology, and drug discovery — **18 featured research skills and 36 built-in scientific connectors** — on an extensible architecture built for more disciplines.

## Maturity and Known Limitations

We label every capability the way we build it: ✅ shipped **and verified on a real machine**; 🚧 partly done, with the gap named; 🗺️ planned. Each claim is traceable to a commit, a real-run log, or a record under `docs/evidence/`.

- ✅ **Shipped and machine-verified**: local-first workspace in Electron (macOS / Windows / Linux); project and session management; selectable agent backends (Claude Code, OpenCode, Codex, CodeBuddy, Hermes, DeepSeek Harness); Python, R and REPL kernels; immutable artifact versions with provenance; 18 featured skills and 36 built-in connectors; opt-in reviewer; encrypted local credential store; nine-language interface.
- 🚧 **Partly done**: Windows installers are not code-signed and Linux packages are unsigned; retrieval is lexical only (no semantic source wired); execution protection has named gaps (shell/background jobs unconfined on some platforms, no write guard on Linux/Windows). The itemised list, with the review date of every entry, lives in [`docs/known-limitations.md`](docs/known-limitations.md).
- 🗺️ **Planned**: see [`ROADMAP.md`](ROADMAP.md).
- Release-by-release changes and evidence: [`CHANGELOG.md`](CHANGELOG.md), [`docs/evidence/`](docs/evidence/).

> 💡 **[PureScience v3.2.7 released](https://github.com/naiyixi/PureScience/releases/latest)** — **Built-in agent iteration (PB-1 to PB-21) plus a UI de-AI pass**: a scientific tool discovery bridge (knowledge search, mounted connectors, `discover_scientific_tools`), a six-rule scientific discipline prompt with a Specialist layer, read-only tool concurrency with provider backoff and a repeat-failure circuit breaker, Evidence Ledger fold summaries and semantic compaction, an autoReview that sends only substance findings to the correction turn, a 17-question scientific benchmark with a container-image reproduction anchor, and 21 fixes located in real sessions — PubMed full text via efetch in parallel, fast-fail on a long Retry-After, a timeout short-circuit, a shell search budget, compaction id collisions, UniProt field mapping, full `https://` source URLs, wording-tolerant grading, identical reads answered with a pointer, and the 12-call `fetch` budget enforced in the runtime.

---

## 安装

从 [最新 Release](https://github.com/naiyixi/PureScience/releases/latest) 的 **Assets** 下载对应平台的安装包：

| 平台 | 说明 |
| --- | --- |
| macOS（Apple Silicon / Intel） | 已用 Developer ID 签名并经 Apple 公证的 `.dmg`；也可 `brew tap naiyixi/tap && brew trust naiyixi/tap && brew install --cask purescience` |
| Windows | `.exe` 安装包**未签名**（会有未知发布者提示），请对照 Release 页的 `SHA256SUMS.txt` 校验 |
| Linux | `.AppImage` / `.deb`，未签名 |

安装包校验与首次启动问题见 [SECURITY.md](SECURITY.md#verifying-your-download)。首次启动有 5 步向导：环境检查 → 选智能体后端 → 连模型供应商 → 可选 Notebook 运行时（Python/R）→ 数据存放位置。

## 能做什么

- **项目与会话**：多项目、多会话、历史消息分支（改写不丢后续）、持久草稿与恢复。
- **智能体工作流**：自然语言任务、流式回复、工具活动卡片、上下文用量与按需压缩、停靠与审批暂停。
- **模型**：内置云厂商、自定义兼容网关、Claude / Codex 订阅登录；按模型选择推理强度。供应商与可用模型以应用内选择器为准。
- **执行环境**：常驻 Python / R / REPL 内核，带可追溯的代码与输出历史；应用托管的可下载运行时；自定义解释器；SSH 计算主机。
- **产物与溯源**：不可变、带校验和的产物版本，连同生成代码、执行历史、输入引用、环境清单与审查证据。
- **科学能力**：18 个精选技能；36 个内置研究连接器 — 36 built-in research connectors: Literature Graph, PubMed, bioRxiv, Genes & Ontologies, Genomes, BioMart, Variants, Sequence Analysis, Human Genetics, Clinical Genomics, Structures & Interactions, PDBe, Protein Annotation, Immune Epitopes, Expression, Omics Archives, CellGuide, Regulation, Chinese Term Resolution, RNA, ENCORI, Chemistry, ChEMBL, ZINC, Molecule Viewer, Multi-Agent Orchestration, Clinical Trials, Drug Regulatory, Cancer Models, PDC, LIPID MAPS, OmniPath, TCIA, Structure similarity, Image Generation, and Research Resources. 注册表合计 36 connectors (291 tools)；另有自定义 MCP 连接器、技能导入与编写。
- **安全与权限**：`每次询问` / `自动批准编辑` / `完全访问` 三档；全局、项目、会话级授权与撤销；笔记本/REPL/Shell 的网络出口白名单；本机加密凭据库。
- **审查**：对完成的回合按其转录、执行日志与产物做可选审查（pass / warn / fail），可跑有限轮修复。

完整能力清单与逐项限制见 [docs/known-limitations.md](docs/known-limitations.md) 与 [CHANGELOG.md](CHANGELOG.md)。

## 真实运行与对比

- 真实跑过的案例与截图：[`docs/showcase.md`](docs/showcase.md)
- 可复核的演示验证（代码、参数、环境指纹）：[`docs/demo-verification/`](docs/demo-verification/)
- 对抗性压力测试记录：[`docs/evidence/adversarial-stress-tests.md`](docs/evidence/adversarial-stress-tests.md)
- 与同类产品的逐项对比：[`docs/comparison-2026-10-28-competitor-gaps.md`](docs/comparison-2026-10-28-competitor-gaps.md)
- 路线图与验收判据：[`ROADMAP.md`](ROADMAP.md)

## 数据、权限与信任

项目数据、设置、产物版本与溯源证据都存在本机；API 密钥存放在操作系统安全凭据存储中；日志默认只在本机。以下操作仍会把数据发到外部，请自行判断：向所选模型供应商发送提示与必要上下文；网络搜索与远程连接器把参数发给对应服务；本地连接器可能在你的电脑上执行受信命令。

选最窄的权限档：`每次询问`（默认，编辑/命令/网络/连接器都先问）、`自动批准编辑`（工作区编辑放行，其余仍问）、`完全访问`（全部自动，仅用于可信的无人值守任务）。公开 issue 或截图前请移除密钥、令牌、私有路径和未发表数据。

## 文档地图

| 想了解 | 去哪 |
| --- | --- |
| 构建、打包、发版、本地真机测试 | [`docs/development.md`](docs/development.md) |
| 常见问题 | [`docs/faq.md`](docs/faq.md) |
| 命令行（CLI / 外部 MCP） | [`packages/purescience/CLI.md`](packages/purescience/CLI.md) |
| 已知限制与复核日期 | [`docs/known-limitations.md`](docs/known-limitations.md) |
| 更新日志 | [`CHANGELOG.md`](CHANGELOG.md) |
| 如何参与开发 | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| 引用与 Zenodo 归档 | [`docs/ZENODO-ARCHIVE.md`](docs/ZENODO-ARCHIVE.md) |

## 参与

- [GitHub Issues](https://github.com/naiyixi/PureScience/issues)：缺陷、可复现失败、具体功能建议
- [GitHub Discussions](https://github.com/naiyixi/PureScience/discussions)：设计问题、路线图讨论
- [X / @zerolink_ai](https://x.com/zerolink_ai)：发布公告与开发进展

## 许可与引用

Apache License 2.0 — 见 [LICENSE](LICENSE)。

**Cite PureScience v1.43.0:** [DOI 10.5281/zenodo.22441075](https://doi.org/10.5281/zenodo.22441075)
