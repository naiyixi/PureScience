# 化学工具的界面开关（Settings → 工具）

日期：2026-12-12 · 对应台账 N35 · 代码在 `src/main/chemistry/tools-switch.ts`、`src/main/settings/workflows/tools.ts`、`src/renderer/src/pages/settings/ToolsPanel.tsx`

## 结论

化学 MCP 服务器现在有一个用户能关的开关，位置在 **设置 → 工具**（能力组里 Skills 之后）。关掉之后，
**新开的会话在装配阶段就根本不带这个服务器**，不是「带上再调用失败」；打开又回来。真窗口读数见下。

## 机制：三处读同一个开关

一个进程只组装一次运行时，所以「开关只在组装处被读」等于「关掉要重启应用」。因此开关被读三次：

1. **启动预热**（`src/main/ipc.ts`）：用已读到的持久化设置写入进程内开关，冷启动时关掉的状态立刻生效，
   组装期那一层直接不接线。
2. **组装门**（`src/main/acp/runtime-composition.ts`）：`...(chemistryToolsEnabled() ? { chemistry: … } : {})`。
   关掉时 `options.chemistry` 根本不存在，下游任何路径都不可能挂出来。
3. **能力构建门**（`src/main/acp/session-capability-owner.ts`）：`chemistryAllowed = policy && chemistryToolsEnabled()`。
   这是开关翻转后、运行时世代重建时真正跑的那一处。

写入路径：渲染层 → `settings:set-chemistry-tools-enabled`（LOCAL，远端浏览器被拒）→ `ToolSettingsWorkflows`
**先落盘再翻开关**（落盘失败则开关不动，避免「界面说关了、运行时还开着」），随后 `requestSkillsReload()`
退休当前运行时世代。

## 判据与读数

假 agent 把这一会话被交付的 MCP 服务器清单原样复述（`Routed servers: …`），这份清单就是 spawn 时落进
provider 路由的 `mcpServers`——所以断言的是「应用真的没交付」，不是「界面勾掉了」。

```
$ npx playwright test e2e/certification/tools-switch.spec.ts --workers=1 --reporter=line
[tools-switch] off: Routed servers: purescience_annotations,purescience_artifacts,purescience_context_summary,
  purescience_endpoints,purescience_figure,purescience_goal,purescience_host_query,purescience_knowledge,
  purescience_memory,purescience_notebook,purescience_pdf,purescience_plan,purescience_routine,purescience_skills
[tools-switch] on:  Routed servers: … purescience_chemistry, …（同一清单 + chemistry）
  1 passed (19.3s)
```

关掉那支的清单里**没有** `purescience_chemistry`；打开那支有。两支都在，只测关掉的话，一条把服务器
永远摘掉的实现也能过。

离线可复跑（不需要窗口，约 1 秒）：

```
$ npx vitest run src/main/chemistry/tools-switch.test.ts src/main/acp/session-capability-owner.test.ts
Tests  28 passed | 6 skipped
```

其中 `drops the chemistry server when the Tools switch is off, and restores it when back on`
就是能力构建门那一处的红/绿判据。

## 语义：改动只对新会话生效

面板底下写的就是这句：正在进行的回复沿用开场时拿到的工具。第一次跑这条 spec 时我在同一个会话里追问，
读数里 chemistry 还在——那不是开关失效，是判据看错了对象；改成新开会话后两支都按预期。这条语义与
技能开关一致（退休世代，不追改进行中的回合）。

## 这轮被门禁挡住的六处（都是应用自己报的，不是猜的）

| 门 | 原文 | 处理 |
| --- | --- | --- |
| 本地 Web 命令数 | `expected 391 local Web commands, received 392` | 391→392 |
| 命令组数 / 内部命令数 | — | 41→42、393→394 |
| 未知命令 | `local Web commands contains unknown command settings:set-chemistry-tools-enabled` | 组进 `APPLICATION_COMMAND_GROUPS` + export |
| 远端 Web 命令数 | `expected 240 remote Web commands, received 241` | 判为 LOCAL（远端不该关本机工具），拒绝集 151→152 |
| 目录/地图/安装集 | `521 / 429 / 399 / 151` 四处硬编码 | 各 +1 并写明理由 |
| Electron IPC | `No handler registered for 'settings:set-chemistry-tools-enabled'` | 补 `src/main/settings/ipc.ts` 的显式 `ipcMainHandle`（与 Web RPC 是两条路） |

## 已知缺口（不计入「完成」）

- 只有开关，没有「按项目关」「按会话关」；粒度是整台机器。
- HTTP 传输那条通路仍是单测/parity 级证据，真窗口读数走的是 stdio（台账 N35 的原缺口，未变）。
- 远端（配对浏览器）不能改这个开关，会走 pre-dispatch 拒绝；这是刻意的。
- 关闭后正在进行的会话不会被追改，见上。

## 下一版怎么记账

`docs/known-limitations.json` 里 N35 现在仍是 **3.2.0 的复核行**（`verdict: unchanged`，正文写着「没有界面
开关」）——那是 3.2.0 发布时的真话，按「补记不回填」不改。**3.2.1 必须把它改成 `narrowed`**，具体到字段
的写法与判据已落在排期文档 `docs/plan-2026-11-28-three-axis-release-train.md` §6「N35-余」一行，
并已在 §2 的波 B 行标注。这条漏不掉：N35 在台账里仍是 `partial`，`scripts/ci/known-limitations.mjs`
对每个非 verified 条目都要求本版复核行，`reviewedAt` 不等于发布版本会直接报
`re-review it for this release`。
