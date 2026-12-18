# PureBio-agent 运行时可下载：真窗口点「下载运行时」→ 校验 → 落盘 → 重启保持（2026-12-18，第三片·收尾）

上一片只跑了渲染测试与通道钉子，证据档里写着「**没有在真窗口点过这个按钮**」。这一片把它补上：
真窗口里点下设置卡片上的下载键，走真实 HTTP 拉 `latest.json` + entry，sha256 校验后落到
`<dataRoot>/runtime/purebio/`，卡片状态行钉住版本；重启后状态仍在；下载失败显示具名原因。

## 改了什么

- `src/main/agent-runtime/runtime-installer.ts`：新增 `PUREBIO_RUNTIME_BASE_URL_ENV`
  （`PURESCIENCE_PUREBIO_RUNTIME_BASE_URL`）与 `resolvePureBioRuntimeBaseUrl(env?)` —— 未设或空白走
  已发布通道 `https://purescience.work/download/purebio-agent`；设了就按它（去尾部斜杠）。
  用途：真窗口验收/私有镜像把同一安装器指向另一台主机，不必重编。
- `src/main/agent-runtime/purebio-runtime-view.ts`：`installPureBioRuntimeView` 把该地址传给安装器。
- **修了上一片留下的真 bug**：三处带占位符的九语键写成了 `{{version}}` / `{{reason}}` / `{{detail}}`，
  而 `t()` 只替换单花括号 `{name}`（`src/renderer/src/i18n/index.tsx`），真窗口里渲染成
  `Runtime v{3.2.1-e2e} downloaded` / `Download failed: {entry-unreachable: …}`。九语各改回单花括号。
  渲染测试的 stub `t` 自己写的是单花括号（测试里是对的、字典里是错的），所以单测看不见 ——
  现加守卫：`src/renderer/src/i18n/languages.test.ts` 的「never ships the double-brace form」
  （遍历九语字典，任一值含 `{{` 即红）。**不**断言各语言占位符一致：`foldTimeline.foldCount` 的
  `{s}`、`ws.boundedHistoryOmittedOne` 的 `{count}` 是有意的本地化删减。
- 新 spec `e2e/certification/purebio-runtime-download-ui.spec.ts`：本地 127.0.0.1 通道探针
  （`/latest.json` + `/3.2.1-e2e/purebio-agent.cjs`，合成合规 bundle：三导出 + sha256 + bytes），
  用 `scopeEnvironmentToThisSpec` 在窗口启动前把通道覆盖指到探针。

## 真窗口读数（`npx playwright test e2e/certification/purebio-runtime-download-ui.spec.ts --workers=1`）

```
[purebio-runtime] channel requests: ["/latest.json","/3.2.1-e2e/purebio-agent.cjs"]
[purebio-runtime] installed.json: {"version":"3.2.1-e2e","sha256":"657ade71d8b66f5901ecdf5b2959dcd6f6ba8bad71241f9140983ecf9eca4c28","bytes":210,"source":"http://127.0.0.1:56716"}
✓ Download runtime fetches from the channel, verifies the bundle and pins the version across a restart (38.5s)
[purebio-runtime] refusal: Download failed: entry-unreachable: GET purebio-agent.cjs answered HTTP 404
✓ a refusing channel shows the named reason and leaves nothing installed (15.5s)
2 passed (55.0s)
```

- 用例一：onboarding → Settings → Agent → 下载键 `Download runtime` 可见 → 点击 → 状态行
  `Runtime v3.2.1-e2e downloaded`、下载键消失 → 探针收到两次 GET（先 `latest.json` 再 entry）→
  `installed.json` 字段（schema/version/sha256/bytes/source）与探针一致、落盘 entry 与源字节一致 →
  `app.restart()` 后再进 Settings → Agent：状态行仍为 `Runtime v3.2.1-e2e downloaded`、无下载键。
- 用例二：entry 路由强制 404 → 错误行
  `Download failed: entry-unreachable: GET purebio-agent.cjs answered HTTP 404`、下载键仍在、
  状态行为 0 项、`installed.json` 不存在。

## 单测 / 静态检查

- `runtime-installer.test.ts` 新增 2 例（缺省/空白走默认；覆盖去尾斜杠）→ 该文件 **10 passed**；
  与 `installed-runtime`、`runtime-bundle`、i18n 全目录、`PureBioRuntimeControl.render` 合跑
  **10 files / 89 passed**。
- `npm run typecheck:node` rc=0；改动文件 eslint 0 errors。
- `npm run build:e2e` 已重编（18:32 完成，2m10s 量级）。

## 仍缺（不许说成完成）

- 「不内置」默认还没翻：`fallbackToBundled` 仍默认 true，bundled 实现仍被主进程导入兜底；
  卡片名称/来源仍写「（内置）」「随应用内置」。
- 卸载下载包（回到未安装）与发版流水线上传（仍手工 scp）未做。
- 只在 macOS 本机读到。
