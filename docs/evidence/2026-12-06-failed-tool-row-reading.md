# P3 验收读数：失败的工具行说得出「谁失败了、为什么」（真窗口）

日期 2026-12-06 00:1x–00:5x CST。读数是真实 Electron 窗口里渲染出来的转录：行的文本、展开后的
Output 面板文本、以及**重启后**再读一遍的同一行。

## 一 为什么这个读数之前不存在

P3 的两半代码都在 `3c595d27f`（`src/main/acp/runtime-events.ts`：失败且无任何细节时写入
`The agent reported this call as failed without any output (<tool>).`）与 `ceff21708`
（`session-store-run-activity-helpers.ts`：没有 title 时退回 provider 自己的工具名）里，但
`git grep` 在 `e2e/` 里除夹具外零命中 —— 没有任何 spec 在真窗口里读过这两件事。审计档
`2026-12-02-nominal-3.0-audit.md` 记的是**修之前**的形状（hermes 22 条 failed 活动 `rawOutput` 全空）。

## 二 仪器与一个真实约束

夹具新增 `PURESCIENCE_E2E_FAILED_TOOL=1` + 提示词 `Run the failing tool fixture.`：发一个
`tool_call`，`status: 'failed'`、`title: ''`、无 content、无 rawOutput，只带 `_meta.toolName = 'write_file'`。

**约束（踩过一次）**：第一版夹具**省略** `title` 字段，应用回了

```
Error handling notification … code: -32602, message: 'Invalid params'
  update: { content: [Object], sessionUpdate: [Object], title: [Object], … }
```

`@agentclientprotocol/sdk` 的 `zToolCall` 里 `title: z.string()` 是**必填**（`content` 可省，默认 `[]`）。
所以「没有标题」在协议上就是**空字符串**，不是缺字段。这条写进夹具注释，免得下一个人再撞。

新 spec `e2e/certification/failed-tool-row.spec.ts`：开真窗口 → 建项目 → 发一句提示 → 等回合结束 →
读 `[data-testid="tool-chip"]` 的文本；行可展开则点开读 `[data-testid="tool-details"]`；再数一遍
整个渲染树里文本**恰好等于** `Tool activity` 的节点数；最后 `app.restart()`，从「Recent sessions」
重新打开同一会话，再读一遍同样的三样。

## 三 A/B（同一份夹具、同一窗口，只把运行时的补白那段关掉，重编）

把 `runtime-events.ts` 里 `if (update.status === 'failed' && !hasToolFailureDetail(detail))` 临时改成
`if (false && …)`，`npm run build:e2e`，同一 spec 再跑。

| 项 | 修复前（无补白） | 修复后 |
| --- | --- | --- |
| 行文本 | `Tool failed: write_file` | `write_file` |
| 行可展开 | **否**（`aria-expanded` 不存在） | 是 |
| 展开后的 Output | **不存在**（连面板都没有） | `OUTPUT The agent reported this call as failed without any output (write_file).` |
| 恰好写着 `Tool activity` 的节点 | 0 | 0 |
| 重启后再读 | —（本趟已红） | 行与 Output 逐字相同 |

修复前那趟红在 `expect(panel).toBeVisible()`：容器里根本没有 `[data-testid="tool-details"]` ——
失败行是个死胡同 chip，读者点不出任何原因。这就是「红点没原因」在界面上的原形状。

修复后那趟绿（`1 passed`，22.0 s）；日志逐字：

```
[p3] failed tool row: write_file
[p3] failed tool row output: OUTPUT The agent reported this call as failed without any output (write_file).
[p3] after relaunch row: write_file
[p3] after relaunch output: OUTPUT The agent reported this call as failed without any output (write_file).
```

## 四 边界（具名）

1. **`Tool activity` 那一格是「0 个节点」，不是「从有到无」**。这个夹具里的工具一直有
   `providerToolName`，而行标签走的是 `getToolDisplayName`（本来就先取 provider 名），所以
   `ceff21708` 改动的是 `activity.title`，在这条形状上**没有独立的可见面**。计划档里
   「泛化标题清零」的判据因此只以「渲染树里 0 个该文本节点」成立；要读到「从 `Tool activity`
   变成工具名」的对比，需要一条**既无工具名也无 kind** 的调用，而那种调用在界面上本来就没有
   可读身份。这条如实记，不把 0 读成「回归被防住了」。
2. 后端是夹具不是 hermes：证的是「失败且无输出的 `tool_call`」这一类形状 + 产品自己的补白与
   标签逻辑；真 hermes 会话修复后的读数本轮未取（它需要真实 API key 与一次真失败）。
3. 只读了 edit 类工具。execute 类失败行有 Command/Output 两种段落（同一条 `getOutputText`），
   未单独取读数。

## 五 门禁

见本轮提交信息：双 typecheck 0/0、改动文件 eslint 0、`vitest run scripts/ci`、
`scripts/pre-push-checks.sh` 八段。
