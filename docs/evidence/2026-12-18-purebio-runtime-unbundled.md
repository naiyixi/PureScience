# PureBio-agent 运行时：不内置（真去兜底）+ 移除键 + 发版上传通道（2026-12-18，第四片）

前三片：① bundle/manifest/sha256 校验加载器 ② 发布到 purescience.work + 安装器 ③ 回合优先用下载包 +
设置页下载键 + 两条 LOCAL 通道 + preload + 九语。这一片是收尾：**把内置实现从应用包里真正拿掉**、
卡片不再自称「内置」、给下载包一个「移除」、把手工 scp 换成可复验的发布脚本。

## 1. 不内置：删掉 bundled 兜底

- `src/main/agent-runtime/installed-runtime.ts`：删除 `fallbackToBundled` 与 `./assemble` 的导入
  （`createBundledPureBioAgent`）；`resolvePureBioRuntime` 只认 `<runtimeRoot>/purebio/` 里的下载包
  （`readInstalledPureBioRuntime` + `loadPureBioRuntimeBundle`）。未安装 → `{ ok: false, reason: 'not-installed' }`，
  校验失败 → `entry-sha256-mismatch` 等具名理由；`downloadedProblem` 字段随之消失，`source` 只有 `'downloaded'`。
- `src/main/acp/runtime-composition.ts`：`builtinTurn` 去掉「下载包坏了用内置副本」的 warn 分支；缺装/坏包
  一律抛 `PureBio-agent runtime unavailable: <reason>: <detail>`（按名拒绝，不静默降级）；`log.info` 只记
  `{ source: 'downloaded', version }`。
- 产物核对（`build:e2e` 之后）：`out/main/*.js` 里**搜不到**实现特征串（`你是 PureBio-agent` 的系统提示、
  `repo_map` 工具实现）；`PUREBIO_AGENT_NAME` 等字样只剩 `runtime-bundle.ts` 的必需导出清单。`out/purebio-agent/`
  的 manifest 与通道一致（当时 sha `b576d712…`、87070 B）。

## 2. 文案与卡片两态

- `AgentPanel.tsx`：内置卡 `selectable: pureBioRuntimeUsable`（未装/坏包不可选，下载键就在卡片上）；
  `notReadyLabel` 只在「已装但开关关」时显示 Off，未装回落到通用「Not installed」，不给错标签。
- en/zh 4 键改写：`agentBuiltinRuntimeName` → `PureBio-agent`（去掉「(built-in)/(内置)」）、
  `agentBuiltinRuntimeDesc` → 可下载的运行时（下载键 + 校验 + 权限门）、`agentBuiltinBundled` →
  `purescience.work` / `下载源：purescience.work`、`agentBuiltinRuntimeOffHint` 同步；
  `translation-quality.test.ts` 的英文保留白名单加 `PureBio-agent`。
- 测试同步：`SettingsPage.render.test.tsx`（新文案）、`agent-backend-switching.spec.ts`（radio 名
  `Use PureBio-agent`）、`AgentFrameworkCard` 的 repair 标签断言。

## 3. e2e 夹具：种一份「已下载」的运行时

- 新增 `e2e/fixtures/purebio-runtime-seed.ts`：把 `out/purebio-agent`（`npm run build:purebio-runtime` 产物，
  manifest 的 version/sha256/bytes 先自检）种到
  `<storageRoot>/<PureScience-DEV|PureScience>/runtime/purebio/<version>/`（entry + manifest.json）并写
  `installed.json`（schema/version/sha256/bytes/installedAt/source=`https://purescience.work/download/purebio-agent`）
  —— 与安装器落盘后的形态一致。
- `e2e/fixtures/electron-app.ts` 的 `create()` 里调用；`PURESCIENCE_E2E_NO_PUREBIO_RUNTIME=1` 退出（下载键
  spec 用它拿 not-installed 起点）；`package.json` 的 `build:e2e` 前置 `npm run build:purebio-runtime`。

## 4. 移除下载包（新通道 `settings:uninstall-purebio-runtime`，LOCAL）

- `runtime-installer.ts`：`removePureBioRuntime(runtimeRoot)` → 删整个 `<runtimeRoot>/purebio`
  （marker + 所有版本目录）；幂等（没有可删的 → `{ ok: true, removed: false }`）；删除失败具名
  `remove-failed`。
