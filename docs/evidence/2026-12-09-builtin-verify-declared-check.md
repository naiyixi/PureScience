# `verify` 上岗：生产回合第一次真的跑起工作区的检查命令（2026-12-09）

对应排期 W1 · #29（最小工具集）。`docs/evidence/2026-12-09-builtin-fetch.md` 收口时台账里还写着一句：
`verify` 有实现、有解析器，但**生产组合根从来没传过 `verifyCommand`** —— 于是真窗口里点它，永远只得到
「verify is not configured for this workspace」。本单元补的是这条线：工作区自己声明检查命令，回合真的去跑。

## 一 口径：检查命令从哪来

三个候选，本单元只取其中一个，另外两个写下不取的理由：

| 候选 | 取/不取 | 理由 |
| --- | --- | --- |
| **工作区声明** `.purescience/verify.json` | **取** | 显式、可审计、跟着工作区走；写进文件的那一行就是「这个项目怎么检查」的答案 |
| 探测 `package.json` 的 `scripts.check/typecheck/test` | 不取 | `tools.ts` 里既有的口径：*a tool that guesses how to check a project is a tool that reports "all clear" for a project it never ran*。猜出来的检查跑绿了也只证明猜的那个脚本绿了 |
| 设置面板新增字段 | 不取（本轮） | `src/main/settings/**` 与 `ipc.ts` 仍是会话在制（138 个在制路径），同一个面两边改必撞 |

声明形状（唯一字段）：

```json
{ "command": "npm run check" }
```

三种状态必须可区分，且**不能互相冒充**：

- `declared` —— 有命令，工具会真的跑它；
- `absent` —— 没有声明；`verify` 拒绝时点名要加的文件与形状；
- `invalid` —— 有声明但用不了（坏 JSON / 缺 `command` / 空串 / 超过 500 字符 / 含 NUL）。坏声明**不当成没声明**：拒绝理由里带着原始问题，否则「检查悄悄不再发生」和「本来就没配」长得一模一样。

## 二 交付

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/workspace-verify.ts`（新） | `resolveVerifyCommand(root)` 读 `<root>/.purescience/verify.json`；返回三种状态之一；**从不抛错**（坏声明不打死一个回合） |
| `src/main/agent-runtime/workspace-verify.test.ts`（新） | 7 例：读到并 trim、缺文件、只有目录、坏 JSON 带原文与路径、非对象、缺/非字符串/空命令、超长命令 |
| `src/main/agent-runtime/tools.ts` | `verify` 描述在**配了命令时点名它**（模型说「检查通过」时得知道是哪个命令）；未配置的拒绝理由改成点名 `.purescience/verify.json`；新增 `verifyCommandProblem`，把「声明坏了」与「没声明」分开说 |
| `src/main/agent-runtime/tools.test.ts` | +3 例：描述点名命令 / 未配置时 detail 带声明路径 / 坏声明报 `declaration is unusable` 且带原始原因 / 真跑并解析出一条诊断（`src/a.ts:12 Type x is not assignable`） |
| `src/main/agent-runtime/assemble.ts` | `verifyCommandProblem` 透传（与 `verifyCommand` 同一路，未给就不出现在 options 里） |
| `src/main/acp/runtime-composition.ts` | 每回合解析一次（agent 本来就是每回合新建；会话中途改声明下一句就生效，不必重启），`declared → verifyCommand`、`invalid → verifyCommandProblem` |
| `e2e/certification/builtin-agent-tool-turn.spec.ts` | 十回合扩到十一回合：spec 自己往会话工作区写 `.purescience/verify.json`（命令按平台选 `printf …; exit 1` / `echo … & exit /b 1`），断言模型收到的 `verify: <命令> — exit 1` 与其解析出的 `src/a.ts:12 …`，行 `purebio · verify` 不带 `Failed` |

## 三 读数（本机现取，macOS，2026-12-09 09:0x CST）

**十一回合真窗口 spec**（`npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --workers=1 --reporter=line`，
先 `npm run build:e2e`，34.34 s）：

```
[builtin-tool] verify result to the model: "verify: printf \"src/a.ts:12:5 - error TS2322: Type x is not assignable\n\"; exit 1 — exit 1
src/a.ts:12 Type x is not assignable"

[builtin-tool] verify row: purebio · verify / Outputverify: printf "src/a.ts:12:5 - error TS2322: Type x is not assignable\n"; exit 1 — exit 1 src/a.ts:12 Type x is not assignable

1 passed (36.6s)
```

这一条读数的关键在**它此前不可能出现**：同一个 spec 在上一版里没有任何一回合能让 `verify` 成功，因为生产回合根本没传命令。

| 项 | 读数 |
| --- | --- |
| `src/main/acp` + `src/main/agent-runtime` 定向 | 119 files / **1743 passed / 3 skipped**（26.2 s） |
| 双 typecheck | node **0** / web **0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| eslint（7 个改动文件，`--no-cache`） | 0 |
| `build:e2e` | ✓ 34.34 s |

## 四 边界（具名）

1. **没有声明就没有 fallback**：不探测 `package.json`。工作区不加 `.purescience/verify.json`，`verify` 仍然拒绝 ——
   区别只是拒绝里现在写着要加什么。这是刻意的，不是没做完。
2. **Windows 分支没在本机跑过**：`echo … & exit /b 1` 只由 CI 的 Windows P0 车道给读数；本机读数只覆盖 POSIX 分支。
3. **声明没有 UI**：文件就是接口。加图形入口属于 `settings/**`（会话在制），本单元不碰。
4. **执行的沙箱就是 `shell` 的沙箱**：`verify` 走同一个 `runShell`，Windows 上仍无 fence（与既有口径一致）。
5. **诊断解析有上限**：`parseDiagnostics` 最多 20 条、超出显式写「还有 N 条未显示」；本单元没有改这个上限。
6. **命令本身不受权限门审阅**：生产仍是 `createScopedWorkspaceGate`（只判路径），`verify` 这类无 path 的工具在
   `gate.ts` 里属 `execute`、生产路径直接放行 —— 与 N8 同一缺口，本单元不改变它。
