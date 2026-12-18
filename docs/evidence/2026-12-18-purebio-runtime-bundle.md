# PureBio-agent 运行时可下载：先打出可校验的独立包（2026-12-18，第一片）

## 为什么先做这一片

用户要求 PureBio-agent 不再内置，改成卡片上有一个下载键、大家下载后使用。它现在编在主进程里
（`src/main/acp/runtime-composition.ts` 每轮 `createPureBioAgent(...)`），要把「下载」做成真的，
第一格是：**它必须能以一份独立产物的形态被打出来，并且加载方能在执行之前校验这份产物**。

## 打出来的东西

`node scripts/build-purebio-runtime.mjs`（新增，`npm run build:purebio-runtime`）：

- esbuild 把 `src/main/agent-runtime/assemble.ts` 及它引用的 13 个模块打成一个自包含 CJS：
  `out/purebio-agent/purebio-agent.cjs`（**87,070 B · 14 modules**，无外部依赖，纯 Node 内置模块）；
- 同目录写 `manifest.json`：`{schema:1, name:"purebio-agent", version:"3.2.1", entry:"purebio-agent.cjs",
  sha256:"b576d712942e3f27403e94267a5936edfbea7ec2bb0147188fbd2eb150d9063c", bytes:87070,
  exports:["createPureBioAgent","PUREBIO_AGENT_NAME","DEFAULT_PUREBIO_SYSTEM_PROMPT"], modules:14}`。
- `check:script-entrypoints`：97 个 launcher 均可被 Node 解析（新脚本在内）。

## 加载方（校验器/加载器）

`src/main/agent-runtime/runtime-bundle.ts`（新增）：

- `parsePureBioRuntimeBundleManifest`：schema / name / entry（只认常量名，绝不从 manifest 取路径）/
  sha256 形状 / bytes 正整数 / exports 必须含三个必需导出，任一不对就具名拒绝；
- `verifyPureBioRuntimeBundle(dir)`：读 `manifest.json` → 校验 → 读 entry → **先比字节数、再比 sha256**，
  拒绝原因分开命名：`manifest-missing` / `manifest-unreadable` / `manifest-invalid` / `manifest-schema` /
  `manifest-name` / `manifest-entry` / `manifest-sha256-field` / `manifest-bytes-field` / `entry-missing` /
  `entry-bytes-mismatch` / `entry-sha256-mismatch`；
- `loadPureBioRuntimeBundle(dir)`：先 verify 再 `createRequire` 载入；载入后检查导出是不是对象、三个导出类型
  对不对（`load-failed` / `exports-missing` 分开），返回 `{version, sha256, entryPath, createPureBioAgent,
  agentName, defaultSystemPrompt}`。
- 文件头写明边界：manifest 跟着包走，**sha256 证明的是「下载到的字节与记录一致」，不是「这份包来自我们」**；
  来源信任由安装器记录发布源给的 sha256（或将来签名 manifest）负责。

## 真读数（本机）

1. 构建：`node scripts/build-purebio-runtime.mjs` → `87070 B · 14 modules · sha256 b576d712…`。
2. 干净进程直接 require 产物（`env -i PATH=… node`，不经 Electron、不带 NODE_PATH）：
   exports = `DEFAULT_PUREBIO_SYSTEM_PROMPT, PUREBIO_AGENT_NAME, createPureBioAgent, createRegexSearch`；
   无 gate 调用抛出 `PureBio-agent was not given a gate`；带 gate 构造出 `PureBio-agent run=function`。
3. 走 TS 校验器对真产物（esbuild 打包的临时探针，`env -i` 运行）：

   ```
   [verify] ok v3.2.1 sha256=b576d712942e…
   [load] ok PureBio-agent v3.2.1 factory=function
   [smoke] no-gate refused: PureBio-agent was not given a gate
   [smoke] agent PureBio-agent run=function
   ```

4. 单测 `npx vitest run src/main/agent-runtime/runtime-bundle.test.ts` → **8 passed**：同长度篡改按 sha256 拒、
   截断按字节数拒、缺 manifest / 缺 entry 分开命名、缺导出拒、加载抛错拒、校验通过后能调工厂。

## 这一片没做什么（下一片）

- 下载器与安装落位（从发布源/镜像取 `purebio-agent.cjs`+`manifest.json`、按版本装到用户数据目录、
  记录来源 sha256、失败回滚）——还没有；
- 设置页卡片上的「下载/安装」按钮与状态机、IPC 通道、preload、九语——还没有；
- 把 `createPureBioAgent` 的调用点从「主进程内 bundled 实现」切到「已下载包」+「不再内置」的默认——还没有。

所以这一步只是「产物 + 校验 + 加载器」；用户看到的下载键还没有出现。
