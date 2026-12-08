# 自研运行时的工具回合：真窗口写出 36 字节、失败调用自报 ENOENT（2026-12-08）

对应排期 W1 · #28（运行时骨架：会话循环 / 消息序列化 / 工具调度 / 取消 / 错误面）与 #29（最小工具集）。
本档只记录**这次在真窗口里跑出来的读数**；没有读到的部分写在 §四，不写成 0、不推断。

## 一 为什么补这一条

#28 的验收口径是「新建会话 → **完成一次工具回合**；每个失败必须自述原因」。
在此之前，自研运行时在真窗口里只有两类读数：

- `builtin-agent-usage.spec.ts`：模型报用量 → 界面显示（文字回答，无工具）；
- `builtin-agent-cancel.spec.ts`：停止控制。

工具循环（模型提调用 → 应用自己的工具执行 → 结果以 `role: "tool"` 回喂 → 最终答复；失败调用带原因）
只有单测（`src/main/agent-runtime/{turn-loop,tools,tool-registry}.test.ts`），没有一次窗口读数。

## 二 新 spec 与做法

`e2e/certification/builtin-agent-tool-turn.spec.ts`（新增）。两个回合、两次工具调用，都是**应用自己的工具**在
**真实的会话工作目录**上执行：

| 回合 | 模型提出 | 断言 |
| --- | --- | --- |
| 1 | `write agent-note.csv`（CSV 内容） | ① 首个请求带工具清单（read/write/edit/list/search/shell）；② 第二个请求的最后一条是 `role: "tool"`、`tool_call_id: "call-write-1"`，正文逐字 `wrote 36 bytes to agent-note.csv`；③ **本进程**从会话工作目录读回该文件，内容与写入逐字节相同（36 字节）；④ 界面上这一行是 `purebio · write`，展开面板里有 Input/Output 两段，Output 就是那句 `wrote 36 bytes …`。 |
| 2 | `read missing-note.csv` | ⑤ 回喂给模型的正文逐字以 `[tool]` 开头，含 `missing-note.csv` 与 `ENOENT: no such file or directory`（并带绝对路径）；⑥ 界面上这一行是 `purebio · read`，展开面板的 Output 与⑤同一句。 |

提供方是 spec 自起的 OpenAI 兼容 SSE 桩（`tool_calls` 帧 + `finish_reason: "tool_calls"`）。**桩只决定模型说什么**；
从请求到落盘、到行上那句话，全部是应用自己的代码（`OpenAiCompatibleProvider` → `AgentRuntime` →
`ToolRegistry.dispatch` → `createWorkspaceTools` → 渲染层事件）。

会话工作目录取自运行时自己的状态（`api.acp.getState().cwd`），本次读数逐字：

```
cwd=/var/folders/.../purescience-electron-e2e-HDva8A/storage/PureScience-DEV/workspaces/fe73dc01-5bce-47a3-a0f5-831704775fb3
```

即应用自己的每会话工作区（`…/workspaces/<sessionId>`），**不写用户主目录**；E2E 的数据根在临时目录里，跑完即弃。

## 三 读数（本机现取）

| 项 | 读数 |
| --- | --- |
| 本 spec | `1 passed (31.2s)`（单独跑）；与另两条 builtin spec 同跑 `3 passed (1.8m)` |
| 工具回喂正文（成功） | `wrote 36 bytes to agent-note.csv` |
| 磁盘比对 | `bytes=36 equals="true"`（内容 `condition,value\ncontrol,1\ntreated,2\n`） |
| 工具回喂正文（失败） | `[tool] tool "read" failed: Error — ENOENT: no such file or directory, stat '…/workspaces/<id>/missing-note.csv'` |
| 界面行 | `purebio · write` / `purebio · read`；面板 Output 与上面两句逐字一致 |
| 双 typecheck | `tsc -p tsconfig.node.json` **EXIT=0**；`tsc -p tsconfig.web.json` **EXIT=0** |
| lint | `eslint --no-cache e2e/certification/builtin-agent-tool-turn.spec.ts` **EXIT=0** |
| `build:e2e` | ✓ built in 1m 22s（跑真窗口前的一次构建） |

另：同批复跑 `builtin-agent-usage.spec.ts`（用量）与 `builtin-agent-cancel.spec.ts`（取消）均 **passed**，
三条 spec 之间没有互相干扰。

## 四 边界（具名）

1. **提供方是桩**：它证明「应用把工具清单发给模型、把工具结果作为 `role: "tool"` 回喂、把最终答复渲染出来」，
   不证明某家真厂商对 `tools` 的处理。真厂商的一次真工具调用不在本读数内。
2. **当时只跑了两条工具路径**：`write` 成功、`read` 失败。`shell` / `search` / `edit` 已于同日补上真窗口读数
   （见 `docs/evidence/2026-12-08-builtin-tool-set.md`，同一支 spec 扩到六回合；顺带修掉 `list` 永远报 0 字节）；
   `verify` / `undo` / `repo_map` 仍只有单测。
3. **失败行没有「失败」字样**：本档落笔时这一行的标签是提供方名（`purebio`），副标题是工具名（`read`），
   状态只由图标表达；不展开就分不出成功与失败（展开后的 Output 里才有那句原因）。
   **该缺口已于同日收口**：行右侧新增 `失败 / Failed` 徽标，真窗口读数与复跑命令见
   `docs/evidence/2026-12-08-tool-failure-badge.md`。
4. **不是「断网机器全新安装」那一段**：W1 的波次验收要的是「断网 → 全新安装 → 读 CSV → 写脚本 → 出图」；
   本单元只补「工具回合」这一格。
5. **Windows 读数（后补）**：`c37595e06` 的 P0 车道已跑过——`build / Build windows-x64`
  （job `147372845447`）日志逐字 `electron P0 reading: passed`，汇总 `139 passed (53.8m)`、`retry #` 计数 0，
  本 spec 在 `[11/156]` 位跑完（10:18:59Z→10:19:25Z，约 25 s）。macOS 那半仍是本机读数。

## 五 复跑命令

```bash
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=list
```
