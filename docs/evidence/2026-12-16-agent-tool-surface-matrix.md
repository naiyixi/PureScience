# 四个外部后端与内置运行时的工具面对照矩阵（2026-12-16）

对应能力台账 N6 的最后一格缺口：`docs/known-limitations.json` 里 N6 的 note 写着「仍欠与四个外部后端工具面
等价的对照矩阵」。本文件把矩阵落下来，数据来自**各 CLI 实际发给模型的那份 `tools` 数组**（本地 mock 端点
逐请求抓下来的请求体），不是从文档或 `--help` 抄的。

## 一 读数怎么取的

本机实测版本（`<bin> --version`，2026-12-16）：

| 后端 | 版本 | 框架 id |
| --- | --- | --- |
| Claude Code | 2.1.206 (Claude Code) | `claude-code` |
| Codex CLI | codex-cli 0.139.0 | `codex` |
| OpenCode | 1.19.3 | `opencode` |
| CodeBuddy | 2.179.2 | `codebuddy` |
| 内置运行时（PureBio-agent） | v3.2.1 树 `src/main/agent-runtime/tools.ts` | `builtin` |

方法：本机起一个只记录、只回最小成功响应的 mock 模型端点（`127.0.0.1`），把各 CLI 的 base URL 指向它，
各跑一句 `"reply ok"`；复制出请求体里的 `tools` 数组。四家都跑在新的空 `HOME` 下（无用户配置、无 MCP、
无插件），只读本机安装的 CLI，不改它们的全局配置。命令：

| 后端 | 命令（环境变量略去 mock 值） | 抓到的 POST |
| --- | --- | --- |
| Claude Code | `claude --print --model claude-mock --output-format json "reply ok"`（`ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY`） | `/v1/messages?beta=true`，`tools` 25 条 |
| Codex CLI | `codex exec --skip-git-repo-check -s workspace-write -c model=mock-model -c model_provider=mock -c model_providers.mock.base_url=…/v1 -c model_providers.mock.env_key=OPENAI_API_KEY -c model_providers.mock.wire_api=responses "reply ok"` | `/v1/responses`，`tools` 10 条（含 1 个 namespace） |
| OpenCode | 临时 `opencode.json`：`provider.mock.npm=@ai-sdk/openai-compatible` + `baseURL`；`opencode run -m mock/mock-model "reply ok"` | `/v1/chat/completions`，`tools` 10 条 |
| CodeBuddy | `codebuddy -p --output-format json "reply ok"`（`CODEBUDDY_BASE_URL` / `CODEBUDDY_API_KEY` / `CODEBUDDY_MODEL` / `CODEBUDDY_CONFIG_DIR`） | `/v1/chat/completions`，`tools` 23 条 |

OpenCode 另有一份 `opencode debug agent build` 的启用位读数：`invalid / question / bash / read / glob / grep /
edit / write / task / webfetch / todowrite / websearch / skill` 共 13 个；其中 `invalid` 是内部占位，
`question` 与 `websearch` 没有进这次发往模型的 `tools` 数组（矩阵按实际外发的 10 条计，两者记在边界里）。

内置运行时不发 HTTP 请求（进程内工具注册表），读数取自源码：`grep -n "name: '" src/main/agent-runtime/tools.ts`
⇒ `read / write / edit / repo_map / undo / verify / list / search / shell / fetch` 十个固定工具，加上两个按注入
决定是否注册的缝：`generate_image`（有图像目标时）与 `generate_plan` / `update_step_status`（组合根接上
Session Plan 时）。前十个的实机读数是真窗口十回合
`e2e/certification/builtin-agent-tool-turn.spec.ts`（`docs/evidence/2026-12-09-builtin-fetch.md` §三）。

## 二 四个后端实际发出的工具面（逐字）