- `purebio-runtime-view.ts`：`uninstallPureBioRuntimeView()` → 删后**重读**状态返回 `{ ok, view }`。
- 接线：`application-commands.ts`（define + 组员 + `requireLocalCaller` handler）、`settings/ipc.ts`、
  `preload/index.ts`、`preload/renderer-api.d.ts`、`renderer-contract-catalog.ts`（LOCAL）、
  `web-api-map.generated.ts`（`gen:web-api-map` 重生成）。
- 清单计数按实测差改：`application-command-composition.ts` INTERNAL 397→398 / LOCAL_WEB 395→396 /
  REMOTE_REJECTED 155→156；`application-command-composition.test.ts` 395→396、155→156；
  `settings/application-commands.test.ts` 频道表 +1；`renderer-contract-catalog.test.ts`
  525→526、invoke 403→404、localWeb 433→434、远端 stub 155→156；`renderer-surface-inventory.test.ts`
  electronPaths 525→526、WEB_INVOKE 403→404、REMOTE_LOCAL_ONLY 155→156（+`uninstall-purebio-runtime`）；
  `preload/index.test.ts` 可调用路径 +1、runtimeContracts 257→258。
- 渲染层：`use-purebio-runtime.ts` 加 `removing` 状态 + `remove()`（与 install 互斥）；`error` 加可选
  `kind: 'install' | 'remove'` 选文案；`PureBioRuntimeControl.tsx` 在 installed / invalid 态显示
  `data-testid="purebio-runtime-remove"` 的「移除」键，失败行 `Remove failed: reason: detail`；
  `AgentPanel.tsx` 透传新 props。九语 +3 键（`agentBuiltinRemove` / `…Removing` / `…RemoveFailed`，
  zh-Hant 用「移除失敗」）。

## 5. 翻转才暴露的真 bug：跨包 `instanceof` 失效

- 现象：`builtin-agent-plan.spec.ts`「a blocked step stops the plan…」失败，模型读到的工具输出是
  `[tool] tool "update_step_status" failed: AgentRuntimeError — Invalid Plan step transition: "…" is blocked; …`
  —— 丢了 `plan command refused: invalid-transition`（测试断言 `toContain('invalid-transition')`）。
- 根因：运行时装成独立 CJS 包后自带一份 `errors.ts` 的 `AgentRuntimeError` 类；主进程 plan seam
  （`builtin-plan-seam.ts` `asToolFailure`）抛的是**主包**的 `AgentRuntimeError`，包内
  `error instanceof AgentRuntimeError` 为 false → 走 `asRuntimeError` 包成 `internal: AgentRuntimeError`，
  `detail` 退化成原始 message，`kind`/`retryable` 一并丢失。内置时代两份代码同一模块实例，不会发生。
- 修：`errors.ts` 新增 `isAgentRuntimeError`（`instanceof` 或按形识别：`Error` + `name==='AgentRuntimeError'`
  + `kind` 字符串 + `toShape` 函数）；`describeFailure`、`tool-registry.ts` 的 catch 分支、`isCancellation`
  统一用它。新增两例单测（foreign 类 `instanceof` 为 false 但 `describeFailure`/dispatch 保留 kind/detail）。
- 因打包产物变了，重打 bundle（sha `48bf8cbec112523a4ed49100f09eaf9f703967730e1803eaa3061c577a4395e7`、87256 B）
  并重传通道；重跑该测试：**3 passed (1.4m)**，日志里工具输出恢复为
  `[tool] Invalid Plan step transition: "…" is blocked; … — plan command refused: invalid-transition`。

## 6. 发布脚本（把手工 scp 变成可复验的一步）

- 新增 `scripts/push-purebio-runtime.sh`：默认先 `node scripts/build-purebio-runtime.mjs --quiet`（`--skip-build`
  复用产物，`--plan` 只打印）；校验 manifest（version 是安全单路径段、sha256 为 64 位小写 hex、entry
  字节与 sha 与 manifest 一致）；`ssh mkdir -p` + `scp`（macOS 的 scp 不认 `-n`，改 `-o BatchMode=yes`；
  每文件 3 次重试）；上传顺序 entry → manifest.json → latest.json（latest 最后写）；随后远端 `sha256sum`
  核对、公网取回 `latest.json` 断言 version+sha256、公网取回 entry 断言字节+sha256，全过才打印 done。
  同版本未发版前可重传（本次就重传了带 instanceof 修的新字节）；已发版的版本目录不再改写，新字节要升版本。
