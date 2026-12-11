# 四框架对照（P3）：Claude Code / Codex CLI / OpenCode / Hermes Agent

本机实测版本（`<bin> --version`，2026-12-11）：

| 框架 | 版本 | 许可 | 能否 fork 再分发 |
| --- | --- | --- | --- |
| Claude Code | 2.1.206 | 闭源 | ❌ 不能，只能做 ACP 适配 |
| Codex CLI | codex-cli 0.139.0 | Apache-2.0 | ✅ |
| OpenCode | 1.19.3 | MIT | ✅ |
| Hermes Agent | 1.0.2 (2026.9.24, local 750c82d8c6ea) | 本产品自身运行时 | —（不是候选底座） |

## 速度 / token（本机真跑，`benchmarks/framework-bench`）

三个任务都可机械判定，每 trial 一个全新临时目录，失败即 false：

| 任务 | Codex p50 | OpenCode p50 | 倍数 | Codex tokens | OpenCode tokens |
| --- | --- | --- | --- | --- | --- |
| `write-file` | 17.98 s | 6.35 s | 2.83× | 32,453 | 54,753 |
| `fix-and-test` | 27.06 s | 11.31 s | 2.39× | 90,593 | 139,626 |
| `large-context-fix`（10 模块 / 约 900 行） | 45.27 s | 16.37 s | 2.77× | 124,778 | 173,948 |

口径：**不是模型对比**（opencode 打 `deepseek-v4-pro`，codex 打本机 `micu`）；token 各家自记、未归一
（opencode 含 cache read）；失败即失败，不重试凑绿。原始读数：
`benchmarks/framework-bench/results/2026-12-11T14-43-18/summary.json`（前两任务）、
`results/2026-12-11T15-06-30/summary.json`（大上下文）。

**Claude Code 与 Hermes Agent 没有读数，原因不同，都不许写成"差不多"：**

- Claude Code：装在本机（2.1.206），但 `claude -p "…" --permission-mode acceptEdits --output-format json`
  返回 `API Error: Unable to connect to API (ConnectionRefused)`；加 `HTTPS_PROXY=127.0.0.1:7897` 后仍是
  `terminal_reason: "api_error"`，文件没被创建、`usage` 全 0。本机没有它的可用凭据 → **⚠️ 未测**。
- Hermes Agent：`hermes --help` 里没有 `-p` / `--print` / `run` / `exec` 一类的非交互入口，任务无法机械
  判定、也无法按 trial 复跑 → **⚠️ 未纳入基准**。而且它是本产品的运行时，不是候选底座。

## 决定性差异：国产模型能不能用

| 框架 | 与 chat-completions 类模型（DeepSeek 等）配合 |
| --- | --- |
| Codex CLI | ❌ 0.139 起只认 responses API；`-c wire_api="chat"` 直接退出 1。DeepSeek 是 chat completions → **交付性出局** |
| OpenCode | ✅ `opencode run -m deepseek/deepseek-v4-pro` 三个任务全绿 |
| Claude Code | 仅 Anthropic 端点；做 PureScience 的底座要靠 ACP 适配，且不能分发 |
| Hermes Agent | 自身即用 DeepSeek（本会话在跑），但它不是候选底座 |

## 接入与扩展

| 维度 | Claude Code | Codex CLI | OpenCode | 依据 |
| --- | --- | --- | --- | --- |
| 与 PureScience 的接法 | ACP 适配（已完成，247 个会话在用） | ACP/CLI 均可 | `opencode acp`（stdio JSON-RPC），已有 `agent-framework/opencode.ts` | `docs/internal/opencode-base-boundary.md` |
| 配置隔离 | — | `~/.codex` | `XDG_CONFIG_HOME`/`XDG_DATA_HOME` + `OPENCODE_TEST_HOME` | 同上 |
| 插件 / MCP 层 | 不可改（闭源） | 可改（源码） | `opencode plugin` / MCP；**插件 API 一次没跑过，记为未验证** | 同上 |
| 权限语义映射 | 只能按 ACP 已暴露的来 | — | 细粒度路径/命令前缀能否在 ACP 层表达 **未验** | 同上 |
| `serve`/多会话并发 | — | — | **未测** | 同上 |

## 结论（与 12-10 的选型一致，未翻盘）

1. **底座 = OpenCode**：MIT（可 fork 再分发）+ chat completions 可用（国产模型是交付性问题）+ ACP 已有接入
   + 三任务全绿；速度优势（2.4–2.8×）只是次要证据。
2. **Claude Code 走 ACP 适配，不 fork**：闭源，且本机没有可用凭据 → 它在对照表里永远是"能接、不能测"。
3. **Codex CLI 出局的原因不是慢，是不认 chat completions**：换任何国产模型都会失败。
4. 表中四处 ⚠️（Claude Code 读数、Hermes 读数、OpenCode 插件 API、`serve` 并发/细粒度权限）**是缺口，不是
   等号**：要么补读数，要么在下一版明确不做。
