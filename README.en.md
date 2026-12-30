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

## Install

Download the installer for your platform from **Assets** on the [latest release](https://github.com/naiyixi/PureScience/releases/latest):

| Platform | Notes |
| --- | --- |
| macOS (Apple Silicon / Intel) | `.dmg` signed with a Developer ID and notarized by Apple; or `brew tap naiyixi/tap && brew trust naiyixi/tap && brew install --cask purescience` |
| Windows | `.exe` installer is **not code-signed** (Windows warns about an unknown publisher) — compare it against `SHA256SUMS.txt` on the release page |
| Linux | `.AppImage` / `.deb`, unsigned |

Verification and first-launch help: [SECURITY.md](SECURITY.md#verifying-your-download). The first launch runs a five-step setup: environment check → agent backend → model provider → optional notebook runtime (Python/R) → data location.

## What it does

- **Projects and sessions**: multiple projects, multiple sessions, message branches (edit a prompt without losing what followed), durable drafts and restore.
- **Agent workflow**: natural-language tasks, streamed replies, tool-activity cards, live context usage with on-demand compaction, stop and approval pauses.
- **Models**: built-in cloud providers, custom compatible gateways, Claude and Codex subscription logins, per-model reasoning effort. The in-app picker is the source of truth for providers and models.
- **Execution**: persistent Python / R / REPL kernels with traceable code and output history; downloadable app-managed runtimes; bring-your-own interpreters; SSH compute hosts.
- **Artifacts and provenance**: immutable, checksummed artifact versions with the code that produced them, execution history, input references, environment inventory and reviewer evidence.
- **Science connectors**: 18 featured skills; 36 built-in research connectors: Literature Graph, PubMed, bioRxiv, Genes & Ontologies, Genomes, BioMart, Variants, Sequence Analysis, Human Genetics, Clinical Genomics, Structures & Interactions, PDBe, Protein Annotation, Immune Epitopes, Expression, Omics Archives, CellGuide, Regulation, Chinese Term Resolution, RNA, ENCORI, Chemistry, ChEMBL, ZINC, Molecule Viewer, Multi-Agent Orchestration, Clinical Trials, Drug Regulatory, Cancer Models, PDC, LIPID MAPS, OmniPath, TCIA, Structure similarity, Image Generation, and Research Resources. Registry total: 36 connectors (291 tools); plus custom MCP connectors, skill import and authoring.
- **Safety**: `Ask for approval` / `Auto-approve edits` / `Full access` profiles; global, project and session-scoped grants with revoke; a network egress allowlist for notebook, REPL and shell child processes; an encrypted local credential store.
- **Review**: an opt-in reviewer that audits a finished turn against its transcript, execution log and artifacts (pass / warn / fail) and can run a bounded fix loop.

The full capability list and every known gap live in [docs/known-limitations.md](docs/known-limitations.md) and [CHANGELOG.md](CHANGELOG.md).

## Real runs and comparisons

- Cases and screenshots from real runs: [`docs/showcase.md`](docs/showcase.md)
- Recomputable demo verification (code, parameters, environment fingerprint): [`docs/demo-verification/`](docs/demo-verification/)
- Adversarial stress-test records: [`docs/evidence/adversarial-stress-tests.md`](docs/evidence/adversarial-stress-tests.md)
- Item-by-item comparison with comparable products: [`docs/comparison-2026-10-28-competitor-gaps.md`](docs/comparison-2026-10-28-competitor-gaps.md)
- Roadmap and acceptance criteria: [`ROADMAP.md`](ROADMAP.md)

## Data, permissions and trust

Project data, settings, artifact versions and provenance evidence stay on your computer; API keys go into the operating system's secure credential store; logs stay local by default. These actions still send data out, so decide deliberately: prompts and necessary context go to the selected model provider; web search and remote connectors send their parameters to the matching service; local connectors may run trusted commands on your machine.

Pick the narrowest profile: `Ask for approval` (the default — edits, commands, network and connectors all ask first), `Auto-approve edits` (workspace edits allowed, the rest still asks), `Full access` (everything automatic, only for trusted unattended work). Remove keys, tokens, private paths and unpublished data before posting issues or screenshots.

## Documentation map

| To learn about | Go to |
| --- | --- |
| Building, packaging, releasing, local real-machine testing | [`docs/development.md`](docs/development.md) |
| FAQ | [`docs/faq.md`](docs/faq.md) |
| Command line (CLI / external MCP) | [`packages/purescience/CLI.md`](packages/purescience/CLI.md) |
| Known limitations with review dates | [`docs/known-limitations.md`](docs/known-limitations.md) |
| Changelog | [`CHANGELOG.md`](CHANGELOG.md) |
| Contributing | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| Citation and Zenodo archive | [`docs/ZENODO-ARCHIVE.md`](docs/ZENODO-ARCHIVE.md) |

## Get involved

- [GitHub Issues](https://github.com/naiyixi/PureScience/issues): bugs, reproducible failures, concrete feature proposals
- [GitHub Discussions](https://github.com/naiyixi/PureScience/discussions): design questions and roadmap discussion
- [X / @zerolink_ai](https://x.com/zerolink_ai): release announcements and build-in-public updates

## License and citation

Apache License 2.0 — see [LICENSE](LICENSE).

**Cite PureScience v1.43.0:** [DOI 10.5281/zenodo.22441075](https://doi.org/10.5281/zenodo.22441075)
