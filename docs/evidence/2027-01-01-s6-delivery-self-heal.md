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

⇒ 要在主进程做 Visual Critic，需要先补一块「视觉请求」能力：按 visionModel 配置解析 url/key → POST `chat/completions`（`content: [{type:'text'}, {type:'image_url', data URL}]`）→ 解析审查结论；再接进内置回合（识别本回合 `notebook_execute` 产出的 png/svg → 读完 → 审查 → 有硬伤时注入 1 次修正提示）。

### S6.2 第一半已落盘（视觉请求能力本身）

- `SettingsService.resolveVisionChatTarget()`（`src/main/settings/service.ts`，紧邻 `resolveAuxiliaryChatTarget`）：读 `settings.visionModel` 的 providerId + model，按同一个 `resolveProvider` / `openAiChatCompletionsUrl` 解析成 `{url, model, key?, providerName?}`；未配置、provider 失效或解析不出 URL 时返回 `undefined`（不猜默认端点）。用例在 `src/main/settings/service.providers.test.ts`：无 Vision 模型时 undefined、只有 provider 没有 Vision 模型时仍 undefined、保存后得到 `https://api.deepseek.com/v1/chat/completions` + 该模型 id + key。
- `src/main/vision/vision-critic.ts`（新）：`CRITIC_PROMPT`（只报硬伤、回答单个 JSON）、`parseVisionCritique`（容忍围栏/前后文，截 5 条 issue；`defect` 且无 issue 文字判 unparsable）、`requestVisionCritique({target, imagePath, fetchImpl?, timeoutMs?, readBytes?})`。契约：**`unavailable` 不等于 `ok`** —— 未配置、非栅格图（不含 svg）、读文件失败、HTTP 非 2xx、非 JSON、无 content、结论不可解析都返回 `unavailable` + detail。
- 单测 `src/main/vision/vision-critic.test.ts` 9 例：POST 到精确端点、带 Bearer、body 含 `model`/`temperature: 0`/text 片段/`image_url` data URL；defect 透传 issue；四类 unavailable 路径。

### S6.2 第二半已完成（接入内置回合）

- **bridge 图层落盘**（`src/main/acp/builtin-notebook-bridge.ts`）：新增 `imageScratch?: { directory; nextIndex }` 选项；`flattenToolResult` 遇到 MCP `image` 项且给了 scratch 时，把 base64 写成 `<directory>/tool-image-<n>.<ext>`（按 mimeType 定扩展名，jpeg→.jpg），占位文本改为 `[image/png: N base64 chars omitted; shown in the notebook preview; saved at <path>]`；不给 scratch 时与原行为一致。单测（`builtin-notebook-bridge.test.ts`）用真实临时目录验证：文本含 `saved at …/tool-image-0.png`、磁盘字节与 base64 一致；不给 scratch 时只有原占位。
- **装配**（`src/main/acp/runtime-composition.ts`）：开 notebook bridge 时传 `imageScratch: createToolImageScratch(sessionId)`，目录 `join(tmpdir(), 'purescience-tool-images', encodeURIComponent(sessionId))`、序号在 bridge 生命周期内单调递增（重绘不会覆盖正在被读的那张）；`runtimeOptions` 增加 `resolveVisionChatTarget: () => settingsService.resolveVisionChatTarget()`。
- **回合循环**（`builtin-turn-runner.ts`）：`chartCritique?: (imagePath) => Promise<VisionCritique>` + `maxVisionCriticRounds`（默认 0），结果新增 `visionCritique?: { reviewed, defects, rounds }`。一趟结束后：self-check 有 findings 走 S6.1 的 heal；否则从**本趟**工具文本里用 `saved at ([^\]]+\.(png|jpe?g|webp))\]` 收集新路径（每趟最多 2 张、已审过的不再审），逐张调 `chartCritique`；`defect` ⇒ `chartPrompt` 列出路径与 issue，要求改绘图代码并重跑那一格以真正重绘，再给出修正后的最终报告；`unavailable` 只 `log.warn` 不回灌；重绘后复审为 `ok` 即结束。
- **运行时**（`runtime.ts`）：`AcpRuntimeOptions` 增 `resolveVisionChatTarget`；`runBuiltinTurn` 传 `maxVisionCriticRounds: 1` 与 `chartCritique`（先解析目标，`undefined` 时返回 `unavailable` 文案 `no Vision model configured`，否则 `requestVisionCritique({ target, imagePath })`）。没保存 Vision 模型时 critic 整段不运行（不猜端点、不额外要一轮）。
- 单测：`builtin-turn-runner.delivery.test.ts` 加 2 例（缺陷→回灌→重绘干净，`visionCritique {reviewed:1, defects:1, rounds:1}`，且发布 user 角色消息；unavailable 不回灌、无图时不调用 `chartCritique`）。

