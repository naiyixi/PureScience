# 失败的工具行自带「失败」字样：真窗口读出 `purebio · read Failed`，成功行不带（2026-12-08）

接 §三百九十五 的具名缺口：那一轮真窗口里量到失败的工具活动行只有图标表达状态，
标签是提供方名（`purebio`）、副标题是工具名（`read`），不展开分不出成败。
本单元把这件事补掉，并给出改前/改后的真窗口读数。

## 一 缺口先复现（改前，真窗口）

`e2e/certification/builtin-agent-tool-turn.spec.ts` 第 2 回合（`read missing-note.csv`）改前读数：

```
[builtin-tool] failed row: purebio · read
[builtin-tool] failed row detail: Input{ "path": "missing-note.csv" }Output[tool] tool "read" failed: …
```

同一行的 data 里 `status` 已经是 `'failed'`（图标是 `CircleAlert`），缺的只是**文字**。

## 二 改动（一个渲染壳，一条既有词条）

| 文件 | 内容 |
| --- | --- |
| `src/renderer/src/pages/workspace/WorkspaceToolActivityRowButton.tsx` | `activity.status === 'failed'` 时，在行右侧（`metaLabel` 之前）渲染一枚徽标：`data-testid="tool-failure-badge"`，文案取 `t('ws.messageFailed')`。徽标在按钮内 ⇒ 进入按钮的可访问名，读屏不展开也能听到 |
| 同上，样式 | `bg-danger-000/10 text-danger-000`、`text-[10px] font-semibold`、`whitespace-nowrap`，与库内既有危险态胶囊同形（`ReferencesLibraryDialog` / `NetworkStatusIndicator`） |
| `WorkspaceToolDetailsRow.render.test.tsx` | 新增 1 例：失败活动出现徽标且按钮文本含 `Failed`；**同一条用例**再渲染一个 completed 活动，断言徽标不存在 |
| `e2e/certification/builtin-agent-tool-turn.spec.ts` | 成功行断言 `not.toContain('Failed')`；失败行断言 `toContain('Failed')` |

**词条不新增**：`ws.messageFailed` 在 `en`/`zh`/`de`/`es`/`fr`/`ja`/`ko`/`ru`/`zh-Hant` 九份里都已存在
（`en: 'Failed'`、`zh: '失败'`，zh ≠ en），所以这次不碰 i18n 文件、也不需要重跑翻译流程。
**紧凑行不用改**：`WorkspaceToolActivityRow` 走 `formatActivityTitle()`，失败时本来就渲染 `Tool failed: <tool>`。

## 三 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| 该渲染用例 | `WorkspaceToolDetailsRow.render.test.tsx` **4 passed** |
| 变异 | 把徽标条件改成 `false &&` ⇒ 恰好那 1 例红（`expected null to be 'Failed'`），还原后 4 passed |
| 工作区渲染目录 | `src/renderer/src/pages/workspace` **182 files / 1949 passed**（172.1 s） |
| 双 typecheck | `typecheck:web` **0**、`typecheck:node` **0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| lint | 三个改动文件 `eslint --no-cache` **0** |
| `build:e2e` | ✓ built in 1m 35s |
| **真窗口（macOS）** | 成功行 `purebio · write`（不带徽标）；失败行 **`purebio · read Failed`**；`1 passed (2.1m)` |
| 真窗口输出的原因（同一条） | `[tool] tool "read" failed: Error — ENOENT: no such file or directory, stat '…/workspaces/<id>/missing-note.csv'` |

## 四 边界（具名）

1. **只覆盖「带详情面板」的那条行**（`WorkspaceToolDetailsRow`，built-in / MCP / Bash 走这条）；
   网页搜索行与紧凑行各自的失败表达不同，本单元没有逐条量（紧凑行已有 `Tool failed: …` 文案）。
2. **徽标的对比度没有量**：`danger-000` 在浅/深两档 token 下的 AA 读数不在本单元内（要位图像素或捕获侧样式，
   与 #79/#80 同一条口径）。本轮只证明「文字存在且随状态出现」。
3. **没有在其它语言下取窗口读数**：词条是既有的，取值来源是词典；本机窗口语言是 English。
4. 失败状态的来源是事件里的 `status: 'failed'`（`workspace-events.ts`）；本单元不改变任何状态判定。

## 五 复跑命令

```bash
npx vitest run src/renderer/src/pages/workspace/WorkspaceToolDetailsRow.render.test.tsx
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=list
```

## 六 Windows P0 读数（后补）

`3274b940a` 的 `Nightly`（run `48056708305`）`build / Build windows-x64`（job `147457725052`）`completed / success`，
日志逐字：

```
2026-12-08T12:47:23.4194385Z [builtin-tool] first row: purebio · write
2026-12-08T12:47:25.2245435Z [builtin-tool] failed row: purebio · read Failed
2026-12-08T13:42:28.9764908Z   139 passed (1.0h)
2026-12-08T13:43:07.8431509Z electron P0 reading: passed
```

即徽标在 Windows 上也渲染成 `Failed`（同一支 spec 在该车道的第二次读数；第一次是 `c37595e06`，当时还没有徽标）。
