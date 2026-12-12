# 事件字段被逐字段重建剪掉（五项）—— 真机前就能看出的缺陷

日期：2026-12-12

## 怎么发现的

追「工具维度记账」的数据源时读到 `AcpRuntimeSnapshotOwner.appendEvent`：它是**逐字段重建**事件对象（不是展开入参），
于是**类型里有的字段，没写进这个字面量就等于不存在**。用脚本把 `AcpRuntimeEvent` 的声明字段和这个字面量的 key
做差集，得到五项：

```
missing: contextUsage, terminalContextWindow, handoffFailure, terminalOutput, terminalExitCode
```

（`text` / `image` / `raw` 也报缺，但那三个是经局部变量写的简写属性，属误报。）

## 这不只是「记漏了」

- **`terminalOutput`**：ACP 侧从 `_meta.terminal_output.data` 解析出来（`runtime-events.ts:89`），渲染层
  `src/renderer/src/lib/acp/workspace-events.ts:604` 把它写进活动行，`SessionInfoCard` / `workspace-tool-activity-details`
  再据此渲染输出片段。快照这一剪，**这条链路在 ACP 会话里一直是空的**：UI 分支存在、数据永远 undefined。
  远测看 `src/main/tasks/task-runner.ts:733`（`event.terminalOutput ?? existing?.terminalOutput`）同理。
- **`terminalContextWindow`**：`src/main/telemetry/runtime-spans.ts:90` 从它取模型名，剪掉后遥测拿不到上下文窗口模型。
- **`handoffFailure`**：`runtime-coordinator.ts:621` 生产、无人消费（消费方缺失本身是另一件事），剪掉后连排查都看不到。
- **`contextUsage`**：渲染层走快照投影拿上下文用量，事件上的这份目前无消费者；保留只为不再无声丢字段。

## 修法（两件事，缺一不可）

1. 把五项补进 `appendEvent` 的拷贝列表。
2. 补一条**会随类型前进而变红**的守卫：`runtime-snapshot-owner.test.ts` 里声明
   `const fullEventSample: Required<AcpRuntimeEvent> = { … 36 个字段 … }`。给 `AcpRuntimeEvent` 加字段时这个样本
   **编译不过**，逼着人来改；再运行下面的循环，`appendEvent` 漏拷就当场失败：

   ```ts
   for (const key of Object.keys(fullEventSample) as (keyof AcpRuntimeEvent)[]) {
     expect(published[key], `appendEvent dropped ${String(key)}`).toEqual(fullEventSample[key])
   }
   ```

**会红的证据**：手动删掉 `terminalOutput: event.terminalOutput,` 那一行后重跑，得到

```
× publishes every field of the event type, not the ones it happens to remember
AssertionError: appendEvent dropped terminalOutput: expected undefined to deeply equal 'a.txt'
  Tests  1 failed | 2 passed (3)
```

恢复后 `Tests 4 passed (4)`。

## 顺带加的一道闸

`terminalOutput` 原本无长度上限（`cat` 一个大文件就是一条事件），而事件会被保留（`MAX_EVENTS = 500`）并在**每次
快照**里重发给渲染层。于是复制时加了 16 KiB 上限 + 截断标记，和图片字节预算同一理由：**不让一条命令决定整个快照的大小**。
`terminalExitCode` 不受截断影响——失败是从退出码读的。用例「keeps a huge terminal output from deciding the size of
every snapshot」断言输出被截、退出码仍在。

## 读数

```
npx vitest run src/main/acp/runtime-snapshot-owner.test.ts      → Tests 4 passed (4)
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false → 0 错
npx vitest run src/main/acp src/main/tasks src/main/telemetry   → 见提交说明（附原始行）
```

## 未做的事（明写）

- **没在真窗口里看终端输出真的显示出来**：这次是「数据不再被剪掉」+ 单测断言，不是像素读数。要证到 UI，需要一次
  真跑 ACP 会话、跑一条会输出多行的 shell 命令、截图工具卡片。
- **`handoffFailure` 仍然没有消费方**：字段送到了，但界面/日志没读它；这是下一件事，不是这次的范围。
- 事件里的 `contextUsage` 依旧无消费者（上下文用量走快照投影）；保留只为不再无声丢字段。
