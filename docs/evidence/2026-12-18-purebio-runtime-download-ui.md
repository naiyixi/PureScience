# PureBio-agent 运行时可下载：设置页下载键 + IPC/preload/九语（2026-12-18，第三片·后半）

前三片：校验/加载器 → 发布 + 安装器 → 回合优先用已下载包。这一片把**用户看得到的下载键**接上：
两个设置通道、preload 桥、卡片内的状态行/按钮、九语键。

## 通道与接线（新增 `settings:get-purebio-runtime` / `settings:install-purebio-runtime`，均 LOCAL）

- `src/shared/purebio-runtime.ts`：`PureBioRuntimeView`（`status: 'not-installed' | 'installed' | 'invalid'` +
  version/sha256/installedAt 或 reason/detail，**不含路径与 URL**）、`PureBioRuntimeInstallResult`。
- `src/main/agent-runtime/purebio-runtime-view.ts`：`readPureBioRuntimeView()` / `installPureBioRuntimeView()`
  把安装器结果映射成视图（装完重新读盘，不信任返回值）；运行时根用 `getRuntimeRoot(resolveDataRoot())`。
- `src/main/settings/ipc.ts`：两条 `ipcMainHandle`（窗口路径）；`src/main/settings/application-commands.ts`：
  两条 `defineApplicationCommand` + 组员 + handler（本地 Web 路径，`requireLocalCaller` 拒绝远端）。
- `src/shared/renderer-contract-catalog.ts`：settings 组按字母序插入 `getPurebioRuntime` / `installPurebioRuntime`
  （LOCAL）；`src/shared/web-api-map.generated.ts` 由 `node scripts/generate-web-api-map.mjs` 重生成（--check 过）。
- `src/preload/index.ts` + `src/preload/renderer-api.d.ts`：`getPurebioRuntime()` / `installPurebioRuntime()`。
- 清单同步（按实测差改数）：`application-command-composition.ts`（INTERNAL 395→397、LOCAL_WEB 393→395、
  REMOTE_REJECTED 153→155）；`renderer-contract-catalog.test.ts`（525 / invoke 403 / localWeb 433 / 远端拒 155）；
  `renderer-surface-inventory.test.ts`（electronPaths 525、WEB_INVOKE 403、REMOTE_LOCAL_ONLY 增两条、155）；
  `renderer-argument-shape-characterization.test.ts`（433）；`preload/index.test.ts`（可调用路径增两条、
  runtimeContracts 255→257）；`application-command-composition.test.ts`、`settings/application-commands.test.ts`。

## 界面

- `src/renderer/src/pages/settings/use-purebio-runtime.ts`：`usePureBioRuntime()` — 挂载时读状态（无桥时为
  null），`install()` 调通道并按结果写视图/具名错误（`ipc-failed` 也具名）。
- `src/renderer/src/pages/settings/PureBioRuntimeControl.tsx`：
  - `not-installed`：按钮「下载运行时」（`data-testid="purebio-runtime-download"`）→ 下载中禁用、文案「正在下载并校验…」；
  - `installed`：`data-testid="purebio-runtime-status"` 显示「运行时 v{version} 已下载」，无下载键；
  - `invalid`：先显示「运行时校验失败（{reason}）」，按钮变「重新下载」；
  - 下载失败：`data-testid="purebio-runtime-error"` 显示「下载失败：reason: detail」；
  - 无桥时渲染空。
- `AgentFrameworkCard.tsx` 加可选 `extraContent?: React.ReactNode`（渲染在描述下），`AgentPanel.tsx` 的
  PureBio-agent 卡片传入该控件；运行时不可用（invalid，且视图已知）时 `ready=false` 且提示改为
  「先下载 PureBio-agent 运行时，再从这张卡片启用。」；视图未答到或为 null 时按可用处理（不改变无桥窗口行为）。
- 九语键（en/zh/de/es/fr/ja/ko/ru/zh-Hant 共 7 个）：`settings.agentBuiltinDownload`、`…Downloading`、
  `…Redownload`、`…RuntimeInstalled`、`…RuntimeInvalid`、`…DownloadFailed`、`…NeedsDownloadHint`。

## 验证读数

- 新增 `PureBioRuntimeControl.render.test.tsx`（jsdom，**4 passed**）：not-installed → 点按钮 → 显示
  `Runtime v3.2.1 downloaded` 且按钮消失、安装通道被调 1 次；已安装 → 只显示版本、无按钮；invalid →
  显示原因 + 「Download again」→ 安装失败 → 错误行 `Download failed: entry-unreachable: …HTTP 404`；
  无桥 → 空。
- 钉子套件（8 files）：`renderer-contract-catalog`、`settings/application-commands`、
  `application-command-composition`、`preload/index`、`renderer-surface-inventory`、`web-rpc-contract`、
  `web-service/http-server`、`renderer-argument-shape-characterization` → **140 passed**。
- `src/renderer/src/pages/settings` 全目录：**78 files / 796 passed（1 skipped）**；i18n 与相关钉子复跑
  **9 files / 153 passed**。
- `typecheck:node` rc=0（0 error TS）；`tsc -p tsconfig.web.json` rc=0（0 error TS）；
  `generate-web-api-map.mjs --check` 通过；改动文件 eslint 0 errors（注入的 prettier 折行已 `--fix`）。

## 缺口（不许说成完成的部分）

- **没有在真窗口点过这个按钮**：只跑了 render 测试与通道钉子，dev/打包窗口里点「下载运行时」→ 看状态行
  读屏幕这一步**尚未做**。
- 「不内置」默认没翻：`fallbackToBundled` 仍默认 true，bundled 实现仍在包里兜底；等真窗口验证后再翻并删。
- 卸载下载包（回到未安装）与发版流水线上传（现为手工 scp，见 `2026-12-18-purebio-runtime-download.md`）未做。