- 新增 `scripts/push-purebio-runtime.test.ts`（**3 passed**）：`--plan` 的 `public` 必须等于安装器的
  `PUREBIO_RUNTIME_DEFAULT_BASE_URL`、`dest` 固定、version/sha/bytes 取自 manifest；拒绝 `../evil` 这类版本段；
  拒绝 entry 与 manifest sha 不符。
- `scripts/publish-release.sh` 末尾加一步：发完 GitHub Release 后调用上传脚本；`PURESCIENCE_SKIP_PUREBIO_RUNTIME=1`
  跳过；失败只打醒目 `warning: … runtime channel was NOT updated`（不掩盖、不假绿）。
- 真跑读数（两次都过）：
  `ok latest.json names v3.2.1 with this sha256` /
  `ok 3.2.1/purebio-agent.cjs fetched from the public URL: 87256 B, sha256 48bf8cbe…` /
  `remote sha256=48bf8cbe… version=3.2.1`。

## 7. 验证读数

- 单测：`remove-purebio-runtime.test.ts` 3 passed；`errors/tool-registry/cancellation` 21 passed；
  `PureBioRuntimeControl.render.test.tsx` 6 passed；`src/preload` 82 passed；`src/main/settings` +
  `src/main/web-service` + `src/shared` + `src/preload` + `application-command-composition.test.ts`：
  **288 files passed / 3629 passed**（其中 `global-search-cjk-bench` 在并行压测时抖 1 次，单跑 5 passed）；
  `scripts/push-purebio-runtime.test.ts` 3 passed；`scripts/release-digest-line + push-runtime-mirror` 15 passed；
  i18n + settings 目录 + agent-runtime 早前一次 **106 files / 1077 passed**。
- `typecheck:node` / `typecheck:web`：无错误输出；改动文件 `eslint`（含 prettier 规则）0 problems。
- 真窗口（打包产物，`build:e2e` 后）：
  - `purebio-runtime-download-ui.spec.ts` **2 passed**（55.0s；下载→校验→`installed.json` 落盘→重启保持；
    404 渠道具名拒绝且无 marker）。之后给该 spec 加了「移除 → 回下载键 → 重启仍 not-installed」断言，见下。
  - `builtin-agent-usage.spec.ts` **1 passed (1.0m)**；`agent-backend-switching.spec.ts` **1 passed (1.1m)**
    （新卡片名 + 可选择性）。
  - 依赖内置回合的 10 个 spec 一批：**14 passed / 5 failed**；5 条全是 `firstWindow` 30s 超时（当时机器
    load 15–24、`totalPhaseMs: 32140`，非逻辑失败）。重跑 `builtin-agent-tool-turn.spec.ts` **passed (1.3m)**；
    `builtin-agent-plan.spec.ts` 三条相关用例 **3 passed (1.4m)**（见 §5）。
  - 最终一批（最终构建 `build:e2e` 后）：`purebio-runtime-download-ui.spec.ts`（2 条，含新加的「移除 →
    回下载键 → 重启仍 not-installed」断言，29.0s / 10.7s）+ `builtin-agent-plan.spec.ts`（全量）+
    `builtin-agent-tool-turn.spec.ts`（全量）→ **13 passed (4.8m)**，夹具关窗竞态未再出现。

## 缺口

- 上一个会话挂起的两项不在本片范围：Hermes / DeepSeek Harness 真窗口会话复测；多框架并发切项目卡顿复现。
- `builtin-agent-plan.spec.ts` 两条用例在某一轮高负载下曾败在夹具关窗竞态
  （`TypeError: Cannot read properties of undefined (reading '_object')`，`electron-app.ts:876`
  `application.process()` 已 undefined），非断言失败；最终一批已复跑全过（13 passed），但夹具这一竞态本身没修。
## 8. CI 第一次红：两处钉子（本地漏跑的区域）

`c27ab77a7` 推上去后 `Nightly / build / Verify` 与 `Windows Full Test (8/8)` 红，两处都在「新增 LOCAL
通道要同步的清单」上，本地只跑了 `src/shared` 与 `src/preload`，漏了 `src/renderer/web`：

