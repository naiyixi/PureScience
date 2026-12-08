# P13b — 内置 agent 的图像生成：接线完成，真窗口读数未取（2026-12-08）

P13b 原来的判词是「生成侧无路可达」，不是「没测」：ACP 不给 agent 连接器工具（`src/main/acp/` 零处
`ConnectorService`），`notebook_execute` 只收 python/r，`writeArtifactForCurrentRun` 在没有活跃回合时抛错。
这一轮把这条路打通到**工具真的能被模型调用**，但最后一格读数没取到，原因写在第 4 节。

## 一、接线（4 个文件）

| 文件 | 改动 |
| --- | --- |
| `agent-runtime/tools.ts` | `WorkspaceToolOptions.generateImage` 可选；**提供时才注册** `generate_image` 工具。结果只回 artifact id 与文件名，不回 base64；`defaultTimeoutMs` 180s（文生图是网络往返 + 厂商排队，workspace 工具的默认预算太短） |
| `agent-runtime/assemble.ts` | `PureBioAgentOptions.generateImage` 透传到工具层 |
| `acp/runtime.ts` | `builtinTurn` 工厂的入参多一个 `writeArtifactForCurrentRun`，由运行时**绑定**后递进去（分离的方法会丢 `this`） |
| `acp/runtime-composition.ts` | `builtinTurn` 里用 `resolveImageGenerationTarget()` + `createImageGenerationHandler({resolveTarget, writer})` 组装，再以 `generateImage: (args) => handler(args, {sessionId})` 交给 `createPureBioAgent` |
| `settings/service-capabilities.ts` | `AcpSettingsCapabilities` 增 `resolveImageGenerationTarget`（与窗口里那个连接器工具用同一个解析，两边不会对「哪个 provider 出图」各说一套） |

## 二、三个设计判断（都不是随手写的）

1. **工具存在与否按「能不能真的工作」决定。** 每回合构建 agent 时解析一次图像 provider；解析不到就不注册
   `generate_image`。理由写在代码里：一个只能回答「请先配置 provider」的工具会让模型花回合去撞墙。
   代价是改配置要等下一回合生效 —— 而 agent 本来就是每回合重建的，所以这个代价是零。
2. **结果只回工件身份，不回像素。** 图已经写成本轮工件、窗口会渲染；把 base64 塞进对话只是烧上下文。
   单测用正则 `[A-Za-z0-9+/]{200,}` 钉住这一点。
3. **`resolveTarget` 在 handler 内部再解析一次。** 网关是**调用时**的事实（长回合里用户可能改配置），
   拿一份早先的快照会把图发到旧主机。

## 三、验证到的

```
npx vitest run src/main/acp src/main/agent-runtime
  Test Files  116 passed (116)      Tests  1708 passed (1708)    (65.06s)

npm run typecheck:node            → 0
eslint（改动文件，--no-cache）    → 0 error 0 warning
```

工具层单测 3 例（`agent-runtime/tools.test.ts`）：
- 没有缝时 `generate_image` **不在**工具列表里（存在性在注册期决定，不是调用期报错）；
- 一次生成的返回里只有工件名（`saved panda.png`）与 `model`，没有大段 base64；
- 空 prompt 在调用厂商**之前**就被拒。

## 四、没取到的读数（为什么 P13b 不算收口）

plan 的验收判据是：真窗口里 agent 用同一 filename 连调两次得到 v1/v2，再用 P13a 的对比 UI 读数。

本机没有配置图像 provider —— `resolveImageGenerationTarget()` 返回 `undefined`，于是这条回合里
`generate_image` 根本不会注册。**这不是 bug，是上面第 1 条判断的必然结果**：没有出图的地方就不给工具。
因此这条读数需要先接一个能出图的 OpenAI 兼容 provider（例如本地跑一个 images endpoint），再开真窗口让
agent 连调两次。这一段没做，台账写 ⚠️ 而不是 ✅。

附带说明：我试过给 `runtime.test.ts` 加一条「工厂确实拿到 writer」的用例，但它要为 `createSession` 造一个
完整的 ACP 后端桩，代价远大于它证明的事（这一层已经被类型检查与 1708 条用例覆盖），所以撤掉了，没有留在
仓里当一条脆弱的测试。

## 五、下一步（很小）

1. 起一个本地 OpenAI 兼容 images endpoint（或填一个能出图的服务）；
2. 真窗口里让 agent 说「生成一张 X 的图」→ 同 filename 再要一次 → 期望 v1/v2；
3. 用 P13a 的对比 UI 读数，落 `docs/evidence/`，plan 的 P13b 才能从 ⚠️ 改 ✅。
