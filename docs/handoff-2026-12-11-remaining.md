# 交接：两件未落地的（2026-12-11 夜）

本轮把 P2 化学工具链闭环（真窗口 `C6H6 78.114`）、台账 N35、P3 四框架对照表都推完了。剩下两件我查过底数、
**没有开始改代码**，把位置和判据写清，下一次照着做即可，不要重新找。

## 1. 工具维度的记账（原以为的"化学调用计入用量页"）

**查清的事实**（不是猜）：

- `src/main/storage/usage.ts`（392 行）里 **没有任何 per-tool / per-server 字段**；
- 3.2.0 的"Usage 记名"记的是"这次请求由哪个框架、哪个模型发出"（`attribution`），**不是"调了哪个工具"**；
- 因此"化学调用出现在用量页"= **新功能**：需要一张工具维度的账。

**前置已就位**（本轮落的，有断言钉住）：

- `purescience-chemistry` / `purescience_chemistry` 两种拼写都解析到同一身份
  （`src/main/agent-framework/app-mcp-names.ts` 的 `appMcpServerAliases` + `resolveCanonicalMcpToolIdentity`）；
- `app-mcp-names.test.ts` 加了 chemistry 的旧拼写断言；
- 权限目录（`src/main/permission-grants/identity-catalog.ts`，闭的 66 条 v1 清单）**刻意不收** chemistry，
  与 figure/reviewer 同列在 `APP_OWNED_MCP_SERVER_NAMES_NOT_IN_CATALOG`，并用断言把"排除"钉住。

**要做的事（按顺序）**：

1. 定 schema：一条工具调用记录的最小字段（`sessionId` / `turnId` / `messageId` / `serverCanonical` /
   `tool` / `ok` / `durationMs` / `at`）。去重口径写死：同一 `messageId` + 同一 `tool` + 同一 `at` 只记一次。
2. 落盘：跟现有 turn 记录同一张库（`src/main/storage`），迁移走仓库既有迁移机制。
3. 写入点：`src/main/acp/permission-context.ts:328/634/698/1328` 已经有 `resolveCanonicalMcpToolIdentity`
   的调用——工具调用在那一层已经归一到 `server/tool`，把结果喂给账本，不要另起一套解析。
4. 读 + UI：设置页 `TokenUsagePanelContainer` 旁边加"工具调用"分组（按 `serverCanonical` 聚合）。
5. 判据：一条会红的断言 —— 真窗口里调一次 `chem_descriptors` 后，该分组出现 `purescience_chemistry` 且计数 +1。

## 2. 从工作区回收的产物在界面上看不出来（`kind:'workspace-adopted'`）

**查清的事实**：

- 写入侧有 `kind`：`src/shared/artifacts.ts:91`（`WritePendingArtifactFileRequest`）、
  `src/main/artifacts/provenance-repository.ts:180`、`src/main/artifacts/publication-types.ts:15`；
- 回收来源在 `src/main/acp/workspace-adoption.ts:57`（`kind: 'workspace-adopted'`）；
- **读侧没有**：渲染进程拿到的 `ArtifactFile`（`src/shared/artifacts.ts:2`）没有 `kind` 字段，
  于是"工具写的"和"运行结束后从工作区回收的"在界面上长得一样。

**本轮进展（2026-12-12 凌晨）：数据层已通，UI 未通。**

已改：
- `src/shared/artifacts.ts` 的 `ArtifactFile` 增加 `kind?: 'plan' | 'workspace-adopted'`；
- `src/main/artifacts/storage-access.ts` 的 `createArtifactFile` 不再丢掉 `metadata.kind`（这是"读侧没有"的根因）；
- `src/main/artifacts/compatibility-owner.ts` 新增 `readArtifactKind(filePath)`（sidecar 是唯一存 kind 的地方）；
  `src/main/artifacts/repository.ts` 转发；
- `src/main/artifacts/provenance-repository.ts` 的 `toArtifactVersionFile` 在列出版本时读 sidecar 带回 kind。
- 断言（真红过才有意义）：`repository.test.ts` 里 `persists workspace-adopted provenance…` 现在同时断言
  `writePendingFile` 返回的 `ArtifactFile.kind === 'workspace-adopted'`，以及**普通写入的 `kind` 必须是
  `undefined`**（防"所有文件都挂标"）。`vitest run src/main/artifacts/repository.test.ts` → 52 passed。

**2026-12-12 第二轮：索引列与界面标记都已落地。**

- `ArtifactVersion.writeKind` / `ManagedFile.writeKind` 两列（`prisma/schema.prisma`），DDL 守卫写在
  **建表之后**——第一版写早了，守卫在表还不存在时跳过，之后指纹前进就再也不会补，真机测试立刻报
  `The column main.ArtifactVersion.writeKind does not exist`；
- 写入：`provenance-repository` 两处 create（plan → `'plan'`；pending 晋级 → `pendingFile.writeKind`）；
- 同步：`mutation-projection` / `mutation-owner` 把 `version.writeKind` 带进 `IndexedFileInput` 与
  `ManagedFile` 行，并进入投影 key（否则同样的行不会触发刷新）；
- 读：`toProjectFileItem` 只认两个合法值，其余丢弃、为空时不写键；
- 界面：`ProjectFilesView` 的列表行与卡片各一枚标记（`data-testid="project-file-adopted-tag"`），
  `title` 说明"不是通过产物工具写入"；9 种语言各加 `files.workspaceAdoptedTag` / `…Hint`。

**已验证**：`src/main/project-files/write-kind-projection.test.ts` 4 条（adopted / plan / 普通写入无键 /
未知值丢弃）；`prisma-client.test.ts` 24 passed（含 legacy 升级与状态约束重建）；受影响面
`projects + project-files + artifacts + workspace + i18n` → **230 files / 2509 tests passed**；tsc node/web 0 错。

**仍缺一格（明写）**：标记本身没有 render 测试。`FileTile` / `FileListRow` 是组件内部实现，现有 render
测试的行数据由 session store 的 fixture 拼出来、不带 writeKind；要补就得让那套 fixture 能注入 writeKind，
或者起真窗口拿一张截图。数据层与投影层都有断言，**唯独"像素上真的出现了那枚标记"没有读数**。

**原先的计划（已不再需要）**：文件浏览列表（`ProjectFilesView`）的行数据是 `ProjectFileItem`，来自
`ManagedFile` 数据库行（`src/main/project-files/query-support.ts:480 toProjectFileItem`），不是 `ArtifactFile`
——它没有 kind 这一列。已按下面第 1 条做完。当时的分析留档：
1. 给 managed-file 索引加 `kind` 列（迁移 + 写入点 + 查询），一次到位；
2. 在 `toProjectFileItem` 里按行读 sidecar（该函数现在是同步的，改成 async 会波及调用点）。
我倾向前者：一次迁移比每行一次文件 IO 干净。
UI 落点（拿到数据之后）：`src/renderer/src/pages/workspace/ProjectFilesView.tsx:748` 附近的行渲染加一枚标记，
并补一条**反向**render 测试（普通文件不出现标记）。

## 3. 顺便记下的口径

- 台账 `N35` 现在是 ⚠️ 部分，原因两格：无界面开关、HTTP 只有 parity 级证据。这两格不补，别把 N35 改成 ✅。
- P3 对照表 4 处 ⚠️（Claude Code 无凭据、Hermes 无非交互入口、OpenCode 插件 API、`serve` 并发/细粒度权限），
  要补读数或明确不做，不要用"差不多"填。
