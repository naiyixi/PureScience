# PB-16：消息 id 按运行时重号导致压缩后转写错配（2026-12-29）

起点 `e5bb3a661`（PB-15 之后）。本轮是「真窗口回归」：PB-14/15 只改了运行时循环与提示，没在真 Electron 窗口里跑过，于是先 `npm run build:e2e`（47.6 s）再跑 `e2e/certification/builtin-agent-*`。

## 一、怎么发现的

- `builtin-agent-tool-turn.spec.ts` → **1 passed（43.1 s）**：真窗口里的写/读/改/搜索/列目录/shell/fetch/undo/verify 全部正常。
- 一批 5 个 spec（conversation / compaction / cancel / permission / plan）→ **13 passed / 1 failed（3.9 m）**，失败的是 `builtin-agent-compaction.spec.ts` 的「a transcript that outgrows the budget is compacted before it is sent」。
- 用临时诊断把最后一轮请求体逐条打出来（`test-results` 日志 + 探针复现），看到两件事：
  1. 标记写错参数：`big-2.md` 的读文件结果被压缩成 `[elided read output (path=big-11.txt): … Preview: SENTINEL-FILE-2-…]`；
  2. 更严重：**请求体里 12 条 assistant 消息的 `tool_calls` 全是 `call-read-12`**（12 轮结束时），11 轮结束时全是 `call-read-11`。

## 二、根因

- `AgentRuntime` 默认 `idFactory` 是**实例内**计数器：`() => \`rt-${++this.sequence}\``（`turn-loop.ts`）。
- 应用**每轮新建一个 runtime** 并把上一轮的 messages 当 `history` 传回（`builtin-conversations.ts` / `runtime-composition.ts:756`），于是每轮的 message id 都从 `rt-1` 重新开始。
- 实测（探针，12 轮 48 条消息）：**只有 4 个不同 id**（rt-2…rt-5 反复）。
- `compaction.ts` 的适配器用 `messageId` 建 `sourceById` 映射把压缩后的条目录回源消息；重号时后写覆盖前写，于是所有 assistant 条目都拿到**最后一条**同 id 消息的 `toolCalls`（`call-read-12`），所有 tool 条目的 `toolCallId` 也被换掉，顺带 elide 标记的参数解释错人。`callArguments` 映射同理。
- 这在**会话真正变长、第一次触发压缩之后**才出现——正好是「长会话会坏」的那类缺陷，且 PB-1…PB-15 的单测都只用单个 runtime，覆盖不到。

同时确认：同两个 spec 里的 `expect(text).not.toContain(SENTINEL(1))` 自 PB-10（elide 标记改为保留 200 字符预览）起就不可能成立——也就是说这两个认证用例**自 2026-12-29 12:19 起一直是红的**，只是因为没人再跑 e2e 才没被发现。

## 三、改法

1. **`src/main/agent-runtime/turn-loop.ts`**：把默认 `idFactory` 改成**模块级**递增 `nextMessageId()`（`rt-N`，全程唯一），删掉 per-instance 的 `sequence`。调用方显式传 `idFactory` 的行为不变。
2. **`src/main/agent-runtime/compaction.ts`**：
   - 在 TranscriptEntry 上挂一个 `Symbol`（`SOURCE_MESSAGE`）指向源消息；压缩器改写条目文本时用对象展开，symbol 会随之复制，重建时优先用它取源消息——完全不依赖 id 唯一性；
   - 保留 id 队列作为兜底（同一 id 按出现顺序 `shift()`），并把 `callArguments` 改成先到先得。
3. **两个认证 spec 的断言按 PB-10 的预览契约更新**（不是放宽，而是换成能真正证明「字节没了」的方式）：fixture 末尾追加 `[END-OF-FILE-<i>]`，断言第 1、2 个文件的**结尾标记**不在请求里（开头 sentinel 允许出现一次——那正是 200 字符预览），第 12 个文件的结尾标记仍在（最近一条照原文）；括号是必需的，`END-OF-FILE-1` 本身是 `END-OF-FILE-11` 的子串（第一次改完就是被这个坑到才红）。

