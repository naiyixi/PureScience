# P13 工件版本：对比与回退（真机读数）

日期：2026-12-05
窗口：`/tmp/pd18`，`npm run build`（`✓ built in 21.05s`）后由 Playwright fixture 起真 Electron
用例：`e2e/certification/artifact-version-restore.spec.ts`
命令：`npx playwright test e2e/certification/artifact-version-restore.spec.ts --workers=1 --reporter=line`

## 真机读数

```
[p13] versions=1,2,3 restored=b3faa252-da2d-42a1-8668-5ba1e07d1063 checksum=83b8477ef6b1
1 passed (13.3s)
```

`checksum=83b8477e…` 就是 v1 的校验和（v2 是 `260e8c38…`）。也就是说：**回退发布的是 v1 的字节，成为 v3；v1、v2 一条都没删。**

## 这一屏上验到了什么

| 读到的 | 怎么读到的 |
|---|---|
| 版本栏出现「以这一版为准」按钮 | `[data-testid="artifact-version-restore"]`，真实窗口里的真实按钮 |
| 点下去真的发布了新版本 | 版本数 2 → 3，`versionNumber` = 3 |
| 新版本是**被指名那一版**的字节 | v3 的 checksum == v1 的 checksum，且 != v2 |
| 历史没被改写 | v1、v2 仍在 lineage 里，`state` 都是 finalized |
| 界面跟着走了 | 下拉显示 `v3`，预览正文回到 v1 的文本 |
| 两版能对比 | 打开对比弹窗：`1 lines added` / `1 lines removed`，被替换掉的那行 `edited in the window` 就写在那里 |
| 拒绝有话可说 | 拒绝时不换版本、不消失，理由停在版本栏下方（`artifact-restore-note`） |

## 真机撞出来的缺陷（单测看不见的那种）

**`createPreviewFileItemFromArtifact` 从来没有设置 `source`。**

版本栏的「编辑 / 对比 / 以这一版为准」三个按钮都门控在 `previewItem.source === 'artifact'` 上，而这个字段对从消息卡片打开的工件一直是 `undefined`（代码注释说"artifacts 是历史默认值"，判定却写成严格相等）。后果是所有从消息卡片打开的工件**三个按钮全部不渲染，不报错**——`ArtifactCompareDialog` 之前只有 jsdom 用例、没有真机读数，正是因为真机根本点不到。

修法：让 `createPreviewFileItemFromArtifact` 显式写 `source: 'artifact'`。这会连带改掉三条把"没有 source"当成正确行为的旧断言（`preview-file-item.test.ts`、`WorkspaceMessageScroller.interaction.test.tsx` ×2），已一并改掉。

另外补了三个 `data-testid`（`artifact-version-previous` / `-next` / `-select` / `-compare`）：版本栏原来只有翻译后的 `aria-label`，语言一变选择器就失效，而窗口语言是读者自己的。

## 边界（没做到的，照样写清楚）

1. **图像生成没有做**——N22 的标题里那一半仍然是空的；`image-generation` 至今只出现在 `src/shared/provider-registry.ts` 的能力表里。这条按"部分"登记，不按"已验收"。
2. **回退只支持文本版本**：`readVersionContent` 对图片/二进制返回 `not-text`，界面照实说「这一版不是文本」。图像版本的"以这一版为准"要等图像的字节复制路径，不在本版。
3. **单次回退上限 8 MB**（`RESTORE_MAX_BYTES`），超过给 `too-large`，不做半截恢复。
4. **回退不写"恢复自 vN"的注记**：新版本的 `sourceVersionId` 指向被恢复的那一版，但没有在界面上单独渲染这条链；要读它只能看 provenance。下一版若要做，得先决定这条链显示在哪一行。
5. **e2e 的第二个版本是桥接写的**（`writeUserEditedVersion`），不是点编辑弹窗写的——编辑弹窗有它自己的用例，这里只把它当作"有一个更早的版本可回退"的前置条件。回退本身走的全是界面。

## 复跑

```bash
npm run build
npx playwright test e2e/certification/artifact-version-restore.spec.ts --workers=1 --reporter=line
npx vitest run src/main/artifacts src/renderer/src/pages/workspace
```
