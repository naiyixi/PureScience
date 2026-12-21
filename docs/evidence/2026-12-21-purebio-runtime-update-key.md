# PureBio-agent 已装运行时的「更新」键（2026-12-21）

## 问题

PureBio 运行时可下载、不内置（`d597836e8` 起下载键只在 `not-installed` / `invalid` 时出现）。已装的用户
（本机日志：`installed.json` v3.2.1）在设置卡里只有「已下载」和「移除」，没有更新入口——而 2026-12-21 的
内置笔记本桥（`032ee75da`）需要新版 bundle 里的 `extraTools` 支持，已装 3.2.1 的运行时即使升到新应用也不会生效
（代码会记 `builtin runtime ignored extra tools`）。

## 改法

- `src/renderer/src/pages/settings/PureBioRuntimeControl.tsx`：已安装状态新增「更新」键
  （`data-testid="purebio-runtime-update"`，`installing` 时显示既有 `settings.agentBuiltinDownloading`），
  点击调用同一个 `install()`——即 `installPureBioRuntime`：GET `<channel>/latest.json` → GET
  `<channel>/<version>/purebio-agent.cjs` → 校验字节数与 sha256 → `.staging-*` 校验 → 原子替换
  `<runtimeRoot>/purebio/<version>/` → 重写 `installed.json`；成功后 hook 用返回的 runtime 视图刷新版本号。
  下载键（未装/损坏态）与移除键行为不变。
- 九语新增键 `settings.agentBuiltinUpdate`：en Update / zh 更新 / zh-Hant 更新 / de Aktualisieren /
  es Actualizar / fr Mettre à jour / ja 更新 / ko 업데이트 / ru Обновить。

## 验证

- `PureBioRuntimeControl.render.test.tsx`：原「已装无下载键」用例扩为「已装显示版本 + 更新键（不再是下载键），
  点更新调用 install 后版本从 3.2.1 刷成 3.2.3、更新键仍在」；`src/renderer/src/i18n` 7 文件 + 该 render 文件
  **70 passed**；改动文件 eslint 0。
- 真窗口 `e2e/certification/purebio-runtime-download-ui.spec.ts`（通道为测试进程内的本地 HTTP 频道）：
  **2 passed (46.2s)**。读数：
  - 下载完成 → `purebio-runtime-status` = `Runtime v3.2.1-e2e downloaded`、无下载键、更新键文本 `Update`；
  - 重启后仍是已装、更新键仍在；点更新后频道再收到 `["/latest.json","/3.2.1-e2e/purebio-agent.cjs"]`，
    状态保持 `Runtime v3.2.1-e2e downloaded`，无错误行；
  - 拒绝通道用例未变：`Download failed: entry-unreachable: GET purebio-agent.cjs answered HTTP 404`，仍未装。
- `npm run build:e2e` rc=0。

## 边界

- 更新键是「重新走一遍校验安装」，不做「有没有新版本」的预检（频道 88 KB，点击即取 `latest.json` 再决定）；
  离线时显示既有下载失败行（带命名原因）。
- 「服务端已发布新版本」这半边：下个发版需要把本仓库 `out/purebio-agent` 新 bundle 发布到
  `purescience.work/download/purebio-agent/latest.json` 与 `<version>/purebio-agent.cjs`（版本号随
  `package.json` 走，目前仍是 3.2.2，发版时需一起 bump 后重打，否则新旧 sha256 不同但版本相同会让已装用户
  需手动点更新）。