1. `src/renderer/web/renderer-argument-shape-characterization.test.ts:239`：本地 Web 可调用面
   433 → **434**（`settings.uninstallPurebioRuntime`），补注释后 7 passed。全仓 `grep 433` 只有这一处。
2. `scripts/push-purebio-runtime.test.ts` 在 Windows Git Bash 下 `--plan` 退出 1（macOS 3 passed）：
   脚本里 `manifest_field` 用了多行 `node -e '…'`，本地字节/sha 用 `wc -c` + `sha256sum/shasum`。
   改为**单行** `node -e`，字节与 sha256 一律由 node 一次算出（不赌 Git Bash 的 wc/shasum 行为），
   公网回读校验同样收成单行；测试的 `expect(status, stderr)` 带 stderr 好定位。
   改完本机真跑 `--plan` 与整条上传（含公网回读校验）均过：`latest.json names v3.2.1 with this sha256`、
   公网 entry 87256 B sha `48bf8cbe…`。
3. 本地全量 `npx vitest run`（load ~18）：1628 files / 20234 passed，4 files / 5 failed 全是环境抖动
   （`global-search-cjk-bench` p95 345ms/891ms > 300ms 预算、`GlobalSearchDialog`、`ZoomablePreview`、
   `hermes-certification` 真实 ACP 启动），单跑其中 3 files 全过；与 CI 的红色无关。

## 9. CI 第三处钉子：卡片中段是死区（下载状态块的整块 `stopPropagation`）

`103b90991` 的 Nightly 两处 macOS 构建红在 `e2e/certification/agent-backend-switching.spec.ts:173`
（第 4 步点内置卡后 `aria-checked` 30s 停留在 `false`，`role="radio"` 与
`Runtime v3.2.1 downloaded` 都已渲染），x64/arm64 两次重试同败 → 不是环境抖动。

根因在 `PureBioRuntimeControl`：下载状态块的外层 `<div onClick={(e) => e.stopPropagation()}>`
罩住了「状态行 + 移除键」整块。卡片本身就是点击面，`playwright.click()` 点的是**元素包围盒中心**；
卡片加了这块之后中心落在状态块里，点击被吞 → `onSelect` 从未触发。本地之前过是因为卡片矮一截时
中心还在描述文字上（几何决定，时好时坏）。

修法：去掉外层 `stopPropagation`，只让两个按钮（下载 / 移除）各自 `event.stopPropagation()`；
点状态文字现在和点卡片其它位置一样选中卡片。渲染测试加一例：状态行上的点击要冒泡到外层、移除键的
点击不冒泡。改后 `npm run build:e2e` + 本机 `agent-backend-switching.spec.ts` **1 passed (1.2m)**。

同批 `e2e/visual-regression.spec.ts:248` 的 `settings-general-ci.png` 差 6372 px：从 CI 产物里取
expected/actual 两图逐像素比，差异只在设置侧栏导航整体下移 30 px（dy=30 时几乎零残差），内容一字不差；
截图框外元素零差异。本机 `visual-regression` 该用例对照本地基线 **1 passed (19.3s)**。判定为 CI
打包通道里导航列表是否被 `scrollIntoViewIfNeeded` 滚动的边际差异（非本轮 UI 改动：General 面板与
导航项一字未改），交下一轮 CI 观察，不再动基线。

## 10. CI 全绿（`ace8ee5bb`）

修完卡片死区后 Nightly run `50459329304` 对 `ace8ee5bb507efff6f0af626d356b0e2b1dbf0d3` **全绿**：
`build / Verify`、`Windows full test 1–8/8`、`build / Build {macos-arm64, macos-x64, windows-x64, linux-x64}` 与 `publish` 全部 success。
`macos-arm64` 的 P0 认证（含 `agent-backend-switching`）与 `visual-regression` 同 job 通过——第 9 节的两处红都已收口，
截图差异确系那一轮的边际滚动，不是产品回归。

另一笔仅测试夹具的改动（`e2e/fixtures/electron-app.ts`）：强制关窗时 `application.process()` 在 App 已关、
Playwright in-process dispatcher 已回收后会抛 `Cannot read properties of undefined (reading '_object')`
（高负载偶发）。改为 `reapElectronTree()`：读不到句柄视为树已收干净，读到才真杀并校验 `reaped`。
`typecheck:node` rc=0、eslint 0；纯 e2e 夹具，不影响产品代码。
