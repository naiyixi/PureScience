# N22 / P13 补齐：显式「生成图片」入口 + 真实图像服务读数（2026-12-16）

台账 N22 之前的两条「仍缺」：

> 未向**真实**图像服务发过请求（需带 images 端点的 provider）、无显式出图入口（现存路径是对话驱动，是否加按钮属产品口径）。

本轮两件都落地，并各自有真窗口读数。剩「回退单次上限 8 MB」一项（实现上限，非缺陷），N22 仍为 ⚠️ 部分。

## 一、显式出图入口

- composer「+」菜单新增 `menu-generate-image` → `GenerateImageDialog`（提示词 / 文件名 / 尺寸 / 模型，字段都有 `data-testid`）。
- 新通道 `artifacts.generateImage` → `artifacts:generate-image`（renderer-contract 目录里 `LOCAL` 档：窗口 + 本机 Web 可达，配对远端拒绝）；catalog → `web-api-map.generated.ts` → `data-content-application-commands` → `ArtifactHandlers.generateImage` → preload + `renderer-api.d.ts`，pinned 面计数已同步。
- 主进程 `src/main/images/generated-image-artifact.ts`：`settingsService.resolveImageGenerationTarget()` → `generateImages()` → `writePendingFile` → `provenance.createVersion`（provenance ids 用 `ArtifactTurnOwner.createTurn` 的 linear-projection 默认：`root-frame-<session>` / `message-branch-<session>` / `runtime-segment-<session>` / `prompt-<runId>`）→ `finalizeGeneratedVersion` 把无回合认领的 Version 直接置 `finalized`（同 `writeUserEditedVersion` 的口径，`messageId` 保持空）。
- Files 面板能看到它：新增 `SessionPersistenceCoordinator.resyncSessionFiles(projectId, sessionId)`（`force: true` 重投影 + 广播 `project-files:changed`）。README 式注意：它排进 coordinator 队列，而 generateImage handler 由 `withSessionMutation` 包着、本就在队列里 —— 所以 `ipc.ts` 里**发起不 await**（否则等自己死锁；实测就是 Electron 把挂起的 invoke 打成 `reply was never sent`）。完成后广播让窗口重读。
- 假 provider 真窗口 `e2e/certification/explicit-image-generation.spec.ts`：**1 passed (32.4s)**

```
[p13-explicit] /images/generations calls=1 first={"prompt":"Draw a red circle on a white background.","n":1,"response_format":"b64_json"}
[p13-explicit] listed=[{"name":"thumb.png","source":"artifact","artifactId":"49850559-…","versionId":"878fdb0f-…","messageId":null,"mimeType":"image/png"}]
[p13-explicit] lineage=[{"versionNumber":1,"state":"finalized"},{"versionNumber":2,"state":"finalized"}]
```

（同文件名第二次生成 ⇒ 同一 artifact 的 v2；Files 面板文字 `thumb.png` 可见；`messageId` 为空 = 独立 Version，不冒充某条消息的产物。）

## 二、真实图像服务：Zhipu `cogview-3-flash`

`e2e/certification/explicit-image-generation-real-provider.spec.ts`（`PURESCIENCE_REAL_IMAGE_KEY` 未设即 skip，CI 不跑）：key 由 env 传入、进临时 storage root，不写仓库不打印。**1 passed (40.5s)**

```
[p13-real] provider=p_1797437534330_1 base=https://open.bigmodel.cn/api/paas/v4 model=cogview-3-flash
[p13-real] success="Generated zhipu_probe.jpg" elapsedMs=10713
[p13-real] artifacts=[{"name":"zhipu_probe.jpg","mimeType":"image/jpeg","size":32443,"artifactId":"caf34cee-…","versionId":"446be27b-…","messageId":null}, …]
```

实地发现（已折进代码 + 单测）：

1. **不带 `model` 时 Zhipu 也回 HTTP 200**，body 是 `{"error":{"message":"Cannot invoke \"String.toLowerCase()\" …getModel() is null","code":"500"}}` 且没有 `data`。`generateImages()` 现在先认 `payload.error.message` → `Image generation failed: <message>`，不再误报「returned no images」。
2. **返回 url 下载下来 Content-Type 写 `image/png`，magic 是 JPEG（`ff d8 ff e0`）**。`sniffMimeType` 按 magic 判 `image/jpeg`，落盘 `.jpg`（上面 `zhipu_probe.jpg` 即此）。单测钉住。
3. app 现有请求体（含 `response_format: 'b64_json'`）、无 `model` 字段时 Zhipu 报错 —— 所以对话框的「模型」是顶层可见字段，提示语点名 `cogview-3-flash`。

## 三、这一轮没有做/不能声称

- 「回退单次上限 8 MB」仍在（`RESTORE_MAX_BYTES`，`readVersionContent` 以 `too-large` 具名拒绝），N22 保持 ⚠️ 部分。
- 没有验证除 Zhipu 外的其它图像厂商；没有给生成图做「并排两版」以外的视觉回归。
- 真实读数用的是本机 `GLM_API_KEY`（临时 storage root），不承诺他人开箱即用 —— 需要自己配一个带 images 端点的 provider（Zhipu 会在未填 model 时报错，见上）。
