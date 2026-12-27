# P22-余 收口读数：安装源不可达时不许沉默（2026-12-27 真窗口）

对象：设置 → Agent → Codex 卡片，安装源选「App-managed download」。2026-12-15 的录屏里，断网点 Install → 选 App-managed → **48 秒没有任何反馈**（`docs/evidence/2026-12-15-p22-offline-and-recording.md`）。本轮用真窗口把「选完源立刻有反馈、失败要给出一句人话」钉成可复跑的 spec。

## 怎么造出「离线机器」

`e2e/fixtures/offline-install-transport.cjs`（`-r` 预加载进 Electron 主进程）把非回环 host 的 `http(s).get / request` 一律以 `getaddrinfo ENOTFOUND <host>` 失败，回环放过（harness 与本地夹具服务器照常工作）。**只碰传输层**：安装器的 registry 循环、进度/日志事件、设置卡片都是真代码。

为什么不用 `sandbox-exec`：安装器走的是 Node 的 `https.get`（不是 Chromium），而 Electron 拒绝在第二个 seatbelt 沙箱里启动（`sandbox initialization failed: Operation not permitted`）。

## 两个踩过的坑（都写进夹具注释了）

1. **`NODE_OPTIONS=--require …` 在 Playwright 拉起 Electron 时静默失效**。`playwright-core/lib/coreBundle.js:44013` 有一句 `delete env.NODE_OPTIONS`（Playwright 自己要借 NODE_OPTIONS 挂 loader）。实测：探针 spec 里主进程能读到 `PS_OFFLINE_SIM_LOG`，但 `process.env.NODE_OPTIONS` 是 `null`，传输夹具的 `BOOT` 一行都没写出来；直接 `NODE_OPTIONS="--require …" ./node_modules/.bin/electron probe.js` 则是通的（主进程读到 NODE_OPTIONS，`https.get('https://example.com')` 立刻 `ENOTFOUND`）。
   → 在 `e2e/fixtures/electron-app.ts` 的 `electronLaunchTarget()` 加 `PURESCIENCE_E2E_MAIN_REQUIRE`（`path.delimiter` 分隔，展开成 Electron argv 上的 `-r <path>`，与 Playwright 自己挂 loader 用的是同一个机制）。探针复测：`BOOT` + `registry.npmjs.org` + `registry.npmmirror.com` 三行落盘。
2. **`ENOTFOUND` 是瞬时失败，「Installing」态只存在几十毫秒**，`toContainText('Installing')` 在 5 秒窗口里抓不到（实测失败：`Expected substring: "Installing" / Received string: "Install"`，卡片上错误已经写完）。真实的 DNS 无应答是**等**到超时，不是立刻返回。
   → 传输夹具加 `PS_OFFLINE_SIM_DELAY_MS`（默认 0 = 下一 tick 失败）；spec 设 1500 ms，让在建态有可观测窗口，同时保留「选完源就要有反馈」这条断言。

## 读数（`/tmp/ps-gate/offline-install3.log`）

```
[offline-install] feedback in 18 ms; alert="getaddrinfo ENOTFOUND registry.npmmirror.com"
1 passed (24.4s)  EXIT=0
```

- 从点下「App-managed download」到按钮变成 installing/出现进度行：**18 ms**（远小于 2 秒的判定线）。
- 卡片随后给出 `role="alert"` 的一句话（断言 `innerText().trim().length > 0` 通过）。
- 主进程被拦下的 host（`test-results/offline-install-hosts.log`）：`BOOT`、`registry.npmjs.org`、`registry.npmmirror.com`。
- 截图 `docs/evidence/media/2026-12-27-offline-codex-install-error.png`（342 KB）：卡片上红字三行 ——
  ```
  getaddrinfo ENOTFOUND registry.npmjs.org
  https://registry.npmjs.org failed: getaddrinfo ENOTFOUND registry.npmjs.org
  https://registry.npmmirror.com failed: getaddrinfo ENOTFOUND registry.npmmirror.com
  ```

## 这一轮改了什么

| 文件 | 改动 |
| --- | --- |
| `e2e/fixtures/electron-app.ts` | `electronLaunchTarget()` 新增 `PURESCIENCE_E2E_MAIN_REQUIRE` → `-r <path>`（注释写明为什么不能用 NODE_OPTIONS） |
| `e2e/fixtures/offline-install-transport.cjs` | 新增 `PS_OFFLINE_SIM_DELAY_MS`（默认 0）；头部注释改为说明 harness 钩子与 NODE_OPTIONS 的失效 |
| `e2e/agent-install-offline-feedback.spec.ts` | 从 2026-12-25 的草稿转正：`scopeEnvironmentToThisSpec` 设三个变量；选择器按当前 UI 修正（首页入口叫 `Model settings`，工作区左栏才叫 `Settings`——两次实测确认） |

未改产品代码：本轮只把「不许沉默」这件事变成可复跑的读数，产品侧行为本来就是对的。

## 还没做的

- 安装**成功**路径的离线对照（例如只挡 registry、让下载源可达的混合条件）未做，本轮只量了「都不可达」。
- 其它三张卡（PureBio-agent / Hermes / DeepSeek Harness）的不可达反馈没有逐张量，共用同一个 `AgentFrameworkCard` 的 `installError`/进度渲染。
