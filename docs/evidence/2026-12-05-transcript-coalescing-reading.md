# P2 验收读数：一趟回合，一个分片缺失的适配器，两条消息（真窗口）

日期 2026-12-05 21:4x–22:1x CST。读数是 **真实 Electron 窗口**里渲染出来的转录，不是 store 单测、
不是把事件流喂进纯函数的模拟。

## 一 为什么这个读数之前不存在

`3c595d27f` 修了分片，证据档 `2026-12-02-nominal-3.0-audit.md` 只记了**修之前**的真会话读数
（hermes 单回合 226 条消息、中位 2 字符；deepseek-harness 单回合 1257 条）。修之后没有任何一条
「在真窗口里数一遍」的读数 —— 缺的正是 P2 验收判据（「同一回合消息中位长度 ≥60 字符」）本身。

同时查清了一个更值得记的事实：**e2e 夹具一直在发 `messageId`**（`e2e/fixtures/fake-opencode.mjs`，
`messageId: replyMessageId`），也就是 claude-code 的形状 —— 唯一转录一直正常的适配器。所以任何
e2e 车道都不可能撞见这个缺陷。夹具补了 `PURESCIENCE_E2E_OMIT_MESSAGE_ID=1`：省略该字段，
形状与 hermes / deepseek-harness 一致。

## 二 仪器

新 spec `e2e/certification/transcript-coalescing.spec.ts`：开真窗口 → 建项目 → 发一句提示 →
夹具把一段 330 字符的答复切成 **40 片**、且**不带 `messageId`**。读数从渲染层的 `[data-message-id]`
节点取（`WorkspaceMessageScroller` 用的就是这批节点），量三件事：

- `fragments`：自身文本是答复的一个 1–12 字符片段的节点数（缺陷形状）；
- `wholeReplyMessages`：自身文本已包含完整答复的节点数；
- `medianLength`：全部消息节点文本长度的中位数。

两处仪器坑（都记在这里，别再踩）：① 滚动器给**外层行**和**内层消息**都打了同一个
`data-message-id`，直接 `querySelectorAll` 会把每条消息数两遍（第一趟读数因此是 `[53,53,410,399]`、
`wholeReplyMessages=2`）⇒ 只取最外层节点；② 消息节点的 `innerText` 含复制按钮等界面文字，
长度比正文多十几字符（399/410 对 330），所以判「包含完整答复」用归一化后的子串匹配，不用等长比较。

## 三 A/B：同一趟真窗口、同一份事件、只换一行

把 `workspace-events.ts` 的 `streamId` 从 `resolveAssistantStreamId(event)` 换回修复前的
`createRuntimeStreamId(event)`，重编（`npx electron-vite build`，24.9 s / 29.6 s），同一 spec 再跑一趟。

| 项 | 修复前 | 修复后 |
| --- | --- | --- |
| 消息节点数 | **41** | **2** |
| 其中片段节点（1–12 字符） | **39** | **0** |
| 含完整答复的节点 | **0** | **1** |
| 消息长度中位数 | **9 字符** | **232 / 245 / 226**（三趟） |
| 首片长度样本 | `[0,9,8,9,9,8,9,9]` | `[53, 436]` |

修复前那趟**读不到答复**：`sendPrompt` 等 `getByText('One agent turn lands in this transcript')`
超时 —— 40 片各占一个节点，任何一片都不是那句话。这不是断言写得太严，是缺陷本来的形状。

修复后连续三趟：`[53,399] median=226`、`[53,410] median=232`、`[53,436] median=245`，`fragments=0`、
`wholeReplyMessages=1`，两次 `1 passed (11.5 s / 12.1 s)`。重启后再读一遍（同一个 spec 的第二段）仍
只有一条消息 ⇒ 合并不是渲染期内存里的假象，落盘的也是这一条。

## 四 复跑

```
npx electron-vite build                       # 或 npm run build:e2e
PURESCIENCE_E2E_STREAM_CHUNKS=40 PURESCIENCE_E2E_OMIT_MESSAGE_ID=1 \
  npx playwright test e2e/certification/transcript-coalescing.spec.ts --reporter=line
```

spec 自己在 `beforeAll` 里设这两个变量、`afterAll` 归还（`workers: 1` 同一进程顺序跑文件，
不还会决定下一个 spec 文件量到什么）。

## 五 边界（具名，别读成更多）

1. **后端是夹具不是 hermes**：本轮证的是「不带 `messageId` 的适配器」这一类形状，以及产品自己的
   分片合成器在真窗口里的行为。真 hermes 会话的读数仍是审计档里修复前那一组（226 条 / 中位 2）；
   修复后**没有**再对真 hermes 会话数一遍。
2. `deepseek-harness` 本轮完全没跑（本机未安装该后端）。
3. 中位数含用户那条消息（53 字符），不含界面文字 —— 判据是「≥60」，两侧的读数（9 对 226–245）离
   阈值足够远，取哪种口径都不改变结论。
4. 本 spec 进 `e2e/certification` ⇒ 会进 P0 认证车道，单趟约 12 s。
