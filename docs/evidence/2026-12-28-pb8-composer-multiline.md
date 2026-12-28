# PB-8：修复「多行粘贴只发第一行」（2026-12-28）

起点：`de8d8b93d`（PB-7 已推），分支 `main`，工作目录 `/Users/totota/ps-p13`。

## 根因

输入框是 contenteditable，编辑器模型靠 `domToDoc(root)` 从 DOM 读回来。旧实现只遍历 `root` 的**直接子节点**：文本节点照读，元素节点只认带 `data-mention-type` 的 chip。浏览器自己管理的换行——Playwright `fill` / 浏览器多行插入（首行是文本节点，后续行包在 `<div>`/`<p>` 里）、Shift+Enter 产生的 `<br>`——这些元素没有 mention 属性，被直接跳过或丢失换行。

实测（PB-7 的 T6 真窗口，2026-12-28）：三行提示词（`fill` 写入）到达模型时只剩第一行 `不要调用任何工具…（PMID、路径、数字都不要改）：`，模型回复「none were included in the message; there is no PMID」。模型因此无法看到第 2、3 行。

## 修复

`src/renderer/src/pages/workspace/composer/composer-doc.ts` 的 `domToDoc` 改为递归读取：

- 文本节点照旧合并；
- `data-mention-type` 的 chip（skill / artifact / session）保持原语义（含 `continue`，不再落入递归）；
- `<br>` → 追加 `\n`；
- 块级元素 `DIV`/`P`/`LI`/`BLOCKQUOTE`/`PRE`：若已有输出则先补一个 `\n` 作为行分隔；空行块（Chrome 的 `<div><br></div>`）只贡献分隔换行、不再递归（避免多出一个 `\n`）；非空块递归读取内容；
- 其它内联包装元素（如 `<span>`）递归读取其文本，不打断行。

`applyDocToDom` 仍把 `\n` 写在单个文本节点里（CSS `whitespace-pre-wrap` 渲染换行），与修复后 `domToDoc` 往返一致。`insertPlainTextAtCaret`（真实粘贴路径）本来就是单个文本节点含 `\n`，不受影响；修复覆盖的是浏览器块/换行形态（fill、Shift+Enter、后续手工编辑后的 DOM 规范化）。

## 断言（撤掉修复会失败）

`src/renderer/src/pages/workspace/composer/composer-doc.test.ts` 新增 `describe('domToDoc multiline blocks (PB-8, measured 2026-12-28)')` 6 条：

1. `line1<div>line2</div><div>line3</div>` → `docToText` = `line1\nline2\nline3`（旧实现只会得到 `line1`，必红）；
2. `<div>line1</div><div>line2</div>` → `line1\nline2`；
3. `a<br>b` → `a\nb`；
4. `<div>l1</div><div><br></div><div>l3</div>` → `l1\n\nl3`；`a<div><br></div>` → `a\n`；
5. 块内/内联包装里的 chip 顺序不变（`first\nrun ` + skill chip + ` now`）；
6. 空根 / 单个 `<div><br></div>` → `emptyDoc`。

## 真窗口读数

新增 `e2e/certification/composer-multiline-prompt.spec.ts`（真 Electron 窗口 + 本机 stub provider 读请求体，不需要供应商 key）：

- turn 1：`page.fill` 三行 `line-1 第一行\nline-2 第二行\nline-3 第三行` → 请求体里 user 消息为 `"line-1 第一行\nline-2 第二行\nline-3 第三行"`（三行齐全、顺序正确），界面 log 区域也显示 `line-3 第三行`；
- turn 2：手输 `typed-1` + `Shift+Enter` + `typed-2` → 请求体 user 消息 `"typed-1\ntyped-2"`。

`npx playwright test e2e/certification/composer-multiline-prompt.spec.ts --workers=1` → **1 passed (18.1s)**；原始日志 `docs/evidence/bench-logs/pb8-composer-multiline-window.txt`。

## 门禁读数（本机实测）

- `npx vitest run src/renderer/src/pages/workspace/composer src/renderer/src/pages/workspace/WorkspacePage.send-gate.test.tsx src/renderer/src/pages/workspace/ConversationPanel.transcript-render.test.tsx src/renderer/src/i18n/translation-quality.test.ts` → **16 files / 248 passed**（composer-doc.test.ts 32→38 条）
- `typecheck:node` / `typecheck:web`（`NODE_OPTIONS=--max-old-space-size=8192`）→ `error TS` 0 条
- `npx eslint` 改动文件 + 两个 e2e 规格 → 0
- `npm run build:e2e` → 成功
- 旧 e2e `builtin-agent-autoreview-t6.spec.ts` 注释同步更新（不再写「多行只发第一行」的现状）

## 诚实边界

- 本轮没有重跑 T6 真模型 autoReview 规格（3.3 分钟）；新规格用 stub provider 测同一机制（DOM→doc→发送文本），T6 规格的单行提示保持不变。
- 文本节点中连续的 `\n\n` 等空白原样保留（`whitespace-pre-wrap` 渲染），未做额外规范化。
