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

## 「会话级」也是对的（修正我先前的判断）

我先写的是「只有全局开关，会话选不了」，再往下看一层发现这条也早实现：

| 环节 | 落点 |
| --- | --- |
| 会话能记 builtin | `src/shared/session-persistence.ts:334` 的 `agentFrameworkId?: AgentRuntimeId`（union 含 builtin） |
| 交给 ACP 前剥掉 | 同文件 `:1663` 的 `toAgentFrameworkId(session.agentFrameworkId)`——builtin 不过界，ACP 不会去 resume 一个不存在的 provider session |
| 运行时回答这会话在哪条路上 | `src/main/acp/runtime.ts:766-770` `sessionRuntimeId()`：内建路由命中就返回 builtin |
| 路由优先级 | `builtin-runtime-routing.ts:39`：`frameworkId === builtin` 直接为真，压过全局开关与灰度百分比——开关关掉不会把用户已经用内建跑的会话悄悄挪到 CLI 上 |
| 单测 | `builtin-runtime-routing.test.ts` **8 passed**，含 `honours a session that was created on the built-in runtime` |

结论：会话一旦在内建上跑过，它就记住了这件事，重启后仍然走内建。

## 结论

P1 = **已验收**（判据「会话可选」在能力层面成立）。真窗口那一趟（`builtin-agent-cancel.spec.ts` 1 passed）
还额外说明了停止语义：`requests=1 aborted=1 chunks=4 before=70 settled=70 later=70`。

## 唯一还差的是 UX 入口，不是能力

界面上没有「只给这个会话选内置」的下拉；现状是设置里一个全局开关决定**新**会话走哪条路，
老会话靠自己记下的 id 保持。要加选择器属于 UX 增强，不违背判据，未做，也不算欠账。
