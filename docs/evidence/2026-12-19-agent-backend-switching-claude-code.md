# N10 互切矩阵补上 Claude Code 一格（2026-12-19）

对应能力台账 N10 的具名缺口：「与四个外部后端互切、互不回归」的矩阵读数。
此前矩阵已有 OpenCode ↔ CodeBuddy ↔ 内置（`e2e/certification/agent-backend-switching.spec.ts`）
与 OpenCode ↔ Codex（`e2e/certification/agent-backend-switching-codex.spec.ts`，2026-12-18）。
本档补上 **Claude Code** 一格，矩阵取齐，N10 由「部分」上移到「已验收」。

## 一 缺口与判定

1. **Claude Code 既不是 PATH 上的二进制，也不是应用托管的二进制对**：
   - PATH 上的 `claude` 只是原生 CLI，`detectClaude` 只读它的 `--version`；
   - 应用 spawn 的 ACP 入口是**打包在 node_modules 里的 JS 模块**
     `@agentclientprotocol/claude-agent-acp/dist/index.js`（Electron-as-Node），
     `resolveClaudeAgentAcpEntry()` 用 Node 的模块解析拿到它。
2. **判定（低风险路径）**：在 `resolveClaudeAgentAcpEntry` 旁加一条**只在 E2E 打开的接缝**
   `PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY`（与 `PURESCIENCE_E2E_STORAGE_ROOT` 同形：正常启动永远不设，
   设了必须是绝对路径，相对路径直接抛 `must be an absolute path.`）。
   夹具在 opt-in（`PURESCIENCE_E2E_FAKE_CLAUDE=1`）时做两件事：
   - 往 `fake-agent-bin` 写一个只答 `--version` 的 `claude` 桩（`2.1.0 (Claude Code)`），让 `Re-detect` 找得到它；
   - 把接缝指向 `e2e/fixtures/fake-claude-agent-acp.mjs` —— 它只把共享 ACP 夹具的角色置为 `claude-code`
     再 `await import('./fake-opencode.mjs')`，所以 `initialize` / `session/new` / `session/prompt` 全部走
     同一份 ACP 协议实现，与真实适配器被驱动的那条协议路径一致。
3. **真正被走到的产品路径**（每条都由真窗口里的应用自己执行）：Claude Code 卡片检测与 `Re-detect` →
   `Use Claude Agent` 卡片 + 确认框 → 框架选择落盘 → 打包入口解析（接缝）→ ACP 子进程 spawn →
   `initialize` / `session/new` / 回合 → 会话 `agentFrameworkId` 落盘为 `claude-code` → 切回 OpenCode 后原后端不回归。
4. **Claude Code 只吃 Anthropic 端点**（`supportedApiTypes: ['anthropic']`），而 `configureFakeAgent` 建的是
   OpenAI 端点提供方 ⇒ 切到 Claude Code 前经应用自己的 `settings.upsertProvider` / `setActiveProvider`
   建一个 Anthropic 端点提供方并设为激活，切回 OpenCode 前恢复原来的 OpenAI 提供方。

## 二 改动