| 后端 | 条数 | 工具名（按抓到的请求体原样） |
| --- | --- | --- |
| Claude Code 2.1.206 | 25 | `Agent` `Bash` `CronCreate` `CronDelete` `CronList` `DesignSync` `Edit` `EnterWorktree` `ExitWorktree` `NotebookEdit` `Read` `ReportFindings` `ScheduleWakeup` `SendMessage` `Skill` `TaskCreate` `TaskGet` `TaskList` `TaskOutput` `TaskStop` `TaskUpdate` `WebFetch` `WebSearch` `Workflow` `Write` |
| Codex CLI 0.139.0 | 10（+5 个 namespace 内工具） | `exec_command` `write_stdin` `update_plan` `request_user_input` `view_image` `namespace multi_agent_v1 { close_agent, resume_agent, send_input, spawn_agent, wait_agent }` `get_goal` `create_goal` `update_goal` `web_search(type=web_search)` |
| OpenCode 1.19.3 | 10 | `bash` `edit` `glob` `grep` `read` `skill` `task` `todowrite` `webfetch` `write` |
| CodeBuddy 2.179.2 | 23 | `Read` `Write` `Edit` `Bash` `Glob` `Grep` `EnterPlanMode` `ExitPlanMode` `TaskCreate` `TaskGet` `TaskUpdate` `WebFetch` `WebSearch` `TaskStop` `TaskOutput` `DeferExecuteTool` `SendMessage` `ViewImage` `WaitForMcpServers` `Agent` `TaskList` `Skill` `ToolSearch` |

两处原样记下的观察，不推断原因：

- **Claude Code 2.1.206 的这次请求里没有 `Glob` / `Grep` / `MultiEdit`。** 25 条里文件面是 `Read` / `Write` /
  `Edit` / `NotebookEdit`，搜索靠 `Bash`；这是默认 `--print` 会话实际发出的列表。
- **Codex CLI 0.139.0 的 `tools` 数组里没有 `apply_patch`**，但同一次请求的 `instructions` 里五处写
  「Use the `apply_patch` tool to edit files … `*** Begin Patch`」。workspace-write 与 read-only 两种 sandbox
  下抓到的列表相同（都是 10 条）。本机没有查明该版本把 `apply_patch` 放在哪个载体上 ⇒ 具名缺口，不是 0。

## 三 与内置运行时的逐项对照

| 能力 | 内置 PureBio-agent | Claude Code | Codex CLI | OpenCode | CodeBuddy |
| --- | --- | --- | --- | --- | --- |
| 读文件 | `read` | `Read` | `exec_command`（命令读） | `read` | `Read` |
| 写文件 | `write` | `Write` | `exec_command` + `apply_patch`（见上） | `write` | `Write` |
| 编辑 | `edit` | `Edit` | `apply_patch`（见上） | `edit` | `Edit` |
| 列目录 | `list` | `Bash`（无独立工具） | `exec_command` | `read` / `glob` | `Glob` / `Bash` |
| 搜索 | `search` | `Bash`（本次请求无 `Grep`） | `exec_command` | `grep` / `glob` | `Grep` / `Glob` |
| shell | `shell` | `Bash` | `exec_command` / `write_stdin` | `bash` | `Bash` |
| 网页取正文 | `fetch` | `WebFetch` | 无独立 fetch（只有 `web_search`） | `webfetch` | `WebFetch` |
| 网页搜索 | 无 | `WebSearch` | `web_search`（`external_web_access:false`） | `websearch`（启用位有，本次未外发） | `WebSearch` |
| 撤销（检查点） | `undo` | 无 | 无 | 无 | 无 |
| 声明式验证 | `verify`（`.purescience/verify.json`） | 无 | 无 | 无 | 无 |
| 仓库结构图 | `repo_map` | 无独立工具 | 无 | 无 | 无 |
| 子代理 | 无 | `Agent` | `multi_agent_v1`（spawn/send/wait/close/resume） | `task` | `Agent` |
| 任务/计划清单 | `generate_plan` / `update_step_status`（Session Plan，条件注册） | `TaskCreate` / `TaskGet` / `TaskList` / `TaskUpdate` / `TaskOutput` / `TaskStop` | `update_plan` | `todowrite` | `TaskCreate` / `TaskGet` / `TaskUpdate` / `TaskList` / `TaskStop` / `TaskOutput` |
| 计划模式进出 | 无（审批走 Session Plan 卡） | 无（`EnterPlanMode` 不在 25 条里） | `request_user_input`（仅 Plan mode） | 无（`question` 未外发） | `EnterPlanMode` / `ExitPlanMode` |
| 图像查看 | 无（`generate_image` 只生成） | `Read`（图像/PDF） | `view_image` | 无 | `ViewImage` |
| 技能 | 应用层技能注入（非工具） | `Skill` | 无 | `skill` | `Skill` |
| 生成图像 | `generate_image`（条件注册） | 无 | 无 | 无 | 无 |
| Notebook 编辑 | 无（notebook 走应用 MCP） | `NotebookEdit` | 无 | 无 | 无 |
| 定时/唤醒/工作树等 | 无 | `CronCreate` / `CronDelete` / `CronList` / `ScheduleWakeup` / `EnterWorktree` / `ExitWorktree` / `Workflow` / `SendMessage` / `DesignSync` / `ReportFindings` | `get_goal` / `create_goal` / `update_goal` | 无 | `DeferExecuteTool` / `ToolSearch` / `WaitForMcpServers` / `SendMessage` |

