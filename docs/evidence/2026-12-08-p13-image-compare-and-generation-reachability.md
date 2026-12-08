# P13：图像版本"可对比"补上，以及"生成"为什么还没有真读数（2026-12-08）

判据（台账）：**两个版本可对比并回退**。

## 一、回退：已有真读数（不是本轮做的，但本轮复核过）

`e2e/certification/artifact-version-restore.spec.ts` 在真窗口里：v1 → 编辑成 v2 → 点「以这一版为准」→
真会话里出现 **v3**，`checksum` 与 v1 相同、与 v2 不同；窗口跟着跳到 v3。
读数：`[p13] versions=1,2,3 restored=df4e41af… checksum=83b8477ef6b1`（20.0s，见
`2026-12-08-p13-artifact-restore-reading.md`）。

## 二、对比：文本早就有，**图片之前是对不了的**（本轮补上）

`ArtifactCompareDialog` 原先把两版都当文本读（`readArtifactFullText` → 行 diff）。对一张 PNG 来说：

- 以 UTF-8 读二进制是 mojibake，行 diff 会显示"每一行都变了"——对两张**完全相同**的图也说变了；
- 读者真正要问的是"还是那张图吗、哪里不一样"，行 diff 回答不了。

改动（`src/renderer/src/pages/workspace/ArtifactCompareDialog.tsx`）：

- 当两个版本 `mimeType` 都以 `image/` 开头时，走图片分支：两侧各读一次 `artifacts.readPreview({encoding:'base64'})`，
  渲染 `data:` URL，左右并排，每侧标注字节数与 checksum 前 12 位；
- 顶部结论用 checksum 判定：`Identical bytes` / `Different bytes`（9 种语言都补了词条）；
- 超过 12 MB 的一侧不读，直接给"太大"的既有提示；
- 文本分支一字未动。

单测（`ArtifactCompareDialog.test.tsx`，新增 2 例）：
- 两版不同 checksum → `compare-image-pair` 出现，两侧 `src` 分别是 `data:image/png;base64,BASE64A / BASE64B`，
  结论 `Different bytes`，且**文本 diff 面板不渲染**（证明没有走回文本路径）；
- 两版同 checksum → `Identical bytes`。

```
npx vitest run src/renderer/src/pages/workspace/ArtifactCompareDialog.test.tsx src/renderer/src/i18n
 Test Files  7 passed (7)   Tests  70 passed (70)
tsc -p tsconfig.web.json → 0
```

## 三、"图像生成"为什么没有实机读数 —— 不是没测，是**当前构建里没有一条能走到的路**

`image/generate_image` 这个工具的每一块都在：descriptor（`connectors/descriptors/image.ts`）、
真调用（`images/image-generation.ts`）、写工件的 handler（`connectors/image-generation-preview.ts`）、
本地处理器注册（`ipc.ts:1520 localToolHandlers['image/generate_image']`）、单测与带假服务器的 e2e 单测。
缺的是**调用方**。逐条查过：

1. **Agent（ACP）看不到连接器工具**：`src/main/acp/*.ts` 里 0 处引用 `ConnectorService`；它交给 agent 的
   MCP 服务器只有 artifact / notebook / plan / memory / context-summary（`acp/session-capability-owner.ts:438`）。
2. **Notebook 的 MCP 工具不收 repl**：`notebook/mcp-server.ts:52` 的 `language` 是 `z.enum(['python','r'])`，
   而 `host.mcp` 只存在于 control-plane repl（Node）内核（`host-mcp.integration.test.ts:6`）。
3. **就算调到了，写工件也要"当前回合"**：`acp/runtime.ts:1363` 的
   `writeArtifactForCurrentRun` 第一条就是 `if (!this.artifactTurns) throw new Error('No active assistant turn …')`。
   用户在 repl 单元格里手敲 `host.mcp('image','generate_image',…)` 时并没有活跃回合。

结论：**"生成"不是能跑但没跑绿，而是这条路在今天的构建里走不通**。所以本轮没有为它写 spec ——
写一个必然红（或必须作弊）的 spec 只是把缺口藏起来。

## 四、立案：P13b（生成侧要接一条真通道）

两条候选，任选其一，都要**改产品**而不是改测试：

- **A（推荐）**：给会话一个 `purescience_connectors` MCP 服务器（同 artifact/notebook 的做法），
  把已启用连接器的工具暴露给 agent；权限沿用现有 connector 审批闸。
- **B**：允许 `notebook_execute(language:'repl')`，并把 `writeArtifactForCurrentRun` 放宽到
  "当前回合不在时，挂到该会话最近一次运行或新建一个 run"。

A 更符合现有架构（工具本来就是给模型用的），B 会把 control-plane 内核（含 `host.mcp`、compute RPC）
暴露给模型，安全面更大。A 做完后的验收：真窗口里 agent 调一次 → v1、同 filename 再调 → v2，
然后本轮的对比 UI 就能直接对这两版读数。

## 这份记录**不**证明的事

- 图片对比 UI **没有**在真窗口里跑过（本轮只有单测 + 类型检查）。原因写得很直白：没有一条能造出
  "同一个工件两个图片版本"的用户路径。等 P13b 接上后，这条 spec 才能写。
- 生成侧一切结论（1/2/3）都来自代码路径检查，没有一条来自实机尝试——因为不存在可尝试的入口。
