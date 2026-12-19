# Hermes / DeepSeek Harness 真窗口会话：笔记本出现 + 执行记录（2026-12-19）

接 `2026-12-18-hermes-deepseek-harness-mcp.md` 的「还没做到」第一条：那里只有探针级读数（真实框架二进制
+ 真模型 + 一个 `echo_probe` 工具），还没有在**带窗口的产品进程**里用真 Hermes / DeepSeek Harness 会话
看「笔记本出现 + 有执行记录」。本片就是这一格。

## 新 spec

`e2e/certification/real-framework-notebook.spec.ts`（真实二进制 + 真实 DeepSeek 模型，无
`DEEPSEEK_API_KEY` 时明确 skip）。每个框架一条用例，流程与判据：

1. 走设置通道把 ACTIVE provider 指向真实端点（`upsertProvider` / `setActiveProvider`），权限档 `full`，
   内置运行时关掉；
2. `window.api.notebookEnv.provision('python')` 并轮询 `getStatus().pythonReady` 到 true（见下「环境前提」）；
3. Settings → Agent：`Re-detect` 认出本机已安装框架 → 点卡片 → 确认框 `Switch` → `aria-checked=true`；
4. 建项目发一条真实提示：「请用会话笔记本工具（notebook_execute，Python 内核）执行 print(1 + 1)…」；
5. 判据一（笔记本出现）：composer 状态条出现 `Open notebook` 按钮，点开后笔记本预览里 `notebook-cell`
   出现且跑完（文本含 `print(1 + 1)` 与输出 `2`）；
6. 判据二（执行记录落盘）：`window.api.notebook.state()` 的 `cells.length > 0`；
7. 判据三（归属）：`window.api.sessions.loadAll()` 里该回合的会话 `agentFrameworkId` 等于该框架 id。

## 读数（本机，load 3.2）

```
[real-framework] hermes notebook cell: [0] python Run this cell 1 print(1 + 1) Protection level: Unprotected ▸ Hide output 2
[real-framework] hermes attribution: ["hermes"]
[real-framework] hermes persisted cells: 1
  ✓ 1 hermes: a real session uses the notebook and leaves an execution record (4.8m)

[real-framework] deepseek-harness notebook cell: [0] python Run this cell 1 print(1 + 1) Protection level: Unprotected ▸ Hide output 2
[real-framework] deepseek-harness attribution: ["deepseek-harness"]
[real-framework] deepseek-harness persisted cells: 1
  ✓ 2 deepseek-harness: a real session uses the notebook and leaves an execution record (1.0m)

  2 passed (5.9m)
```

主进程日志同轮的两条 `[acp] session capabilities built` 与上一片的修改对得上：

- Hermes：`transport: 'http'`, `count: 15`, `servers: purescience_annotations,…,purescience_notebook,…`
- DeepSeek Harness：`transport: 'stdio'`, `count: 15`, 同一批服务

即：上一片改的 `acceptsHttpMcp: true`（Hermes）/ `acceptsHttpMcp: false`（DeepSeek Harness，落到 stdio）
在带窗口的产品进程里真的生效了，模型的 `notebook_execute` 真执行、结果 `2` 进了会话笔记本。

## 环境前提（本地跑法）

- 真实模型：`set -a; . ~/.hermes/.env; set +a`（`DEEPSEEK_API_KEY`）。
- 托管 Python 包：全新 E2E 数据根第一次 notebook 调用会现场下载 `osx-arm64-python-3.12.tar.zst`
  （约 81.6 MB，国内到 `purescience.work` ~435 KB/s ≈ 3 分钟），期间模型的 `notebook_execute` 返回失败
  （界面停在「Preparing Python environment」）——所以 spec 在发提示词前先 `provision` 并等 `pythonReady`。
  一次预热后复用：`PURESCIENCE_RUNTIME_PACK_CACHE=~/.cache/purescience/runtime-pack-cache`，缓存文件放在
  `<cache>/osx-arm64/1/python-3.12.tar.zst`（sha256 由 manifest 决定，`scripts/ci/prewarm-runtime-pack.mjs`
  的默认 base 走 GitHub 平铺资产；本机为了走国内镜像直接按同一平铺 URL 下载后放进缓存路径）。
  本次实测：预热后 Hermes 一条 4.8m（含环境解压），DeepSeek Harness 一条 1.0m。

## 边界 / 尚未做

- 未改 DeepSeek Harness 的裸工具名（`notebook_execute`）到 `<server>_<tool>` 身份形状的 `prefix`：本轮
  `agentFrameworkId` 归属与笔记本执行都已通；权限卡片在这种裸名下的表现未单独取证（`full` 档下无卡）。
- 未在 Windows 上跑（本机 macOS；CI P0 只在 macos-arm64 / windows-x64 上跑 P0，本 spec 依赖真实框架
  二进制与 `DEEPSEEK_API_KEY`，未加入 P0 清单）。
- Hermes 1.0.6（上一片探针读数是 1.0.2）与 deepseek-harness-acp 0.1.27 本机版本。
