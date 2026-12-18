# N10 互切矩阵补上 Codex 一格（2026-12-18）

对应能力台账 N10 的具名缺口：「与四个外部后端互切、互不回归」的矩阵读数。
此前矩阵只有 OpenCode ↔ CodeBuddy ↔ 内置运行时（`e2e/certification/agent-backend-switching.spec.ts`）。
本档补上 **Codex** 一格；剩下的 Claude Code 一格仍具名未取（见 §四）。

## 一 缺口与判定

1. **Codex 不是 PATH 上的一个二进制**（OpenCode / CodeBuddy 是）：应用托管的是**一对**——
   `<storageRoot>/codex-managed/adapter/dist/index.js`（应用自己 spawn 的 JS 适配器入口，
   先经 `managed-codex.ts` 打四个钉住的源补丁再交给 ACP 客户端）与
   `<storageRoot>/codex-managed/codex/vendor/<target>/bin/codex`（经 `CODEX_PATH` 钉住的本地 CLI）。
   在 PATH 上放一个假二进制**走不到真路径**（`Re-detect` 看的是这对托管件的存在与版本）。
2. **判定（低风险路径）**：夹具在 opt-in（`PURESCIENCE_E2E_FAKE_CODEX=1`）时把**同一对**写进该用例自己的存储根，
   适配器入口先把角色置为 `codex` 再 `await import(e2e/fixtures/fake-opencode.mjs)` ⇒
   ACP 协议面（`initialize` / `session/new` / 权限档 / 回合）全部由真窗口里的应用自己走，
   段内自检读两处：假 agent 复述的 `Routed servers:`，与落盘会话的 `agentFrameworkId`。
3. **不改产品代码**：本轮只动夹具与认证 spec（外加本档 / 台账 / 限制 / CHANGELOG / 计划档）。
   `managed-codex.ts` 的钉住补丁、权限档映射、设置卡片与确认框一律走已发布的实现。

## 二 改动

| 文件 | 改动 |
| --- | --- |
| `e2e/fixtures/fake-opencode.mjs` | 加角色开关 `PURESCIENCE_E2E_FAKE_AGENT_ROLE`：`codex` 角色在 `session/new` 回 `modes{currentModeId:'read-only',availableModes:[read-only,agent,agent-full-access]}`（`mapCodexPermissionProfile` 找的正是这三个 id，缺了默认权限档会被拒）；新增 `session/set_mode` 与 `providers/set` 两个应答；`initialize` 日志带 `framework role: codex`。默认角色行为不变（既有 spec 的 initialize 应答逐字节不变） |
| `e2e/fixtures/electron-app.ts` | 新增 `writeFakeManagedCodexPair(storageRoot)`（opt-in `PURESCIENCE_E2E_FAKE_CODEX=1`）：写 `codex-managed/package.json`（`{"type":"module"}`）、`adapter/dist/index.js`（置角色 → 导入共享 ACP 夹具，并携带 `managed-codex.ts` 打补丁要的两段锚点 `buildPromptItems` / `startCodexConnection`，与 `managed-codex.test.ts` 的替身同形）、`codex/vendor/<target>/bin/codex`（`--version` 回 `codex-cli 0.144.6`） |
| `e2e/certification/agent-backend-switching-codex.spec.ts`（新） | 真窗口：OpenCode 基线 → Settings → Agent 点 `Re-detect` → 选 `Use Codex` 并确认 → Codex 回合 → 切回 OpenCode → 三段会话 `agentFrameworkId` 对账（`opencode` / `codex` / `opencode`）。Windows 跳过（假的本地 Codex CLI 是 shell 脚本，`codex.exe` 在 Windows 上不可 spawn），具名 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`，收口时 HEAD = `85910c013`，基准 `origin/main = 355280df4`；随后 rebase 到 `b8cf323ab`）

| 环 | 读数 |
| --- | --- |
| 真窗口 `npx playwright test e2e/certification/agent-backend-switching-codex.spec.ts --workers=1` | **1 passed (26.6s)**；`[backend-switch-codex] matrix: {"opencodeBaseline":["opencode"],"codex":["codex"],"opencodeAgain":["opencode"]}`；应用日志 `agent backend resolved { framework: 'codex' }`、`executablePath: …/storage/codex-managed/adapter/dist/index.js`、`permission profile applied { framework: 'codex' }`；假 agent 日志 `framework role: codex` |
| 既有 `npx playwright test e2e/certification/agent-backend-switching.spec.ts --workers=1` | **1 passed (29.1s)**（OpenCode ↔ CodeBuddy ↔ builtin 矩阵不变，无回归） |
| 复跑（rebase 到 `origin/main = b8cf323ab` 之后，两次） | **1 passed (1.8m)** / **1 passed (1.5m)**（机器 load ≈20–26，会话那侧在跑 Electron 用例）；中间一次偶发：回复节点一可见就 `innerText()` 读到空串（`Expected substring: "Routed servers:" Received string: ""`）⇒ 读取改成 `expect.poll` 等文本落定，此后两次都绿 |
| `npx eslint --no-cache` 三个改动文件 | 0 problem |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json --composite false`（8 GB 堆） | exit 0 / exit 0 |
| `bash scripts/pre-push-checks.sh` | EXIT=0 |
| `node scripts/ci/known-limitations.mjs --version 3.2.1` | EXIT=0（`1 未变 · 9 收窄 · 0 已修`） |

### 三次红（夹具侧定因，全部修在夹具）

1. **首红** `Pinned Codex ACP Skill-input patch no longer matches` —— 托管适配器在 spawn 前会被打四个钉住补丁，
   锚点不在就抛。修：适配器入口带上与 `managed-codex.test.ts` 同形的两段锚点（`buildPromptItems` / `startCodexConnection`），
   并加 `{"type":"module"}` 使 `import.meta.url` 的替换补丁是合法模块语法。
2. **二红** `"Method not found": providers/set` —— 应用在 `initialize` 之后会把自有的本机回环提供方配置经 ACP 交给后端
   （Codex 代际才有这个请求）。修：夹具应答 `providers/set`（假提供方从不调模型，应答即整份契约）。
3. **三红**（同一红灯连续两次）在 120 秒内没有回复 —— 权限档挂起：`session/new` 没回三种 mode，
   且 `session/set_mode` 没人应答，`permission profile` 那一步永远等不到结果。
   修：`codex` 角色在 `session/new` 回 `modes`，并应答 `session/set_mode`。随后转绿（26.6s）。

## 四 边界

1. **夹具替身 ≠ 真 `codex` 二进制**：本格证明的是「应用的 Codex 后端选择 / 托管对解析 / 权限档映射 / 回合与落盘归属」
   这一条链在真窗口里连通，**没有**调用真 Codex CLI 或任何模型（假 CLI 只回一行 `--version`，假适配器只应答协议）。
   真 Codex 的读数在 `docs/evidence/2026-12-16-agent-tool-surface-matrix.md`（取各 CLI 实际发出的 `tools` 数组），
   与互切矩阵是两件事。
2. **Windows 跳过**：假 CLI 是 shell 脚本（`codex.exe` 不能 spawn）。具名在 spec 的 `test.skip` 与 N10 gap。
3. **`providers/set` 走的是真路但模型未调**：应用把自有提供方交给后端这一步真跑了，后端不调模型。
4. **Claude Code 一格仍未取**：`resolveClaudeAgentAcpEntry()` 走打包模块入口
   `@agentclientprotocol/claude-agent-acp/dist/index.js`（Claude Agent SDK 协议），比 Codex 那格重；
   具名立案在计划档（下一轮候选，非一轮量）。
