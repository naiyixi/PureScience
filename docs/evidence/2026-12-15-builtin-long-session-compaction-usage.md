# 2026-12-15 · issue #32 的两条真窗口读数：三十回合长会话压缩后继续、用量数字与提供方对得上

## 〇 缺口

`2026-12-09-builtin-context-compaction.md` 的读数：压缩在 **8 回合**靠字符预算触发（六次 11,000 字符的 `read`）；
`2026-12-08-builtin-turn-usage.md` 的读数：用量是**单回合**一次请求。issue #32 的验收句写的是：

> 长会话（≥30 回合）触发一次压缩后仍能继续；用量数字在现有 UI 面可见且与日志对得上。

这两半（30 回合 + 压缩后再继续、多回合累计用量与上报值一致）此前没有一条读数同时覆盖。

## 一 交付（只加一条 spec）

| 文件 | 改动 |
| --- | --- |
| `e2e/certification/builtin-agent-long-session.spec.ts`（新） | 真窗口 + 本机 HTTP SSE 桩提供方：1 回合热身（无工具调用，拿到 workspace），随后 30 回合各读一份 2,000 字符的文件（`file-1.txt`…`file-30.txt`）；桩提供方对每一次带 `tools` 的响应都回一个 usage 帧（137 in / 19 out） |
| 断言 | ① 模型步共 **61**（1 + 30×2）；② 请求体里出现 `[elided read output` 标记，且最后一次请求体 < 48,000 字符、不含 `SENTINEL-FILE-1/2`、仍逐字含 `SENTINEL-FILE-30`；③ 压缩之后仍有请求且第 30 回合的回复落到页面；④ 最后一回合的用量弹层显示该回合的数字（Input 274 / Output 38 / Total 312 / 2 steps）；⑤ 持久转写里 31 条 `turnUsage` 求和 = 61×137 / 61×19；⑥ Settings → Token usage 的 `probe-model` 行六个单元格逐格等于 `31 · 8,357 · 0 · 1,159 · 9,516` |

## 二 读数（本机现取，macOS 真窗口，桩提供方）

```
[long-session] cwd=…/workspaces/985c6878-… turns=30 fileChars=2000
[long-session] steps=61 firstElidedStep=46 lastBodyChars=47764 elidedMarkers=8
[long-session] compaction rows on page=0
[long-session] lastTurnPopover="Usage | 2 turns | Input | 274 | Cache | 0 | Output | 38 | Total | 312 | Agent: PureBio-agent (built-in) | Model: probe-model"
[long-session] persisted={"count":31,"inputTokens":8357,"outputTokens":1159,"models":["probe-model"]}
[long-session] settingsRow="probe-model	31	8,357	0	1,159	9,516"
  1 passed (22.0s)
```

判据逐条：压缩发生在第 46 个模型步（第 23 个读回合的第二个步骤）：那次请求体首次出现省略标记，8 处
`[elided read output: … call read again to see it]`；最后一次请求体 47,764 < 48,000 字符，最老的 sentinel 已被
替换、最近的（30）仍原文；此后 14 个模型步照常跑完且界面收到 `turn 30 complete.`。用量三处数字彼此一致：
最后一回合弹层 274/38/312（2 步之和）、持久 `turnUsage` 31 条求和 8,357/1,159（= 61 步 × 137/19）、
Settings 表同一行 31 回合 / 8,357 / 1,159 / 9,516。

## 三 两次首跑红与定因（留给后来者）

| 现象 | 定因 | 修法 |
| --- | --- | --- |
| 第 1 个读回合等不到 `turn 1 complete.`（首跑） | 自动审查（默认开）也打同一个 active provider，而且带 `submit_findings` 工具；桩把它当成会话的下一回合，`freshPrompts` 被推进 | 桩对请求体含 `submit_findings` 的请求单独回纯文本、不计 usage、不记入请求列表 |
| 第 1 个读回合拿到 `turn 2 complete.`（二跑） | 桩在「fresh prompt」分支先 `freshPrompts += 1`，第二步回答时又用 `freshPrompts` 当回合号 ⇒ 偏 1 | 第二步回 `turn ${freshPrompts - 1} complete.` |

## 四 边界与具名未办

1. **提供方是桩**：证明的是应用自己决定发什么、记什么；不声称任何厂商的真实 token 账单或上下文窗口。
2. **压缩在界面上没有提示**（本轮实测 `compaction rows on page=0`）：`builtin-turn-runner` 把压缩发布成
   `kind: 'compaction'`（`title: 'Context compacted'`），但 `workspace-events.ts` 的 compaction 分支只认带
   `status` 的原生 ACP 压缩事件（in_progress/completed/failed），这条没有 `status` ⇒ 被 `return true` 吞掉；
   `context-window-trend.ts` 的压缩标记也只认 `providerToolName = ACP_CONTEXT_COMPACTION_ACTIVITY_TOOL_NAME`
   的活动，内置回合不产生它。**已立案**：把内置压缩通知接到现有 UI（先定形状：转写里一行还是活动/时间线标记）。
3. **`contextLimitMessages = 80` 的触发在压缩器里没有对应分支**：`turn-loop.ts` 在第 80 条消息起就会调压缩器，
   但 `compactTranscript` 只按 `characters > maxCharacters` 判 `compacted`（条数多、字符没超 ⇒ 返回
   `within-budget`、无回执、不发布事件）。本次真正触发折叠的那一次是字符预算。注释「Messages above this count get
   compacted」与行为不一致；这是既有口径，本轮不改，具名留下。
4. **只测了字符预算这一条路径、只测了一次压缩节点**（第 46 步）；不同 `maxCharacters` / `keepTailTurns` 下的形状未测。
5. **自动审查在读数窗口里每回合多打 2 次请求**（桩回的纯文本 ⇒ 审查卡片是 `Review error · no verdict`）；本读数不把
   审查请求计入用量，应用自己的用量记账也不含它们。
6. **只跑了 macOS 真窗口**；Windows 车道看 CI 的 P0（该 spec 在 `e2e/certification/` 下随 P0 一起跑）。
7. **仍未推送**：`approvals.cron_mode: deny`，本地 21 笔待推；issue #32 先不关，等推送 + 两车道绿后再关并引用本读数。

## 五 下一轮第一步

1. 推送解禁后：`cd /tmp/ps-exec-1212 && HUSKY=0 git push origin HEAD:main`（21 笔），按 40 位 SHA 读 `Nightly` +
   `Windows Full Test`；绿了给 issue #32 留一条带读数的评论并关单。
2. 候选：把内置压缩通知接到现有 UI（边界 2）；或 `contextLimitMessages` 口径与压缩器判据对齐（边界 3，需定「按条数折叠」还是删掉这个触发）。
