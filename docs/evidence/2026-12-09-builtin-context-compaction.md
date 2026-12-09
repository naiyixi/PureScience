# 2026-12-09 · 自研运行时的上下文压缩：门真的会开，且回执说的就是发出去的东西（#32 前半）

## 〇 缺口（三个，都在同一条链上）

跨 prompt 的会话历史在 `2026-12-09-builtin-conversation-across-prompts.md` 之后是真的进了请求体，于是
「历史变长之后会怎样」第一次成了可观测的事。读源码 + 真窗口各暴露一层：

| # | 形状 | 后果 |
| --- | --- | --- |
| 1 | 回合循环只在**消息条数** ≥ 80 时调压缩器（`turn-loop.ts`），字符预算只被压缩器自己用 | 一次 `read` 大文件就能把请求顶到供应商上下文之外，而 80 条远未到 ⇒ 供应商 400，界面记成「Prompt failed」，压缩从未参与 |
| 2 | 工具结果消息只带 `toolCallId`，压缩器把它当工具名（`message.toolCallId ?? 'tool'`） | 「可再取回的工具输出先省略」这条策略对**真实转写永远不成立**（call id 不在 `read/repo_map/search/list` 里），只有单测里手写 `toolName` 才走得到 |
| 3 | 适配器重建请求时用的是**压缩前**的消息对（`pair.entry.text`） | 即使策略算出了省略，发出去的消息仍是原文：回执说「elided 5,000 characters」，请求里一个字节没少 —— 压缩「成功」而上下文没变 |

## 一 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/types.ts` | `AgentMessage.toolName?`：工具结果带上工具名（此前只有 call id，压缩器读不出它能不能再取回） |
| `src/main/agent-runtime/turn-loop.ts` | 工具结果消息写 `toolName: result.name`；新增 `contextLimitCharacters`，越线条件 = 条数 **或** 字符；压缩回执的 reason 改成压缩前测得的 `N message(s) / M character(s)`（原来报的是压缩**后**的条数，字符触发会被读成条数触发） |
| `src/main/agent-runtime/compaction.ts` | 导出 `DEFAULT_COMPACTION_POLICY`（触发与预算同一份数字，两个字面量会漂）；条目带 `messageId`，适配器按 id 重建；适配器改用压缩器**返回**的条目重建（省略标记因此真的进请求）；工具名取 `message.toolName` |
| `src/main/agent-runtime/assemble.ts` | 把 `policy.maxCharacters`（可被 `contextLimitCharacters` 覆盖）交给回合循环 ⇒ 触发点与预算同一个来源 |
| `e2e/certification/builtin-agent-compaction.spec.ts`（新） | 真窗口：一个 `list` + 六个 11,000 字符的 `read`，第 8 个 prompt 的请求体必须已在预算内 |
| `src/main/agent-runtime/{turn-loop,runtime-wiring}.test.ts` | 4 例：字符触发并报字符、未给字符预算时不动、带工具名时省略、不带工具名时退化为折叠 |

## 二 读数（本机现取，macOS 26）

### 真窗口（`builtin-agent-compaction.spec.ts`）

```
[compaction] cwd=/var/folders/…/workspaces/1dce543c-… files=6 chars=11000
[compaction] third read body characters: 11553
[compaction] question body characters: 45147
[compaction] elided markers: 2
1 passed (22.4s)
```

判据逐条：第三次 `read` 的请求体 11,553 字符且含 `SENTINEL-FILE-1`（历史还是原文）；第 8 个 prompt 的请求体
**45,147 < 48,000**、出现 2 处 `[elided read output`（每个都写「call read again to see it」）、
**不再含** `SENTINEL-FILE-1` / `SENTINEL-FILE-2`、仍**逐字含** `SENTINEL-FILE-6`（最近的保留原文）。

2026-12-10 复跑（rebase 到 `0a3f64474` 即 v3.2.0 发版提交之后）：`1 passed (16.4s)`，上面四个读数
（11,553 / 45,147 / 2 / SENTINEL 三条）与首发逐字相同 —— rebase 没有改变行为。

### 单测与变异

| 项 | 读数 |
| --- | --- |
| `vitest run src/main/agent-runtime` | **20 files / 191 passed / 3 skipped**（复跑于 rebase 后的 `0a3f64474` 树） |
| 变异 ①（压缩器把 call id 当工具名，即修前形状） | `runtime-wiring` **1 failed**（`elides a large tool result…`），还原后绿 |
| 变异 ②（越线条件去掉字符那一半） | `turn-loop` **1 failed**（`compacts on characters too…`），还原后绿 |
| 变异 ③（适配器按压缩前的消息重建，即缺陷 3 的形状） | 真窗口 **1 failed**：`question body characters: 78100`、`elided markers: 0`、`Expected: < 48000 / Received: 78100` ⇒ 回执说压缩了，字节照发；还原后 45,147 通过 |
| 回归（同一棵树上另外两支真窗口 spec） | 见 §三 |

## 三 边界（具名）

1. **提供方是桩**：证明的是「应用自己决定发什么」，不声称任何厂商的真实上下文窗口或它的行为。
2. **界面那一行没有读**：`builtin-turn-runner` 把 `compacted` 事件发布成一条 `kind: 'compaction'` 的消息
   （标题 `Context compacted`），本轮的真窗口读数取的是**请求体**，没有断言那条消息在界面上的样子 ——
   要断言它得先钉住它的 DOM 形状，本轮没做，也不据此说它「显示了」。
3. **省略在尾部不生效**：`keepTailTurns = 4` 之前的部分才会被省略/折叠；最近两个回合永远原文。
   一次巨型 turn（例如单个 60,000 字符的 read）且总回合数 ≤ 4 时，压缩器会具名抛
   `transcript exceeds the budget but nothing can be folded`（既有语义），本单元**没有**改成「尾部也省略」。
4. **预算是字符不是 token**：`maxCharacters = 48_000`（既有策略），与任何供应商的真实 token 账单无关；
   换供应商不需要重新量，但也不能说「48,000 字符 = 装得下任何模型」。
5. **历史仍只在内存**（承接上一单元）：重启即失；本单元不改变落盘。
6. **跨回合用量账本仍无读者**（#32 的另一半、台账 N9 的剩余缺口）：本轮没动。

## 四 下一轮第一步

- ① 读本笔两条车道：`Windows Full Test`（新 spec 在 Windows 上跑，路径与字符数都不涉平台，但 `read` 的
  字节上限是按字符截断，Windows 换行差异不影响 11,000 字符的构造）与 `Nightly` 的 `electron P0 reading`。
- ② #32 的另一半：跨回合用量账本（N9 剩余缺口）—— 先量「`UsageLedger` 谁在读」，再决定是接到现有用量弹层
  还是另立一格。
- ③ 候选：`repo_map` 已有九/十一回合读数；`fetch` 的网络白名单仍在待拍板清单里。