**仍未做**：真机端到端取证（真模型 + 真实图表 png 走一遍 review→defect→redraw）—— 需要配置好的 Vision 模型与一次真实绘图回合；本轮只有单测与类型/构建门禁。S6 第 2 条按标准属「代码已接通、实机未验」。

## S6.2 真机取证第一次（2027-01-01，未触发 critic）

- 打包：`npm run build:unpack`（未签名，`UNPACK_RC=0`）；用 `PURESCIENCE_E2E_STORAGE_ROOT=/tmp/ps-s6v` + 复制真实 `settings.json` 启动，**钥匙串解密无报错**（`main.log` 中 keychain/decrypt 计数 0）——此前「测试构建解不开密钥」的顾虑在这一版不成立。
- 运行时：从 `purescience.work` 下载到 3.2.7 内置运行时包（`builtin runtime source: downloaded, version 3.2.7`），notebook / knowledge / chemistry 三个 bridge 均 ready。
- 驱动：CDP 调 `window.api` 建项目→建会话（`projectName` 必须传项目 id，否则 `Project not found`）→`acp.sendPrompt` 要求画 A/B/C 柱状图。真实回合跑完：`tool: 28, message: 504, artifact: 1, stop: end_turn`，产出 `artifacts/<project>/<session>/.pending/artifact-run-…/chart.png`。
- **critic 没触发**：`chartCritique` 只认 notebook bridge 占位里的 `saved at <path>`，而这次图表是经 artifact 通道落盘的，工具文本里没有该标记；`/private/tmp/purescience-tool-images/<session>/` 目录建了但为空；`main.log` 无 `chart critic` 行。
- 结论：需要再接一路「本回合产物里的 png/jpg/webp」（artifact 通道）才覆盖真实回合，当前只覆盖了 notebook 内联显示图这一路。

## S6.2 第二路图片来源：artifact 通道（2027-01-01 实现）

真机第一次取证暴露的缺口：真实回合的图表由 `write_artifact_file` 写进 `.pending/artifact-run-<ts>/chart.png`，工具文本里没有 `saved at` 标记，notebook bridge 的图池为空，critic 静默不触发。

改动：

- `builtin-turn-runner.ts`：`BuiltinTurnInput.listTurnImages(sinceMs)`，回合结束把「工具文本 saved-at 路径」与「artifact 通道列出的图」合并去重、取最多 2 张；新增 `chart critic reviewed chart` / `chart critic idle`（带 marked/artifacts 计数）两条 info 日志。
- `runtime.ts`：`AcpRuntimeOptions.listTurnImages(sessionId, sinceMs)`，在 `runBuiltinTurn` 参数里绑定当前 sessionId。
- `runtime-composition.ts`：`listSessionArtifactImages`（扫描 `<dataRoot>/artifacts/*/<sessionId>` 深度 ≤5，取 mtime ≥ 本轮开始 的 png/jpg/jpeg/webp，最多 6 条）+ `listSessionArtifactImagesSettled`（最多 10 次 × 400 ms，命中即停）。
- 单测：`reviews a chart that only the artifact channel reported, without a saved-at marker`（无 saved-at 标记，仅凭 listTurnImages 也能回灌缺陷并重绘）——4 files / 29 passed。

时序实测：真实回合里 chart.png 的 mtime 18:56:58.198 晚于回合末扫描 18:56:58.191 仅 7 ms（前一轮是 3 ms），说明 pending 产物在 pass 循环结束后才落盘；单次扫描与 1 s 重试都不够，故窗口放宽到 4 s。

未完成：放宽窗口后的**真机重跑**尚未拿到 critic 日志——重试由于宿主 macOS 负载（Finder 100% CPU、load 4–9、可用内存 ~155 MB）导致 Electron 主进程事件循环停滞（日志 `event loop stalled`）、CDP 端口无响应，属环境问题，非代码失败。
