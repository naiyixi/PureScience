# 2026-12-31 Windows 分片红：managed-preview 严格流在中途改写后没有拒绝

## 读数

- 仓库 `naiyixi/PureScience`，`main` 在 `bcad9ccae` 时的 `Windows Full Test`（run 52970508037）**failure**，唯一失败 job：`Windows full test (8/8)`（id 164005052390），失败步骤 `Test complete suite shard`。
- job 日志 2,820 行，`FAIL unit src/main/managed-preview-protocol.test.ts > managed preview protocol > fails a strict stream when the admitted inode changes during the read`：
  `AssertionError: promise resolved "undefined" instead of rejecting`，定位 `managed-preview-protocol.test.ts:159`。
- 同一 job：`Test Files 1 failed | 233 passed | 17 skipped (251)`、`Tests 1 failed | 2526 passed | 47 skipped (2574)`。
- macOS 本地同一文件一直通过，所以这不是断言写错，是平台差异。

## 根因

`verifyUnchanged`（`src/main/managed-preview-resources.ts`）只用 `fileHandle.stat({bigint:true})` 比对
admitted snapshot（`size/mtimeNs/dev/ino`）。Windows 上已打开的句柄返回的是打开时缓存的元数据（NTFS 文件对象缓存），
测试用同尺寸原地覆写（`192 KiB`，只改第一个字节），句柄上的 `mtimeNs/size/ino` 全部照旧 ⇒ 检测不到，流正常结束。
macOS 的 `fstat` 立刻反映新的 `mtimeNs`，所以本地红不出来。

## 改动

| 文件 | 改动 |
| --- | --- |
| `src/main/managed-preview-resources.ts` | 抽出 `statMatchesSnapshot(fileStat, snapshot)`；新增导出 `previewResourceStillMatches(resource, fileHandle)` = **句柄 stat 与路径 stat 都要匹配**（路径 stat 失败视作不匹配，fail-closed）；`verifyUnchanged` 改用它。注释写明 Windows 句柄元数据缓存与量测日期。 |
| `src/main/managed-preview-protocol.test.ts` | 新增具名断言（撤掉路径 stat 就会红）：`rejects a mutated file even when the pinned handle still reports the metadata read at open time` —— 用「固定返回 admitted 元数据的假句柄」（Windows 语义）验证：未改时 `true`、同尺寸覆写后 `false`、路径消失后 `false`。 |

## 验证

- `npx vitest run src/main/managed-preview-protocol.test.ts src/main/managed-preview-resources.test.ts` → **2 files / 41 passed**（新增用例后协议单文件 15 passed）。
- `npx vitest run src/main/office-preview src/main/managed-preview-*.test.ts` → **6 files / 70 passed**。
- `tsc --noEmit -p tsconfig.node.json` 无输出；`eslint --no-cache` 改动文件 0 error。
- Windows 侧的真实复现要等推后 CI 的 `Windows Full Test` 结论（本机无法跑 Windows）。
