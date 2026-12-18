# PureBio-agent 运行时可下载：调用点优先用已下载包（2026-12-18，第三片·前半）

前两片：包 + 校验/加载器（`2026-12-18-purebio-runtime-bundle.md`），发布到 purescience.work + 下载安装器
（`2026-12-18-purebio-runtime-download.md`）。这一片把**回合真正用哪个实现**接上。

## 改了什么

- 新增 `src/main/agent-runtime/installed-runtime.ts`：`resolvePureBioRuntime(runtimeRoot, {fallbackToBundled?})`
  - `readInstalledPureBioRuntime` 说 `installed` → `loadPureBioRuntimeBundle(state.directory)` → 返回
    `{source:'downloaded', createPureBioAgent, version, sha256}`；
  - `not-installed` → 默认回落到 `{source:'bundled'}`；`fallbackToBundled:false` 时返回
    `{ok:false, reason:'not-installed'}`；
  - `invalid` 或载入失败 → 默认回落 bundled，但带 `downloadedProblem:{reason,detail}`（调用方记录，不吞掉原因）。
- `src/main/acp/runtime-composition.ts` 的 `builtinTurn`：每轮调用 `resolvePureBioRuntime(getRuntimeRoot(dataRoot))`
  再 `resolvedPureBio.runtime.createPureBioAgent({...})`；有 `downloadedProblem` 时 `log.warn(...)`，
  并 `log.info('builtin runtime source', {source, version?})`。每轮解析一次，所以装上/删掉下载包对下一轮立即生效。

## 验证

- 新增单测 `installed-runtime.test.ts`（4 条）：未安装 → bundled；`fallbackToBundled:false` → `not-installed`；
  已安装且校验通过 → `source:'downloaded'`、version `1.2.3`、工厂能构造 `PureBio-agent`；装后被改一字节 →
  回落 bundled 且 `downloadedProblem.reason = 'entry-sha256-mismatch'`。
- `npx vitest run src/main/agent-runtime/{installed-runtime,runtime-installer,runtime-bundle}.test.ts` → **20 passed**；
  `src/main/acp/{runtime-composition-wiring,ipc,runtime-base-composition,builtin-turn-runner,builtin-runtime-routing}.test.ts`
  → **5 files / 76 passed**。
- `typecheck:node` rc=0（0 error TS）；改动文件 eslint 0 problems。

## 边界（仍未做）

- **「不内置」的默认还没翻**：`fallbackToBundled` 目前默认 true（bundled 代码仍在 app 里兜底），
  要在卡片下载/安装流程落地并真机验证后再翻成 false 并删 bundled 路径。
- 界面上**还没有下载键**：卡片动作、状态机、IPC/preload/九语未做（第三片·后半），
  所以用户此刻仍无法在设置里触发安装。
