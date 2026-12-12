# N22 收口：图像版本在预览面板里能并排比对了 —— 挡住入口的不是能力，是那道文本门

日期：2026-12-13（执行器轮次，隔离树 `/tmp/ps-exec-1212`）
基线：`origin/main` = `27ce0df22`

## 一 缺口（账实不符的那一处）

`docs/known-limitations.md` 对 N22 写的是「预览面板不渲染图像版本、图像版本不能并排对比」。
复核后实际形状是**能力都在、入口被挡**：

| 层 | 现状（改前） |
| --- | --- |
| 预览渲染 | `previews/renderers/ImagePreview.tsx` 已按工件版本 locator 取资源并 `<img>` 渲染，版本切换也有用例 |
| 对比对话框 | `ArtifactCompareDialog.tsx` 图像分支完整：两侧读 base64、`compare-image-pair` 并排、`Identical/Different bytes` 按 checksum 判、超 12 MB 报 `tooLarge` |
| **入口** | `PreviewFileSurface.tsx` 的版本条把整组动作包在 `{editableText ? … : null}` 里（改前 485 行），而 `canCompare = editableText && …`（改前 692 行）。图像不是「可编辑文本」⇒ 对比按钮**从不渲染**，对话框的图像分支在产品里没有可达入口 |

即：对话框能比，面板不给按。台账里「双版对比均已支持（3 files / 17 tests passed）」量的是组件层，不是可达性。

## 二 修法

`src/renderer/src/pages/workspace/PreviewFileSurface.tsx`

1. 新增 `IMAGE_COMPARE_FORMATS = new Set(['image'])`，并写清为什么 **TIFF 不在内**：对比对话框用
   `<img src="data:image/tiff;…">` 渲染，Chromium 不解码 TIFF；把 TIFF 放进来等于给一个点了只出两张
   破图的按钮。TIFF 自己的预览走 `tiff-preview-worker`，与对比对话框的 `<img>` 不是一条路。
2. gate 拆成两层：`comparable = editableText || comparableImage` 决定**动作组是否渲染**；
   `editableText` 仍单独决定 Edit / Restore 两颗按钮（图像没有文本可编辑、也没有东西可重新发布）。
   对比按钮本身仍由 `canCompare`（≥2 个 finalized 版本且当前版本有前驱）控制启用。
3. 注释写明这条边界，避免下一次又用「可编辑」当「可对比」的同义词。

## 三 读数（本机现取）

### 单测

| 环 | 读数 |
| --- | --- |
| `vitest run src/renderer/src/pages/workspace/PreviewFileSurface.test.tsx` | **22 passed**（新增 2：图像 v2 开对比、TIFF 无对比按钮） |
| `vitest run src/renderer/src/pages/workspace`（整目录） | **182 files / 1956 passed** |
| 契约 pin：`renderer-contract-catalog` + `application-command-composition` + `ArtifactCompareDialog` | **3 files / 20 passed** |
| 变异（`comparable = editableText`，即退回改前） | **1 failed**（`opens the side-by-side image compare from the version bar on v2`）；恢复后 22 passed |

### 真窗口（`e2e/certification/builtin-agent-image-generation.spec.ts`，扩写）

桩服务第二轮改成返回**另一张 4×4 PNG**（首轮仍是 1×1），于是「不同字节」是内容不同、不是同一份字节被读两次。
界面侧新增：点第二张生成卡 → `preview-card` 可见 → 面板内 `<img>` 的 `naturalWidth > 0`（真的解码了，不是 fallback 卡）
→ 版本条读 `v2` → 点 `artifact-version-compare` → `compare-image-pair` 可见、两侧 `src` 分别是两张图的 data URL、
`compare-image-verdict` 为 `Different bytes`、`compare-diff` 计数 0（图片没走行 diff）。

| 跑法 | 读数 |
| --- | --- |
| 修后（`npm run build:e2e` + `playwright test … --workers=1`） | **1 passed (15.9s)**；日志 `[p13b] /images/generations calls=2 …`、`[n22] preview on v2 -> compare: two images side by side, verdict=different bytes` |
| 同一棵树把 gate 退回 `comparable = editableText` 并重建 | **1 failed**：`TimeoutError: locator.click` 在 `artifact-version-compare`（30 s 等不到按钮）；同一趟里 `v2` 断言已过 ⇒ 失败点精确落在入口，不是版本选择或渲染 |
| 恢复源码重建再跑 | **1 passed (15.4s)**；重建产物哈希与修后那趟逐字相同（`WorkspacePage-C7a0B7hQ.js`、`index-C9IJMqIN.js`），两趟是同一棵树 |
| 收口复跑（2026-12-13 04:5x，源码一字节未改，直接用 02:31 的 `out/`） | **1 passed (17.3s)**；`[n22] preview on v2 -> compare: two images side by side, verdict=different bytes` 与上表逐字一致，另 `[p13b] /images/generations calls=2` |

### 门禁

`typecheck:node` 0（需 `NODE_OPTIONS=--max-old-space-size=8192`，否则 tsc 自己 134）/ `typecheck:web` 0 /
`eslint --no-cache` 三文件 0 problem / `build:e2e` exit 0 / `scripts/pre-push-checks.sh` **EXIT=0**（八段全过：
品牌扫描零命中、README 双语锚点一致、模型清单校验 OK、96 个 launcher 可解析）。
收口复跑：`PreviewFileSurface.test.tsx` + `ArtifactCompareDialog.test.tsx` + 契约 pin 两份 = **4 files / 42 passed**；
`translation-quality` **42 passed**（本单元没有新增文案，跑它是为了证「没有把键写坏」）。

## 四 边界（具名）

1. **TIFF 仍不可比**（Chromium 不解码），PDF / notebook / Office 仍只有版本导航 —— 它们没有像素对像素的语义。
2. 图像对比上限 12 MB（对话框既有门槛），超过是具名 `tooLarge` 错误，不是空窗口。
3. **仍未向真实图像厂商发过请求**：读数用的是 OpenAI 形状的桩服务。这一条不因本单元改变。
4. 「出图入口」仍只有对话驱动（`generate_image` 由模型调用）；要不要加显式按钮是产品口径，本单元不动。
5. 真窗口只覆盖 PNG；JPEG / WebP / GIF 走同一 `ImagePreview` + 同一对话框分支，但没有单独的真窗口读数。