## 四 这张矩阵说明了什么

1. **N6 点名的最小七件（read / write / edit / shell / list / search / fetch）在内置运行时里逐件有对应**，
   且每件都有真窗口读数（`docs/evidence/2026-12-09-builtin-fetch.md`、`2026-12-08-builtin-tool-set.md`、
   `2026-12-09-builtin-verify-declared-check.md`、`2026-12-10-builtin-permission-tier.md`）。对照的四家里：
   Claude Code / OpenCode / CodeBuddy 都有独立文件编辑工具与独立取网页工具；Codex 用 `exec_command` 统一
   文件面，没有独立 `fetch`（只有 `web_search`）。
2. **内置独有、四家都没有的件**：`undo`（写入前检查点，按会话存）、`verify`（只跑工作区自己声明的检查命令）、
   `repo_map`。这三件不是最小集的要求，记在这里是为了不许把「等价」读成「一样」。
3. **四家有、内置没有的外置能力**（按上表逐项）：网页搜索、子代理、任务清单的工具化 CRUD 面、计划模式
   进出、图像查看、Notebook 编辑、定时/工作树/工作流等编排工具。它们**不在 N6 的最小七件范围里**；是否要
   补是另外的能力决定，本矩阵只把它们具名，不折算成 N6 的缺口。
4. 内置的 `generate_image` / `generate_plan` / `update_step_status` 是条件注册（有图像目标 / 接上 Plan seam
   才在），四家外部后端对应的 `Task*` / `plan` 类工具是无条件在请求里的。

## 五 边界（具名）

1. **抓的是默认非 ACP 会话**（`claude --print`、`codex exec`、`codebuddy -p`、`opencode run`）在空 `HOME`、
   无 MCP、无插件下的请求体。PureScience 通过 ACP 驱动这些后端时，应用还会给它们挂自己的 MCP 服务器
   （`src/main/agent-framework/app-mcp-names.ts`：purescience_activity / artifacts / notebook / skills / plan 等），
   这部分四方共用、不是四个后端各自的工具面，不在本矩阵里比较。
2. **Codex 的 websocket 传输未测**：本机 mock 走的是配置 `model_providers.mock.base_url` 的 HTTP responses
   端点；未配置 base URL 时它默认去 `wss://api.openai.com/v1/responses`（本轮实测如此，连接被拒后重试）。
3. **`apply_patch` 的载体未查明**（见 §二），所以 Codex 的写/编辑一列写的是「instructions 指示 + tools 数组
   没有该条目」，不是已证实的工具调用。
4. **两个后加入的后端不在「四个外部后端」里**：`hermes` 与 `deepseek-harness` 是 11 月之后接入的，本矩阵未测。
5. **工具名与版本绑定**：表里的名字只在表头版本上成立；升级后要重抓。
6. **这是工具面对照，不是质量对照**：没有测同一任务在五方上的输出/速度（那在
   `docs/evidence/2026-12-11-four-framework-comparison.md` 的速度/token 表里，且只覆盖 Codex 与 OpenCode）。

## 六 本矩阵没有改代码

只改 `docs/**`：`docs/capability-ledger.{json,md}`（N6 → verified，counts 25 / 11 / 0）、
`docs/known-limitations.{json,md}`（N6 随已验收移出，11 条）、`CHANGELOG.md` v3.2.1 复核块（11 条），并新增本文件。
