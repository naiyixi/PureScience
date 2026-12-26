# 对话界面剩余表面溢出巡检（第 2 轮）

日期：2026-12-27（CST）｜承接 `docs/evidence/2026-12-26-in-conversation-ui-audit.md`「还没覆盖的（下一轮）」
执行：真窗口 Playwright（临时 spec `e2e/zz-ui-survey-2.spec.ts`，跑完已删）｜应用：本机 `out/` 构建（含 `bb5f8b7c5`）

## 探测器（与上一轮同口径，两处修正）

对根节点内**叶子元素**逐个判定，四类：

- `clipped`：元素自身 `overflow` 为 hidden/clip 且 `scrollWidth/Height > clientWidth/Height + 1`，且没设 `text-overflow: ellipsis` / `-webkit-line-clamp`
- `ellipsis`：同上但设了省略号或行数截断（**有意截断，单独计数，不判缺陷**）
- `over-box`：文字 `Range` 矩形越出最近一个带边框或圆角的祖先盒子 1px 以上
- `beyond-viewport-x`：元素矩形越出视口水平范围
- `missing-root`：根节点没找到（探测失效，不是产品缺陷）

本轮两处修正：

1. **自己裁剪的元素不再测 `over-box`** —— 省略号/行数截断的元素按完整文本排版，`Range` 矩形必然比盒子宽，上一轮因此把同一条文字报成 `ellipsis` + `over-box` 两行（本轮 run2 里仍能看到这对重复行，run3 修正后消失）。
2. `beyond-viewport-x` 的 `detail` 附带元素 `outerHTML` 前 140 字符，便于定性。

## 读数

`/tmp/ps-gate/survey2-3.log`（最终轮，`2 passed (51.1s)`）：

| 表面 | 窗口 | 条数 | 内容 |
|---|---|---|---|
| 30 轮转录（工具组默认折叠） | 1280 | **0** | — |
| 30 轮转录（31 个工具组全展开 + diff 块展开） | 1280 | **0** | `diff block visible` |
| 对话区 `region[name=Conversation]` | 1024 | **0** | — |
| `main` 整窗（对话视图） | 1024 | 4 | 全 `ellipsis`：项目名下拉（client 57 / scroll 181）、`workspace-bookmarks-toggle`「Sessions and bookmarks」（121 / 160）、侧栏会话标题（89 / 324）、会话摘要 `line-clamp-2`（127x30 / 127x61） |
| `main` 整窗（Files 视图） | 1024 | 9 | 上面 4 条 + 会话标题栏 `conversation-title-button`（300 / 304）、3 个工具组标题「Fetched 2 pages, edited a file」（138 / 177）、输入框占位提示（370 / 465） |
| `main` 整窗（Files 视图） | 1100（应用自定最小宽） | 8 | 同 1024 的 Files 视图（侧栏变宽，数值略增），无新增类别 |

**最终轮 `clipped` / `over-box` / `beyond-viewport-x` 全为 0。**

`ellipsis` 各条都是界面有意的标题截断（项目名、会话标题/摘要、工具组标题、占位提示），与上一轮对侧栏 `line-clamp-2` 的判定一致，不记缺陷。

### 一次性读数（未复现，记录备查）

- run2（`survey2-2.log`，1024 Files 视图）：`beyond-viewport-x | span>[button] | "Artifacts" | left 987 right 1044 viewport 1024` —— 一个「Artifacts」按钮越出视口 20px。run3 在同一路径（1024 与 1100 各扫一次）未复现，`outerHTML` 在 run2 里未采集，元素身份未定。按「未复现」记录，不当缺陷。

### 1024 宽可达性

`src/main/windows.ts:142` `minWidth: 1100` —— 1024 是**读者够不到**的尺寸，只有显式 `setMainWindowSize({width:1024}, {belowMinimum:true})` 才能设到（本轮即如此，并同时补扫了 1100 的可达最小宽）。1100 与 1024 的读数类别相同，说明 1024 下额外出现的截断只是侧栏变窄的连续效应。

## 夹具新增能力（本轮唯一代码改动）

`e2e/fixtures/fake-opencode.mjs`：新增 `PURESCIENCE_E2E_DIFF_TOOL='1'` —— 在回复步骤末尾追加一次 `kind: 'edit'` 的工具调用，完成态 `tool_call_update` 携带
`content: [{ type: 'diff', path: 'notes.md', oldText, newText }]`。

原因：夹具原有的工具卡是 `fetch` 类（`Search repositories N`），不带 diff，`WorkspaceToolDiffBlock` / `LineDiffView` 这条「工具卡里的 diff 预览」在真窗口里没有任何入口可量。实测开启后 `[data-testid="tool-diff-block"]` 真出现（`[survey2] diff block visible`），随即被同一个扫描器量过：0 条。

## 没覆盖（下一轮）

- **笔记本预览面板**：试了两次（上传 `analysis.ipynb` 附件 → 发一轮 → Files → `Preview uploaded file analysis.ipynb`），两次都停在 `Thinking 0:24` 以上直到 3 分钟超时。应用日志（`test-results/app-process/002-zz-ui-survey-2-spec-ts-notebook-preview-holds-up.log:1059`）显示该回合的 agent 后端解析到**真** `/opt/homebrew/bin/opencode`（`executablePath: '/opt/homebrew/bin/opencode'`，而同 spec 的另两条用例走的是 `.../fake-agent-bin/opencode`），随后 `acp:send-prompt` 报 `Internal error: Cannot connect to API: Unable to connect`。原因未定位（怀疑 attach 路径触发了非夹具后端选择），表面仍未量。
- **审查卡展开态**：夹具自动审查必以「审查出错 · 没有结论」收尾（`Reviewer stopped without calling submit_findings`），本轮没点开量。
- **`SessionNotebookDialog`**（会话笔记本弹窗）未量。
