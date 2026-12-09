# 撤销的那一刻，别再报一个它不知道的「第几轮」—— 2026-12-10

## 一 缺陷（不是猜的，是转写里读到的）

`builtin-agent-tool-turn.spec.ts` 的真机日志里，撤销工具回给模型的行是：

```
[builtin-tool] undo result to the model: "undid 1 change(s):\nprepare.py — removed (it did not exist before turn 1)"
```

`turn` 是**这一次 run 内的模型步序号**：`turn-loop.ts` 每个 run 都从 `for (let turn = 1; …)` 重新数。
而 checkpoint 存储是**按会话**持有的（`runtime-composition.ts` 的 `builtinCheckpointStores.forSession(...)`，
跨用户轮存活，这正是「上一轮写的文件这一轮还能撤」的来由）。于是同一条 `turn 3`
可能来自第一个用户轮，也可能来自第五个 —— 在一份完整会话的转写里，「it did not exist before turn 1」
读起来就是「这个文件在整段会话开始前不存在」，而事实是「在那一次写入之前不存在」。

模型会把这句话抄进它的下一句话，所以它不是内部日志的精度问题，是会走到用户面前的事实错误。

## 二 改法

| 落点 | 内容 |
| --- | --- |
| `src/main/agent-runtime/checkpoints.ts` | `CheckpointEntry` 去掉 `turn`：一个 run 内的步序号存进会话级记录，正是这句假话的来源；改写措辞后也没有任何读者 |
| `src/main/agent-runtime/tools.ts` | 三处 `record({… turn: context.turn})` 去掉该字段；撤销结果改为「removed (it did not exist before the change being undone)」/「restored N bytes (the bytes that change replaced)」 |
| `src/main/agent-runtime/checkpoints.test.ts` | 期望串随之更新，并新增守卫：撤销结果**不得**匹配 `/turn \d/i` |
| `src/main/acp/builtin-checkpoints.test.ts` | 三处 `record` 去掉 `turn` |

**为什么不改成「会话第几轮」**：会话级轮号只有上层（消息持久化）知道，把它塞进运行时意味着
新增一条贯穿 ACP 组合层的参数，而这句话需要的信息只是「这次改动之前有没有这个文件」。
换一个不知道的编号不如不写编号。

## 三 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| 真窗口 `builtin-agent-tool-turn.spec.ts` | **1 passed (33.0s)**；工具行逐字 `undid 1 change(s): prepare.py — removed (it did not exist before the change being undone)` |
| `src/main/agent-runtime` + `src/main/acp/builtin-checkpoints.test.ts` | **21 files / 194 passed / 3 skipped** |
| 双 typecheck | `typecheck:node` **0**、`typecheck:web` **0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| eslint（4 个改动文件，`--no-cache`） | **0 problem** |
| 变异 | 把措辞改回 `before turn 1` ⇒ `checkpoints.test.ts` **1 failed**；还原后 **7 passed** |

## 四 边界（具名）

- **这一条真窗口读数正好就是跨轮的**：spec 里写入发生在第 7 个用户轮、撤销在第 9 个用户轮（注释逐字「undo
  runs in a later turn than the write」），而旧措辞回给模型的是 `before turn 1` —— 「写入那一 run 的第 1 个模型步」
  被印成了会话的第 1 轮。缺陷与读数在同一条 spec 上对上，不需要另造场景。
- **撤销仍以「一步 = 一次改动」为准**（同一条 spec 断言另一份文件不受影响）；这次只改措辞与那个字段，
  多步全部成功/全部拒绝的语义一个字没动。
- **`ToolContext.turn` 保留**：它是工具分发契约里的一格（`tool-registry.ts` 注释写明供工具自己的日志用），
  与这条错误措辞无关，没有连带删。
