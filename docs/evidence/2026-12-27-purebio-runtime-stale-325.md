# 自研 Agent（PureBio-agent）跑砸的真因：下载渠道停在 3.2.4，参数表没发给模型（2026-12-27）

用户用安装版 3.2.5 把同一道 6M0J 界面题跑遍 7 个框架，自研的 `builtin` 那一轮 21 分钟就 `error`：`PureBio-agent answered HTTP 400`。日志与产物都在本机（`~/Library/Logs/PureScience/main*.log`、`~/.purescience/sessions/cmvqz6o7h0000jtkkng66lo9z/`）。下面每一句都有读数。

## 现场（会话 `1a6b1d5d`，builtin，10:55:56 → 11:27:29）

| 事实 | 读数 |
| --- | --- |
| 会话结束状态 | `status: "error"`, `error: "PureBio-agent answered HTTP 400"` |
| agent 消息 | 8 条全部 `status: "error"`（10:56:16 → 11:27:29） |
| 压缩 | `compaction.count = 4`，最后一次 `11:26:30` |
| 工具活动 | 50 条：`notebook_execute` 29、`update_step_status` 15（4 条 failed）、`generate_plan` 2、`shell`/`fetch`/`repo_map`/`list` 各 1 |
| 第一段运行时 | `frameworkId: claude-code`，10:56:16 → 11:01:58 被 400 打断 |
| 第二段运行时 | `frameworkId: builtin`，11:01:58 起，agent 第一句是 “I'll start by mapping the workspace… Downloaded 6M0J.pdb” —— 前面的工作丢了，从头再来 |
| 用户续跑 | 11:26:47「继续执行已批准的 Plan…」，11:27:29 又 400 |

日志侧的旁证：`acp builtin runtime source {"source":"downloaded","version":"3.2.4"}`（11:01 起每次建会话都打这一行）；`session runtime context read was slow {"loadMs":89735}`（89.7 s）。

## 真因一：下载渠道停在 3.2.4（发布 3.2.5 时没推上去）

`purescience.work/download/purebio-agent/latest.json` 一直是 `3.2.4`，`/3.2.5/purebio-agent.cjs` 是 404 —— 应用 3.2.5 自带「下载来的」3.2.4 运行时。两个 bundle 的默认值对比（直接 grep 文件）：

| 常量 | 已装 3.2.4 | 仓库 3.2.5 |
| --- | --- | --- |
| `DEFAULT_MAX_TURNS` | **24** | 200 |
| `DEFAULT_COMPACTION_POLICY.maxCharacters` | **48e3** | 24e4 |
| `parameters`（工具参数 Schema） | **0 次出现** | 4 处 |

所以「压缩 4 次、上下文丢、重做」不是模型乱来：24 轮上限 + 48k 字符就折叠。仓库 `compaction.ts:66-73` 的注释本来就写着这两个数是修过的（“48,000 characters folded a research transcript three times in seven minutes”），但那份修好的 bundle 从没进渠道。`publish-release.sh` 在 `push-purebio-runtime.sh` 失败时只打 warning，3.2.5 发布应在缺部署钥匙的机器上跑的。

**已做**：从当前 main（`14d21289c` + 本轮修复）重建 `out/purebio-agent/` → `v3.2.5, 93212 B, sha256 d42b8c43…`，跑 `scripts/push-purebio-runtime.sh --skip-build` 推到自建镜像，脚本自检 `ok latest.json names v3.2.5 with this sha256`；独立 curl 复核同 sha、含 `parameters`、`maxCharacters: 24e4`。

**并且**：本机 `~/.purescience/runtime/purebio/` 仍是 3.2.4，已按安装器布局换上 3.2.5（`3.2.5/{purebio-agent.cjs,manifest.json}` + `installed.json` 钉同 sha），旧 marker 备份在 `/tmp/ps-gate/installed.json.bak-3.2.4`。

## 真因二：刷新只在「运行时忽略 extraTools」时才触发

`runtime-composition.ts` 原来把 `refreshOutdatedPureBioRuntime(...)` 放在 `notebookBridge && !registry.has('notebook_execute')` 里面。3.2.4 是认得 `extraTools` 的，所以这一支永远不走 —— 渠道再发多少个 3.2.x，老用户都不会被更新。这跟 2026-12-23 那次（渠道还挂着 3.2.1）是同一条盲区。

**已改**：刷新调用移出该 if，每次进程首次建内置会话就查一次渠道（helper 自己 `attemptedVersion` 一次/版本/进程），失败只记 warning 不挡本轮；`ignored extra tools` 的告警仍只在真忽略时打。

## 真因三：发给模型的工具只有名字+描述，没有参数 Schema

