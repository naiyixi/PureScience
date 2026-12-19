# 底座与化学能力的对外口径：接的是 ACP，不是「魔改」别人（2026-12-19）

2026-12-10 的六条用户反馈里，第 4 条是「为何要基于 Claude Code / ChemCrow 等魔改」。这一格不是代码
缺陷，是对外叙事没有落档：说清「我们到底站在什么上面、改了什么、没改什么」。以下每句都能在仓库里
找到对应读数。

## 一句话口径

**PureScience 不改 Claude Code，不碰 ChemCrow：外部智能体全部经 ACP 协议接入（原样进程、只做协议适配），
自己的智能体循环是自研的 PureBio-agent；化学能力是自己的 MCP 服务器与工具，不 fork 第三方化学 agent。**

## 拆开说

| 对象 | 实际关系 | 依据 |
| --- | --- | --- |
| OpenCode | 外部底座（MIT，可 fork 再分发；chat completions 可用；ACP 已有接入）。**当前没有被改**，以独立二进制接入 | `docs/evidence/2026-12-11-four-framework-comparison.md`：底座结论 1；`src/main/agent-framework/opencode.ts` |
| Claude Code | **闭源，只做 ACP 适配，不能 fork 也不能再分发**；本机没有可用凭据 → 对照表里「能接、不能测」 | 同上：结论 2、框架表「许可」列 |
| Codex CLI | Apache-2.0 但 0.139 起只认 responses API，不认 chat completions（国产模型会失败）→ **交付性出局**，不是慢 | 同上：结论 3 |
| Hermes Agent / DeepSeek Harness | 经 ACP 接入的外部框架；MCP 传输按各自接受的通道给（Hermes 走 Streamable HTTP、DeepSeek Harness 走 stdio）。真窗口会话已取读数（笔记本出现 + 执行记录） | `docs/evidence/2026-12-18-hermes-deepseek-harness-mcp.md`、`docs/evidence/2026-12-19-hermes-deepseek-harness-real-window-session.md` |
| PureBio-agent | **我们自己的智能体循环**（内置运行时），不是任何外部 CLI 的 fork；可下载运行时件，不内置进安装包 | `docs/evidence/2026-12-18-purebio-runtime-unbundled.md` |
| ChemCrow | **本体未接**（台账 N35 的边界原文）。化学能力 = 自建化学 MCP 服务器（描述符、子结构、相似度等工具），不 fork 也不包壳第三方化学 agent | `docs/capability-ledger.md` N35 行；`docs/evidence/2026-12-11-chemistry-mcp.md` |

## 为什么不是「魔改」

1. **协议边界**：外部 CLI 作为独立进程按 ACP 应答，PureScience 只实现 ACP 客户端与能力映射（权限档、
   MCP 服务器注入、工具身份归一）。不改它们的源码、不重打包它们的二进制。
2. **可替换**：正因为是协议接入，同一套界面能并列 OpenCode / Codex / Claude Code / Hermes /
   DeepSeek Harness / 自研 PureBio-agent，并由设置页卡片切换（`agent-backend-switching*.spec.ts` 真窗口
   矩阵）。
3. **化学不是壳**：化学工具是我们的 MCP 服务器里的真实实现（RDKit 描述符 / 子结构 / 相似度已取证），
   ChemCrow 只是被拿来对照过的同类系统，既没被 fork 也没被接入。

## 边界（这一格没做的）

- 这是口径归档，没有产品代码改动。
- 对外文案（官网、README 的介绍段）本轮**没有**改；若要把上面的口径写进官网/FAQ，是下一件小事。
- Claude Code 在本机仍无可用凭据，「能接、不能测」；它的读数缺口在 `2026-12-11-four-framework-comparison.md`
  里保持具名。
