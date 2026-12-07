# 草稿引文核验 —— `{{cite:键}}` 在应用里的第一个消费者

P18 交付的四份中文临床文档骨架把「这里要挂一条文献」写成 `{{cite:键}}` 占位。骨架、离线校验脚本、
技能注册守卫都在（`dce48aa43`），但**应用里没有任何东西读这个记号**：键指向的文献库条目在不在、
键是不是还停在作者写的话题标签（例如 `背景-综述`）上，读者都无从得知——成稿照样「看起来完整」。
本单元补的就是这个消费者，也是 issue #51 验收里「带引文占位**与核验入口**」那一半。

## 一 交付

| 路径 | 作用 |
| --- | --- |
| `src/renderer/src/lib/draft-citations.ts` | 纯函数：`scanDraftCitations`（按行解析占位、按键归并、坏占位单列）/ `judgeDraftCitations`（按 `citationKey` 精确对照文献库，分出 linked / unlinked） |
| `…/previews/renderers/DraftCitationCheck.tsx` | markdown 预览顶部的条：先报「N 处占位 · M 个键」，**按一下**才读文献库并给出逐键状态与条目标题 |
| `…/previews/renderers/MarkdownPreview.tsx` | 把条挂进真正的 markdown 预览（内容来自 `usePreviewFileContent`，项目来自 `item.projectId`） |
| `src/renderer/src/i18n/*.ts`（9 语） | 12 个新键，zh ≠ en |
| `e2e/fixtures/fake-opencode.mjs` | 新夹具：一份带 3 处占位 / 2 个键的中文草稿（`clinical-draft.md`） |
| `e2e/certification/draft-citation-check.spec.ts` | 真窗口读数（见 §三） |

**不新增 IPC 通道**：读文献库用的是既有 `references.list(projectId)`，因此没有契约计数涟漪。

## 二 本机读数

### 解析与判定（单测，`src/renderer/src/lib/draft-citations.test.ts`）

- 三处占位、两个键（其中一个出现两次）⇒ `occurrences=3`、键按首次出现排序、行号 `[2,5]`；
- `{{cite: }}` 与 `{{cite:a b}}` ⇒ **不算引文**，以 `reason: 'empty-key'` 逐条留在 `malformed` 里；
- 判定：`Zhang2024`→linked（带 id/title/year/venue），`背景-综述`→unlinked（`reference` 为 `undefined`）；
- 大小写敏感自证：`zhang2024` 不会被算成 `Zhang2024` 的记录。

### 组件（jsdom，`DraftCitationCheck.render.test.tsx`）

| 断言 | 读数 |
| --- | --- |
| 无占位的文档 | 整条不渲染 |
| 打开时 | **`list` 一次都没被调用**；摘要 `3 citation placeholders · 2 keys` |
| 按下核验 | 调 `references.list('project-1')`；摘要变 `1 linked · 1 not linked`；两行 `data-linked=true/false`；linked 行打印 `A trial of something · 2024 · Lancet` |
| 文献库读失败 | 显示 `The library could not be read: database is locked`，**不**显示「0 条未挂接」 |
| 不在项目里 | 核验键禁用并给出原因 |
| 坏占位 | 摘要 `0 citation placeholders · 0 keys`，明细按行具名 `Malformed placeholder on line 2` |

### 门禁

| 项 | 读数 |
| --- | --- |
| 两个新用例文件 | 2 files / **11 passed** |
| `i18n` + `previews` + `lib` 三目录 | 82 files / **885 passed**（含 `translation-quality`） |
| typecheck web / node | **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| eslint | 0 error（prettier warning 已 `--fix`） |

## 三 真机读数

`e2e/certification/draft-citation-check.spec.ts`（真窗口、真 artifact 写盘、真 `references.list`；
本机 `1 passed (8.5s)`）：

```
[draft-citations] strip: {
  "before":"3 citation placeholders · 2 keys",
  "after":"1 linked · 1 not linked",
  "rows":[
    {"linked":"true","text":"Chen2024\nLinked\nA trial of something · 2024 · Lancet\n2×"},
    {"linked":"false","text":"背景-综述\nNot linked\n1×"}
  ]
}
✓ 1 passed (8.5s)
```

这条链路上每一步都是应用自己的：草稿由 fixture 经 **artifact MCP 通道**写入（与 notebook 产出同一条路），
文献记录经 **`references.add`** 建立（与文献库对话框同一条通道），核验读的是 **`references.list`**。
键 `Chen2024` 由应用自己的 FirstAuthorYear 规则生成，spec 先断言这条规则成立再继续——规则变了会按名失败，
不会悄悄变成「唯一一个键就是未挂接」的空读数。

同一次跑先断言了草稿正文里的 `{{cite:背景-综述}}` 原样在屏（预览真的是 markdown 正文，不是替身）。

## 四 边界

1. **只读**：核验不改草稿、不改文献库；把某个键「挂接」成某条记录需要改文档，不在本单元。
2. **键的语义**：`citationKey` 精确匹配（区分大小写）。骨架里的 `背景-综述` 这类话题标签按设计就是
   unlinked——它提醒作者「这里还是标签，不是条目」，不是缺陷。
3. **只覆盖 markdown 预览**；`.txt` 草稿不出现该条（当前临床文档骨架都是 `.md`）。
4. 摘要里的 `N keys` 与 `N linked/unlinked` 是不同量：前者是去重后的键数，后者是核验后的分类数。
