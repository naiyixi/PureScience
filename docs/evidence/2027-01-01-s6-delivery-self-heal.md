# S6.1 · 交付前自检的自愈闭环（2027-01-01）

对应计划：`docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md` §S6 第 1 条。S6 第 2 条（图表 Visual Critic）尚未动工，见文末「未做」。

## 改前

`src/main/acp/builtin-turn-runner.ts` 在 turn 结束后调用了一次 `deliveryCheck`（`runDeliverySelfCheck`），把 `missing-artifact` / `unverified-citation` 记 `log.warn` 并在结果里带上 `deliveryFindings` 就放行 —— 问题被指出，但没有人去修（PB-5 的「最后一公里」）。

## 改后

- `BuiltinTurnInput` 新增 `maxDeliveryHealRounds`（默认 **0**，保持 PB-5 的纯检查语义；生产调用点 `src/main/acp/runtime.ts` 传 **1**），结果新增 `deliveryHealRounds`。
- turn 循环改成「一趟 = 一次 `agent.run`」的 `runPass`，外层有界循环：
  1. 每趟结束后跑 `deliveryCheck`，检查对象是**最后一趟的报告正文**（交付物；也是 reviewer 从持久化 turn 重算时看到的那份），工具语料是整轮累积的 `toolRecords`（所以补查/落盘产生的新工具输出可被采信）。
  2. 有 findings 且还有预算 ⇒ 用 `healPrompt(findings)` 再跑一趟：逐条列出 `[missing-artifact] …` / `[unverified-citation] …`，并要求「要么用工具真正产出/检索到，要么从报告中删除该断言并如实写 `not reported`，然后给出修正后的最终报告」。
  3. 自愈指令以 `role: 'user'` 的 `message` 事件发布进转写（读者能看到模型是被谁要求改、改什么）。
  4. 到达上限（默认 1 轮）或取消或失败 ⇒ 停止，保留最后一趟的 findings。
- 每趟仍各自有原有的事件/用量/错误处理；`turnUsage` 跨趟累计。

## 具名断言（撤掉修复即红，已实测）

`src/main/acp/builtin-turn-runner.delivery.test.ts` 新增 3 例：
- `gives the agent one bounded extra round and reports the healed pass as clean`（两趟、heal prompt 含两条 finding 与 `not reported`、终态 `deliveryFindings` 为空、`deliveryHealRounds === 1`、转写里出现 user 角色的注入消息）
- `stops after the bound when the repaired pass still fails and keeps its findings`
- `does not inject a round when the first pass is already clean, and none when disabled`

把循环条件临时改成 `if (true || healRounds >= maxDeliveryHealRounds) break` 再跑该文件 → `2 failed | 4 passed`，还原 → `6 passed`。

## 门禁读数

- `npx vitest run src/main/acp/builtin-turn-runner.delivery.test.ts`：6 passed；`npx vitest run src/main/acp`：1650 passed（见本轮日志 `/tmp/ps-gate/s61-vt2.log`）。
- `tsc --noEmit -p tsconfig.node.json --composite false`：退出码 0（首轮暴出 3 个类型错，均已修）。
- 证据：本文件。

## 未做（S6 第 2 条 Visual Critic）

按计划要在 `.png`/`.svg` 图表产出后自动调用 `src/main/vision/` 做轻量视觉审查并回传修正（最多 1 次）。勘察结论：

- `src/main/vision/` 目前只有 **视觉证据诊断**（`vision-evidence-repository.ts` / `vision-evidence-ipc.ts`，通道 `diagnostics:list-vision-evidence`），**没有**向视觉模型发起请求的客户端。
- 宿主现有的辅助聊天调用 `src/main/acp/builtin-evidence-ledger.ts` 走 `OpenAiCompatibleProvider`，其消息体只有字符串 `content`（`openai-provider.ts:55-75`），不支持 `image_url` 多模态片段。
- 设置侧已有 `VisionModelConfiguration`（providerId + model，`src/main/settings/vision-model-owner.ts`，写入走 `settings:set-vision-model`），但主进程没有「用该配置读图」的实现 —— 投影给了外部 CLI 运行时使用。

⇒ 要在主进程做 Visual Critic，需要先补一块「视觉请求」能力：按 visionModel 配置解析 url/key → POST `chat/completions`（`content: [{type:'text'}, {type:'image_url', data URL}]`）→ 解析审查结论；再接进内置回合（识别本回合 `notebook_execute` 产出的 png/svg → 读完 → 审查 → 有硬伤时注入 1 次修正提示）。这块尚未开工。