## 四、验证

**单元测试（新增 2 条，撤掉修复各自会失败——已用 `git stash` 两文件实测两条同时变红）**
- `turn-loop-concurrency.test.ts`：「gives every message in a multi-turn session a distinct id even when each run builds its own runtime」——每轮新建 runtime、history 回传三轮，断言 id 全不重复；
- `runtime-wiring.test.ts`：「keeps each message paired with its own tool call when the caller repeats message ids」——给 6 轮重复 id（u/a/t 循环）的 700 字符读结果，触发 elide，断言 6 条 assistant 的 `toolCalls.arguments` 仍是 `big-1…big-6`、6 条 tool 的 `toolCallId` 仍是 `call-1…call-6`。

**真产物 A/B 探针**（`pb16-compaction-probe.cjs.txt`：用真实构建包 `out/purebio-agent/purebio-agent.cjs` + 本地 SSE 桩，12 个 23,000 字符文件、每轮新建 agent，与生产同构；`probe-before.txt` / `probe-after.txt`）：

| 包 | 48 条消息的唯一 id 数 | 第 2 个文件的 elide 标记 | assistant 调用的 id |
|---|---|---|---|
| before（`e5bb3a661` 构建，115,797 B / `cb1f22c4…`） | **4** | `path=big-11.txt` | 13 条全是 `call-read-12` |
| after（当前工作树，116,249 B / `b8cec1d0…`） | **48** | `path=big-2.txt` | `call-list-1`、`call-read-1…12` 各不相同 |

**真窗口 e2e**
- `builtin-agent-compaction.spec.ts`：**1 passed（35.3 s）**，请求体 233,785 字符（预算 240,000）、2 个 elide 标记、末尾 sentinel 断言通过（改前同一条失败）。
- `builtin-agent-long-session.spec.ts`（30 轮）：改断言前 **✘ 失败**（同一处 `not.toContain(SENTINEL(1))`）；改断言后第一次复跑又红一次——这条 30 轮会话会 **fold** 掉最早几轮，`SENTINEL(1)` 在最后请求里出现 0 次而不是 1 次，断言从「等于 1」改为「至多 1」（预览最多带一次）；再跑 **1 passed（45.0 s）**，读数：`steps=61 firstElidedStep=54 lastBodyChars=239836 elidedMarkers=3`，页面通知 `Context compacted 4×`，末轮 popover `Usage 2 turns / Input 274 / Output 38`，持久化 `count:31 inputTokens:8357 outputTokens:1159 compactionCount:4`。
- 其余 6 个 `builtin-agent-*` 文件（cancel / conversation / permission / plan / tool-turn / notebook-tool）→ **7 passed / 1 failed（12.4 m）**，唯一失败就是上面那条 long-session（改断言前）。

**门禁**：`npx vitest run src/main/agent-runtime src/main/acp src/main/reviewer` → **164 files / 2,246 passed / 3 skipped**；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`npx eslint` 改动文件 0 problems；`node scripts/build-purebio-runtime.mjs` → 116,249 B · 14 modules · sha256 `b8cec1d0…`；`npm run build:e2e` 成功（31.97 s）。

## 五、边界

- 改的是**进程内** id 生成：老版本已经存下来的会话历史里可能仍带重号 id，新代码用 symbol 配对（源消息对象本身）所以不会再错配；队列兜底只对「没有 symbol 的条目」生效。
- 认证 spec 的断言确实改了（compaction 两个文件各一处 + long-session 一处）：原断言（请求里完全不出现文件开头）与 PB-10 的 200 字符预览契约冲突。新断言证明的是「除预览外全被移除」——保留了「字节真被移除」的原意，但**不再**断言开头字符不出现。
- `builtin-agent-long-session` 首次失败与新断言复跑的成功/失败读数如实记在本档（§六）。
