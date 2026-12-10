# N22 / P13b 复核（2026-12-09）—— 台账里三条「仍缺」有两条已过期

台账 N22 的 gap 原文（本轮之前）：

> 图像已能生成并落工件版本（同名再生成即新版本），回退已支持二进制（图像按字节还原）；仍缺：
> **界面没有图像生成入口**、**预览面板不渲染图像版本（两版并排对比只能在文件层面）**、回退单次上限 8 MB，
> 且没有向真实图像服务发过请求（本机 provider 不提供 images 端点）

本轮逐条复核，其中两条与代码现状不符——不是「基本满足」，是**已经做到、台账没跟上**。

## 一、生成：真窗口今天又跑了一次

```
npx playwright test e2e/certification/builtin-agent-image-generation.spec.ts    → 1 passed (1.7m)
[p13b] /images/generations calls=2 first={"prompt":"Draw a clean bar chart of the two groups.","n":1,"response_format":"b64_json"}
```

这条 spec 的构造（不是本轮写的，本轮只是复跑并确认它测的是真链路）：假 provider 同时答
`POST /chat/completions`（脚本化模型：先调 `generate_image`，拿到工具结果后再作答）与
`POST /images/generations`（回一张 1×1 PNG 并记录 prompt）。**两轮同一文件名** ⇒ 第二张是 v1 的 v2。
断言里包含：请求里 `tools` 真的有 `generate_image`（≥4 次带工具请求）、两次厂商调用 prompt 相同、
两轮最终文本都出现在正文。

所以「生成侧无路可达」这句话对内置运行时已经过期：模型能自己调，产物落成工件版本。

## 二、「预览面板不渲染图像版本」—— 已过期

`src/renderer/src/pages/workspace/artifact-preview.tsx:370` 起就是图像分支：

```tsx
if (format === 'image') {
  return <ManagedImageThumbnail artifact={artifact} name={artifactName} source={source} … />
}
```

`format` 由 `isImageArtifact(artifact)` 判定（同文件 :60）。图像字节经短命 managed URL 流进渲染层
（同文件 :278 的注释），不是把 base64 塞进 state。

对比两版也不是「只能在文件层面」：`ArtifactCompareDialog.tsx:64` 的 `isImageVersion` 与 :137 的分支，
在两版都是 `image/*` 时左右并排渲染，用 checksum 给结论（`Identical bytes` / `Different bytes`）。

今天的读数：

```
npx vitest run ArtifactCompareDialog.test.tsx artifact-preview
→ Test Files 3 passed   Tests 17 passed
```

## 三、「界面没有图像生成入口」—— 这条要分两半看

- **没有专门的「生成图像」按钮/菜单项**：属实。`grep` 渲染层没有这类入口。
- **但没有它，用户也到得了**：内置 agent 拿着 `generate_image` 工具，用户在对话里说「画一张…」就能出图
  ——这就是入口。上面那条真窗口 spec 走的就是这条路径。

所以这不是缺陷，是**产品口径**问题：要不要一个显式的出图入口（表单里填 prompt/size/文件名）？
按「不造空壳 UI」的规矩，这一格我留给产品决定，不自行加一个按钮。

## 四、仍然真的缺的

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 向**真实**图像服务发过一次请求 | ⛔ | 本机 provider 不提供 images 端点；需要你把一个带 images 端点的 provider（base URL + key）配进来，我才能落这条读数。假服务器读数不能冒充它 |
| 回退单次上限 8 MB | ⚠️ 已知限制 | 大图回退会拒；属实现上限，不是缺陷，但要在对外文档里保持可见 |

## 五、台账修正（本轮已落）

N22 的 gap 改为：

> 图像生成已通（内置 agent 真窗口：两轮同文件名 ⇒ v1/v2，厂商端点被真打 2 次）；图像版本预览与
> 双版对比均已支持（`artifact-preview.tsx` 图像分支、`ArtifactCompareDialog` 图像并排 + checksum 结论）。
> 仍缺：**未向真实图像服务发过请求**（需要带 images 端点的 provider）、回退单次上限 8 MB、无显式出图入口
> （现存路径是对话驱动，是否加按钮属产品口径）。

这条复核**不**声称：真厂商可用、大图可回退、或「有入口就不需要按钮」——后者是产品判断，不是本记录能下的。