| 文件                                                                  | 改动                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/acp/agent-process.ts`                                       | `resolveClaudeAgentAcpEntry()` 认 `PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY`（绝对路径校验，未设时行为逐字节不变：仍 `nodeRequire.resolve('@agentclientprotocol/claude-agent-acp/dist/index.js')`）                                                                                                              |
| `src/main/acp/agent-process.test.ts`                                  | 新增 3 例：未设接缝时仍解析打包模块；绝对路径接缝被采用且 spawn argv 首项就是它；相对路径接缝被拒                                                                                                                                                                                                              |
| `e2e/fixtures/fake-claude-agent-acp.mjs`（新）                        | 置 `PURESCIENCE_E2E_FAKE_AGENT_ROLE=claude-code` 后导入共享 ACP 夹具                                                                                                                                                                                                                                           |
| `e2e/fixtures/electron-app.ts`                                        | opt-in `PURESCIENCE_E2E_FAKE_CLAUDE=1`：`launchEnvironment` 设 `PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY` 指向夹具；`writeFakeAgentLauncher` 写只答 `--version` 的 `claude` 桩                                                                                                                                   |
| `e2e/certification/agent-backend-switching-claude-code.spec.ts`（新） | 真窗口：OpenCode 基线 → 切 Anthropic 端点提供方 → Settings → Agent 点 `Re-detect` → 选 `Use Claude Agent` 并确认 → Claude Code 回合 → 切回 OpenCode（恢复 OpenAI 端点提供方） → 三段会话 `agentFrameworkId` 对账（`opencode` / `claude-code` / `opencode`）。Windows 跳过（假 `claude` 桩是 shell 脚本），具名 |

## 三 读数（本机现取）

隔离树 `/tmp/ps-exec-1214`，基 `origin/main = ace8ee5bb`（2026-12-19 15:15 会话「卡片中段死区」修复）。

| 环                                                                                                                      | 读数                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 新 spec `npx playwright test e2e/certification/agent-backend-switching-claude-code.spec.ts --workers=1 --reporter=line` | **1 passed (45.8s)**（基 `103b90991`）；rebase 到 `ace8ee5bb` 并重构建后 **1 passed (38.8s)**；`[backend-switch-claude] matrix: {"opencodeBaseline":["opencode"],"claude":["claude-code"],"opencodeAgain":["opencode"]}` |
| 应用日志（`test-results/app-process.log`）                                                                              | 三次 `[acp] agent backend resolved { framework: … }` = `opencode` → `claude-code` → `opencode`，每段 `generation: 1`                                                                                                     |
| 假 ACP 夹具日志（`test-results/fake-agent.log`）                                                                        | `framework role: claude-code` 命中 4 行（本轮两次通过各 2 行，pid 56720 / 60587）                                                                                                                                        |
| 既有 `agent-backend-switching.spec.ts --workers=1`                                                                      | **1 passed (51.0s)**（OpenCode ↔ CodeBuddy ↔ builtin 矩阵无回归）；`[backend-switch] matrix: {"opencodeBaseline":["opencode"],"codebuddy":["codebuddy"],"builtin":["builtin"],"opencodeAgain":["opencode"]}`             |
| Codex `agent-backend-switching-codex.spec.ts --workers=1`（新基复跑）                                                   | **1 passed (43.9s)**                                                                                                                                                                                                     |
| `npx vitest run src/main/acp/agent-process.test.ts`                                                                     | **13 passed**（含新增 3 例）                                                                                                                                                                                             |
| `npx eslint --no-cache` 五个改动文件                                                                                    | 0 problem                                                                                                                                                                                                                |
| `node scripts/ci/known-limitations.mjs --version 3.2.1`                                                                 | EXIT=0（N10 移出：`1 未变 · 8 收窄 · 0 已修`，9 条）                                                                                                                                                                     |
| `npx vitest run scripts/ci/capability-ledger.test.ts scripts/ci/known-limitations.test.ts`                              | 见提交信息（本轮实取）                                                                                                                                                                                                   |
| `bash scripts/pre-push-checks.sh`                                                                                       | 见提交信息（本轮实取）                                                                                                                                                                                                   |

### 两次红（定因，均非本轮逻辑缺陷）

1. **卡片名写错**：spec 首跑红在 `getByRole('radio', { name: 'Use Claude Code' })` —— 真窗口里卡片的可访问名是
   **`Use Claude Agent`**（i18n `settings.agentClaudeName: 'Claude Agent'`，不是框架 `displayName: 'Claude Code'`）。
   修：locator 改成 `Use Claude Agent`，随后 1 passed (45.8s)。
2. **既有 `agent-backend-switching.spec.ts` 在旧基上红**（`Use PureBio-agent` 点不亮）：旧基 `103b90991` 缺会话
   15:15 的 `ace8ee5bb`（purebio 卡片中段死区修复），与本轮改动无关；rebase 到 `ace8ee5bb` 并重建后 **1 passed (51.0s)**。

## 四 边界

1. **夹具替身 ≠ 真 `claude` CLI / 真 `claude-agent-acp`**：本格证明的是「应用的 Claude Code 后端选择 /
   打包入口解析（接缝）/ ACP 子进程 spawn / 回合 / 落盘归属」这一条链在真窗口里连通，**没有**调用真 Claude Code
   或任何模型（假 `claude` 桩只回一行 `--version`，假 ACP 服务器只应答协议）。
   真 Claude Code 的工具面读数在 `docs/evidence/2026-12-16-agent-tool-surface-matrix.md`，与互切矩阵是两件事。
2. **接缝只在 E2E 生效**：未设 `PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY` 时解析走原 `nodeRequire.resolve` 路径
   （单测 1 例钉住）；设为相对路径直接抛错（单测 1 例钉住）。
3. **Windows 跳过**：假 `claude` 桩是 shell 脚本（Windows 不能直接 spawn 无扩展名 shell 脚本），
   `test.skip(process.platform === 'win32')` 具名；CI 的 Windows 车道不跑这条。
4. **矩阵取齐后的剩余**：OpenCode ↔ CodeBuddy ↔ 内置、OpenCode ↔ Codex、OpenCode ↔ Claude Code 三段有读数；
   其余两两组合（Codex ↔ Claude Code 等）未单独成 spec，属矩阵的最小覆盖（每个后端各一次切入/切出，基线统一 OpenCode）。
