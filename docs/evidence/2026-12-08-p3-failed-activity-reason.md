# P3 失败活动自述原因（2026-12-08，部分）

## 做了什么

失败的工具行此前是「红的、什么都不说」：适配器只报工具调用，回合失败/被取消/会话重置这三条路径
都会把未完成的活动标成 `failed`，但没有任何一处记下原因。读者分不清是回合失败、用户取消，还是会话被重置。

现在由**关闭活动的那一处**记录原因（只有它知道是哪条路径）：

- `ToolActivity.failureReason?: { code: 'turn-failed' | 'turn-interrupted' | 'session-reset'; detail?: string }`
- `failOpenActivities(activities, failureReason?)`——只给本次真正关闭的活动写原因，已带原因的不覆盖
  （避免后续清扫把更早、更准的原因冲掉）
- 三个调用点各传自己的码：回合失败带 provider 错误文本、中断带中断原因、会话重置不带 detail
- 行内渲染一行灰色说明：`tool-chip-failure`，文案走 9 语种（`ws.toolFailure.*`）

## 读数

```
tsc -p tsconfig.web.json            exit 0
eslint --max-warnings=0（7 个文件）  0 problems
vitest stores + i18n                627 passed
  其中新增                          helpers 3 例（写入原因 / 不覆盖已有 / 无原因不编造）
                                    row 渲染 2 例（有原因显示含 detail、无原因不显示）
```

## 与计划判据的差异（要写清，不许读成更强）

计划写的是「失败活动 `rawOutput` 非空且含工具名；`Tool activity` 泛化标题清零」。实际做法与差异：

1. **原因落在 `failureReason`，不是塞进 `rawOutput`**。`rawOutput` 是适配器给的原始载荷，
   往里塞我们自己的字符串会污染导出与比对逻辑；类型化字段更干净，也能让渲染层按码本地化。
2. **`Tool activity` 兜底仍在**。工具名映射本来就有（适配器不带标题时用 `providerToolName`），
   但**名称为空**时仍回落到 `Tool activity`——这条有既有单测钉着，且空白标题总得渲染点什么。
   要做到"清零"得先决定空名称该显示什么（如 `unknown tool`），属于文案决定，未擅自改。

## 还没做（P3 仍是部分）

- **没有一次真实失败回合的实机读数**：单测与渲染测试覆盖了数据与呈现，但没有在真窗口里跑出
  「工具调用中途失败 → 行上出现原因」这条链路，按三段式（真入口 → 真执行 → 真数据）还差最后一段。
- 失败活动的原因没有进入会话包导出，打包后的读者看不到（下一刀）。