`types.ts` 的 `ProviderRequest.tools` 只有 `{name, description}`，`openai-provider.ts` 组请求时也只放这两个字段 —— 整个 3.2.4 bundle 里 `parameters` 出现 0 次。模型的后果直接落在会话里：11:00:10 `update_step_status` 被调成 `{step_title: "解析 6M0J 并做结构 QC", status: "in_progress"}` → `[tool] tool "update_step_status" is missing required arguments — missing title; received {step_title, status}`，下一轮才自己改对。

**已改**：
- `ToolSpec.parameters?: Record<string, unknown>`（`tool-registry.ts`），`ToolRegistry.list()` 输出 `parameters`；未声明时按 `requiredArguments` 派生 `{type:'object', properties:{<arg>:{type:'string'}}, required, additionalProperties:true}`。
- `update_step_status` 显式 Schema（`status` 为 enum：in_progress/completed/blocked/skipped，另一个可选 `notes`）。
- `generate_plan` 显式 Schema（`decision` enum，`phases[].delegations[].steps[]` 层次，`desired_outputs`，`feasibility`）。
- `builtin-notebook-bridge.ts` 把 MCP 的 `inputSchema` 直接传 `parameters`（此前只能塞进 description 文本）。
- `openai-provider.ts` 每个 tool 都发 `parameters`，未声明时兜 `{type:'object', properties:{}}`。

**读数**：`npx vitest run src/main/agent-runtime src/main/acp` → 125 files / 1833 passed。用**构建后的 bundle**（不是源码）冒烟（`/tmp/ps-gate/purebio-smoke.cjs`，假 fetch 截请求体）：`tools sent: 11`、`every tool carries parameters: true`、`update_step_status` 的 `parameters` 带 enum、`generate_plan has phases: true`。

## 真因四：HTTP 400 的原文被丢了（仍待下次 app 发布才生效）

`openai-provider.ts:118` 把 vendor 的 body 放进 `detail`，`builtin-turn-runner.ts` 两处只发布/落盘 `shape.message`，所以会话里只有 “PureBio-agent answered HTTP 400”，DeepSeek 的原文一个字节也没进日志（这就是为什么 400 的字段级真因至今未知）。

**已改**：`builtin-turn-runner.ts` 加 `failureText(shape)` —— `message — detail`（空白折叠、detail 上限 400 字符、超长加 `…`），两处失败路径都用它。测试覆盖「带原文」和「原文超长被截断」。此改动在 app 侧（`src/main/acp/…`），要等下一次应用版本才进安装包；运行时 bundle 不含它。

## 已知未做（按事实留着）

- **`update_step_status` 在续跑/纠偏注入后被拒**：11:19:52 三次 `This interaction is not authorized to execute the active Plan. — plan command refused: interaction-mismatch`，agent 只好 11:19:55 再 `generate_plan {decision:"approved"}`。授权绑定逻辑在 `session-plan/plan-service.ts` 与 `acp/runtime-plan-composition.ts`，本轮没有动。
- 400 的字段级原因：修好前拿不到 vendor 原文，下一次内置回合失败时会带着原文出现在 `session.error` 与 `error` 事件里。
- 别的框架对比未量（claude-code 会话 `4cc58f4e` 仍是 running；deepseek-harness `0ddec0f6` idle）；builtin 会话的工作区 `daf4e723-…` 跑完是空目录（claude-code 的 `5c76664d-…` 有 `data_6m0j/`，deepseek-harness 的 `018f83e9-…` 有 `6M0J.pdb` + 3 个脚本）—— 产物落盘路径待查。
- `reviewer:orchestrator` 的 `correction turn has no durable Prompt to anchor artifacts` / `correction turn did not reach durable session storage; refusing stale re-review`（10 s 内 polls 153）未定因。

## 验证清单

1. `npx vitest run src/main/agent-runtime src/main/acp` → 125 files / 1833 passed / 3 skipped。
2. `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → 通过。
3. `npm run build:purebio-runtime` → `v3.2.5 · 93212 B · 14 modules · sha256 d42b8c43a23c5bac7744021ea5dc0e55d3f3b79f30774cbdf95d7f615113a31e`。
4. `scripts/push-purebio-runtime.sh --skip-build` → 两条 `ok`（latest.json 指 3.2.5；公开 URL 取回同 sha / 93212 B）。
5. 独立 `curl` 复核 `latest.json` → `"version": "3.2.5"`，下载 `3.2.5/purebio-agent.cjs` 的 `shasum -a 256` 一致，文件内 `parameters` 4 处、`maxCharacters: 24e4`。
6. 本机 `~/.purescience/runtime/purebio/installed.json` → `version: 3.2.5`, `sha256: d42b8c43…`。
