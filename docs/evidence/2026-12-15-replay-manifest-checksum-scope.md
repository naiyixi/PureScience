# 重放那行「清单」哈希的口径：重放自身环境捕获文档的字节哈希，不参与判定（2026-12-15）

P22-余 的第二格：「两次重放判词相同但『清单』哈希不同（2f0d9664… / ecdad4b8…），口径未查清」。
本轮查清并落档到 `docs/verifying-a-record.md` §十；没有改产品代码。

## 一 这个值从哪来（代码路径）

| 边 | 位置 | 说明 |
| --- | --- | --- |
| 界面 | `src/renderer/src/pages/workspace/ArtifactReplaySection.tsx:521` | 渲染 `result.environmentManifestChecksum`，文案键 `ws.replay.manifestChecksum`（「清单 {checksum}」） |
| 重放结果 | `src/main/artifacts/replay-owner.ts:224,268` | 取**本次重放**执行时 `executeNotebook` 回的环境捕获值（`result.environmentManifestChecksum`），与记录里的旧值无关 |
| 运行记录 | `src/main/notebook/execution-owner.ts:360-361` | `environmentManifestChecksum: capture.checksum`、`environmentManifestFingerprint: capture.environmentDigest` |
| 环境捕获 | `src/main/notebook/environment-state-tracker.ts:908-916` | `storageChecksum = sha256(JSON 全文)` 写入 `environment-manifests/<storageChecksum>.json`；`environmentDigest = environmentManifestDigest(manifest)` |
| 等价判定 | `src/main/artifacts/replay-owner.ts:253-258` → `compareReplayEnvironment` | 比的是 `environmentFingerprint`（= `environmentManifestDigest`），不是清单哈希 |
| 摘要口径 | `src/main/notebook/environment-state-tracker.ts:192-224` | 只取 schemaVersion / kernelKind / environmentName / runtimeSource / runtimeVersion / platform / architecture / 排序后的 packages |

## 二 真数据读数（P22 沙箱数据根里的两份文档，本机现取，2026-12-15 22:1x）

路径：`/tmp/ps-p22/storage/PureScience/runtime/provenance/environment-manifests/`（2026-12-14 与
2026-12-15 两次界面重放留下的环境捕获文档；`/tmp/ps-p22` 尚在）。

```
{"file":"2f0d9664","bytes":38697,"sha256OfFile":"2f0d9664","nameMatchesBytes":true,
 "capturedAt":"2026-12-14T12:32:30.345Z","inventoryCapturedAt":"2026-12-14T11:33:51.730Z",
 "inventorySource":"cache-reused","complete":true,"packages":164,
 "environmentDigest":"1b80cee2ee045f0fbbaffdc835e8c57b21e18e478a9e6151a03f54d539a719a4"}
{"file":"ecdad4b8","bytes":38697,"sha256OfFile":"ecdad4b8","nameMatchesBytes":true,
 "capturedAt":"2026-12-15T03:48:39.265Z","inventoryCapturedAt":"2026-12-14T11:33:51.730Z",
 "inventorySource":"cache-reused","complete":true,"packages":164,
 "environmentDigest":"1b80cee2ee045f0fbbaffdc835e8c57b21e18e478a9e6151a03f54d539a719a4"}
```

- 两个文件名都等于文件字节的 SHA-256（`nameMatchesBytes: true`）⇒ 界面那行「清单」显示的是**本次重放
  自己那份环境捕获文档**的哈希。
- `diff` 两份文档：**只差第 4 行顶层 `capturedAt`**（`2026-12-14T12:32:30.345Z` vs
  `2026-12-15T03:48:39.265Z`），其余逐行相同；164 个包相同。
- 两把哈希：文档字节哈希不同（2f0d… vs ecdad4…），环境摘要相同（`1b80cee2…`）。

对照读数（合成两时刻，同一环境、只改 `capturedAt`，用 `environmentManifestDigest` 真函数）：文档哈希
`eeb44940…` vs `bd7d8f42…` 不同，环境摘要 `aa7e0320…` 两次相同。

## 三 结论（写进 `docs/verifying-a-record.md` §十）

「清单」哈希 = 本次重放的环境捕获文档的字节哈希（含采集时刻），隔时重放必然不同，**不表示环境变了**；
判词「环境指纹相同」用的是归一化摘要 `environmentManifestDigest`（去时刻/采集方式/顺序）。
所以两次重放「判词相同、清单哈希不同」是设计如此，**不是缺陷**；也不是包内产物清单的哈希。

## 四 边界

1. 这份读数是 P22 沙箱数据根里的真文件；`/tmp/ps-p22` 属易失目录，文件删了就只能靠代码口径。
2. 界面把两把哈希都放在同一行（「环境指纹相同」+「清单 <hash>」），对读者略易误读；本轮只落文档，
   未改文案（要动 9 语 i18n，而 i18n 路径此刻在会话在制里）。
3. P22-余 的另一格（断网下点 App-managed Install 后 48 s 零反馈）仍未修、未动：那要改设置页安装流
   （`settings-runtime-slice.ts` / `AgentPanel.tsx`，会话在制路径）。
