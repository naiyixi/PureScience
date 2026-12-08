# P1 内建运行时注册区 —— 核实：设置面与执行链路已通，缺「会话级选择」（2026-12-08）

## 已经在的（逐条核对过，不是台账抄的）

| 计划要求 | 落点 | 证据 |
| --- | --- | --- |
| 注册区能表达 builtin | `src/shared/settings.ts`：`AgentRuntimeId = AgentFrameworkId \| 'builtin'`、`AGENT_RUNTIME_IDS`（builtin 排第一）、`isAgentRuntimeId`、`toAgentFrameworkId` | 类型层强制，编译不过就露馅 |
| 设置面出现内建卡片 | `AgentPanel.tsx:396-415` 第一张卡即 `key: 'builtin'`：`ready: builtinAgent.enabled`、`installSources: []`（无可下载项）、`sourceLabel: t('settings.agentBuiltinBundled')` | 卡片在，且不会给出安装/下载入口 |
| 安装面标「已内置」 | zh：`PureBio-agent（内置）` / `随应用内置` / `内置运行时（实验）` | 九语种键齐 |
| 会话能选它、跑完一轮 | 全局开关 `builtinAgent.enabled` 让新会话走应用自带循环 | 见下 |
| 真窗口读数 | `e2e/certification/builtin-agent-cancel.spec.ts` | `1 passed (30.1s)`，读数 `[builtin-stop] requests=1 aborted=1 chunks=4 before=70 settled=70 later=70` |

真窗口那趟说明的不只是"能选"：一轮真实内建回合被停止键中断后，provider 请求确实被 abort，
后续 chunk 不再增长（settled/later 都是 70 = 停止后没有新内容）。

## 仍缺的一条

**「会话可选」目前是全局开关，不是每会话可选。** plan 判据写的是"会话可选"，实际实现是
`builtinAgent.enabled` 一个全局偏好决定新会话走哪条路；`session-store` 里没有 per-session 的
`agentRuntimeId` 字段，Composer 侧也没有运行时选择器。

这条不是文案问题，要动：会话持久化字段 + 新建会话默认值 + Composer 选择器 + 切换时对已有转录的
提示语义。体量仍按 M 计，未做。

## 结论

P1 = **部分**。注册区、设置卡片、九语种、真窗口执行与取消链路都已成立；差的是"每个会话自己选"。
