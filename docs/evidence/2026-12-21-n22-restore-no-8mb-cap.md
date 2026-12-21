# N22 收口：版本回退不再有 8 MB 上限（从源版本存储文件直接复制，2026-12-21）

N22 台账里最后一格缺口是「图像版本回退单次上限 8 MB（更大的版本以 `too-large` 具名拒绝）」。
根因在通道形状，不在「太大」本身：回退时主进程把整份内容读成字符串（二进制读成 base64）经窗口桥
交给渲染层，再原样交回主进程写新版本 —— 8 MB 是这条往返能承载的上限。修法是让字节不进窗口桥。

## 改了什么

- `src/main/artifacts/provenance-repository.ts`
  - 新增 `writeUserEditedVersionFromStoredContent({projectId, appSessionId, artifactStorageSessionId,
    sourceVersionId})`：按源版本行找到归档内容文件（`resolveStorageKey`），流式计算 sha256 与字节数，
    与源版本记录的 `checksum` 比对（不一致报 `refused: 'read-failed'`），然后以
    `source: { kind: 'localPath', path }` 走同一条 `withPendingFileTransaction` 发布新版本
    （`allowedImportRoots = [<storageRoot>/artifacts]`）；版本不存在/未 finalized 报 `refused: 'unavailable'`。
  - `writeUserEditedVersion` 的正文抽成共享私有 `publishUserEditedVersion`（源版本行、谱系、证据、
    routing 一套不复制）；`size_bytes`/`sizeBytes` 改为真实字节数（旧代码对 base64 内联内容写的是
    base64 字符串长度，与 checksum 实际覆盖的字节不一致）。
  - 删除 `readVersionContentForRestore`（唯一的生产调用方是本条回退路径）及只被它用的
    `isBinaryMediaType`。
- `src/main/artifacts/ipc.ts`：`restoreVersion` 改为在会话写锁内调 `writeUserEditedVersionFromStoredContent`
  并映射 `written→restored` / `refused→refused`；删除 `RESTORE_MAX_BYTES`（8 MB 常量）与对旧读法的依赖。
- `src/shared/artifacts.ts` 的返回联合未改（旧 `not-text`/`too-large` 具名原因不再由回退路径产生；
  界面词条保留，旧版本客户端仍能读懂）。
- 测试：
  - `src/main/artifacts/restore-version.test.ts` 改为钉新契约（具名写法、具名拒绝、会话写锁）。
  - `src/main/artifacts/provenance-repository.test.ts`：图像回退用例改走新方法（字节逐字节相同、
    `contentType`/`sizeBytes`/`checksum` 与源一致）；新增 **9 MB PNG**（超过旧上限）回退用例。
  - `src/main/images/generated-image-artifact.test.ts`：去掉对已删读法的断言（同一用例里已有
    「落盘字节等于 PNG 本身」的读文件断言）。
  - `e2e/certification/artifact-version-restore.spec.ts` 新增真窗口用例：经编辑通道写一份 **9 MB 文本版本**，
    在预览面板版本条选中它，点「以这一版为准」，断言谱系新增的版本 checksum 等于该 9 MB 版本。

## 真窗口读数

`npm run build:e2e`（out/main/index.js mtime Dec 21 13:16）后：

```
npx playwright test e2e/certification/artifact-version-restore.spec.ts --workers=1 -g "larger than"
[p13-large] bytes=9437184 restored=v3 checksum=184e54f0ad25
  ✓  restores a Version larger than the old 8 MB ceiling from its stored file (24.8s)
  1 passed (25.3s)

npx playwright test e2e/certification/artifact-version-restore.spec.ts --workers=1 -g "restores the Version the reader"
[p13] versions=1,2,3 restored=0a31b53b-ed40-401a-9e78-6035b479a030 checksum=83b8477ef6b1
  ✓  restores the Version the reader is on and publishes it as a new one (22.3s)
  1 passed (22.7s)
```

断言钉在「新版本出现且 checksum 等于源」，不是钉「点击没报错」。旧行为下它必然红 —— 依据旧实现的
静态路径（`sizeBytes > 8 MB` → `readVersionContentForRestore` 返回 `{state:'skipped',reason:'too-large'}`
→ handler 回 `refused`，不写新版本），**没有**把旧代码再编一遍重跑这条用例来实测这一次红。

## 单测 / 静态检查

- `npx vitest run src/main/artifacts/restore-version.test.ts src/main/images/generated-image-artifact.test.ts`
  → 2 files / 8 passed。
- `NODE_OPTIONS=--max-old-space-size=6144 npx vitest run src/main/artifacts/provenance-repository.test.ts`
  → 1 file / 46 passed（含 9 MB PNG 新用例；与另外两文件三件并发时 vitest worker 曾报过
  `Worker exited unexpectedly`，单独跑与单文件内存充足下均 46/46，非断言失败）。
- `npm run typecheck:node` rc=0、`tsc --noEmit -p tsconfig.web.json` rc=0；改动文件 eslint 0 errors。
- 台账/限制守卫：`npx vitest run scripts/ci/capability-ledger.test.ts scripts/ci/known-limitations.test.ts` 见提交记录；
  `node scripts/ci/known-limitations.mjs --version 3.2.2` EXIT=0。

## 台账与已知限制

- `docs/capability-ledger.json` N22 → `verified`（gap `null`，证据加本档与第二条 e2e 用例所在的 spec），
  合计 27/9/0 → **28/8/0**；`docs/capability-ledger.md` §1/§2/§3 与 N22 行同步。
- `docs/known-limitations.json` / `.md` 移出 N22（9 → 8 条，8 未变 · 0 收窄 · 0 已修）；`CHANGELOG.md`
  v3.2.2 的已知限制复核块同步移除 N22 行。

## 追加（2026-12-21 Nightly 红：该单测超时）

- `ba24d1f0d` 的 Nightly（run `50793432514`）里 `provenance-repository.test.ts › restores an image Version larger than 8 MB from its stored file, without reading it through the caller` 报 `Error: Test timed out in 60000ms.`（实测 67.7 s；整套 1666 文件并行、总时长 952 s）。无断言失败，纯超时。
- 本机复跑该单例同样 74.3 s（当时 load ~7.9，Finder/knowledge-agent 占 CPU）→ 9 MB 载荷走 base64→磁盘→SQLite→恢复→双侧 sha256 在负载机器上会越过 60 s 全局 timeout。
- 修法：给该用例单独 `180_000` 超时（注释记录读数），不动全局 `testTimeout`；单例复跑通过（`1 passed | 45 skipped`）。实现未改。


## 补记（2026-12-21 晚）：Nightly 超时复核

- `a6579400f` 已把 9 MB 图像版本恢复用例单独给 180 s 超时（全局仍 60 s），理由：Nightly `032ee75da` 上该用例实测 67.7 s 踩线失败、断言未失败。
- 本机单跑该用例 **1 passed (41.16s)**（其中 tests 40.36 s），耗时为磁盘/负载主导；`provenance-repository.test.ts` 余 45 条 skipped（`-t` 过滤）。
- `64fe9543c` 的 Nightly（`50804919762`）结论 failure 但 `build / Verify` **success**：失败原因是 `Build macos-arm64` 15 分钟无 runner 被 cancelled（基础设施），与本用例无关。
