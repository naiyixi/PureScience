# LocalFileBrowser 敏感路径确认：window.confirm → 应用内 AlertDialog（2026-12-29）

起点：`3fa19ced3`。承接 `docs/evidence/2026-12-28-ui-deai-p1-p2.md`「未做」第 1 条：`LocalFileBrowser.tsx:390` 的敏感路径二次确认仍走 `window.confirm`（浏览器原生框，无法本地化/换主题，且阻塞渲染进程）。

## 改动

| 文件 | 动作 |
|---|---|
| `src/renderer/src/pages/workspace/LocalFileBrowser.tsx` | 移除 `window.confirm`。`handleOpenEntry` 命中 `isSensitiveLocalPath` 时记入面板级状态 `pendingSensitive`，渲染应用内 `AlertDialog`（复用 `dialog-chrome` 面板/底部样式与 `useDialogFocusRestore`，关闭用 `useRetainedDialogValue` 防退出动画闪空）；取消不动作，确认后把待处理条目交给原 `openEntry`（目录进入 / 文件开 preview-workbench tab）。`data-testid`：`local-sensitive-confirm` / `local-sensitive-cancel` / `local-sensitive-confirm-action` |
| `src/renderer/src/i18n/{de,en,es,fr,ja,ko,ru,zh,zh-Hant}.ts` | 9 语种各新增 4 键：`fileBrowser.sensitiveTitle`、`fileBrowser.sensitiveFolderConfirm`、`fileBrowser.sensitiveFileConfirm`（均含 `{name}` 插值）、`fileBrowser.sensitiveConfirm`；此前硬编码英文 prompt 一并消失 |
| `src/renderer/src/pages/workspace/LocalFileBrowser.sensitive.test.tsx` | 新增 3 条渲染测试：① 点击 `.ssh` 不调用 `window.confirm`（spy 断言 0 次）、出现对话框含文件夹措辞、取消后仍留原目录且未导航；② 确认后 `listDir` 收到 `HOME/.ssh` 并显示内容；③ `.env` 用文件措辞、确认前不产生预览 tab、确认后才产生 1 个 |
| `e2e/certification/local-file-browser-sensitive-confirm.spec.ts` | 新增真窗口常驻 spec（fixture 自建临时目录含 `.ssh/inside-ssh.txt` 与 `.env`，不依赖真实家目录）：Files → `Filter project files` → This computer → 地址栏进入临时目录（等地址值落定再 Enter，防受控输入竞态）→ 捕获 `window.confirm` 使其抛错 → `.ssh` 弹应用内框、取消仍在原目录、确认后进入并见到 `inside-ssh.txt`、`.env` 用文件措辞 |

回归契约：撤掉本改动后，新单测会红在 `window.confirm` 被调用 + 无对话框；真窗口 spec 会红在 `local-sensitive-confirm` 不出现 / 原生 confirm 抛错。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/pages/workspace/LocalFileBrowser.sensitive.test.tsx` | 1 file / **3 passed** |
| `npx vitest run src/renderer/src/pages/workspace` | 186 files / **1981 passed** |
| `npx vitest run src/renderer/src/i18n src/renderer/src/components/ui/dialog-focus-restore-coverage.test.ts` | 7 files / **65 passed**（9 语种齐译 + 弹窗焦点恢复覆盖） |
| `npx playwright test e2e/certification/local-file-browser-sensitive-confirm.spec.ts --workers=1 --reporter=line` | **`1 passed (12.1s)`**（1100×800 最小宽真窗口；日志 `docs/evidence/bench-logs/local-file-browser-confirm-2026-12-29.txt`） |
| `npx eslint`（改动文件 + 新文件 + 9 词典） | 无输出（0 problems） |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| `bash scripts/pre-push-checks.sh` | 通过 |

## 边界

- 真窗口只走英文界面与浅色主题；其余 8 语种由翻译完整性测试覆盖，未逐语种截图。
- 测试临时目录经 `fs.realpathSync` 归一（macOS `/var` → `/private/var`）；真窗口里地址栏受控输入需要等值落定再回车，否则快速 Enter 会用到旧 `addressInput`。
- `window.confirm` 在全库的引用是否清零：本轮只替换了这一处（`git grep "window.confirm" src` 应只剩注释/测试）。
