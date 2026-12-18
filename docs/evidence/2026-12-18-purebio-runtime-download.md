# PureBio-agent 运行时可下载：发布到自建下载源 + 下载安装器（2026-12-18，第二片）

接第一片（`docs/evidence/2026-12-18-purebio-runtime-bundle.md`：打出 `purebio-agent.cjs` + manifest，加
校验/加载器）。这一片把「下载」的另一半做出来：**包已经在我们的下载源上，应用侧的安装器能真的把它下下来、
校验、落位，并能被加载器载入**。

## 发布到下载源（真实上传，非模拟）

包：`out/purebio-agent/purebio-agent.cjs`（87,070 B，14 modules，sha256
`b576d712942e3f27403e94267a5936edfbea7ec2bb0147188fbd2eb150d9063c`）+ `manifest.json`。

上传到自建下载宿主机（`scripts/push-runtime-mirror.sh` 同一台，`/var/www/purescience/downloads/` 由 nginx
别名成 `/download/`）：

```
/var/www/purescience/downloads/purebio-agent/latest.json                  ← 通道清单（= manifest.json）
/var/www/purescience/downloads/purebio-agent/3.2.1/purebio-agent.cjs
/var/www/purescience/downloads/purebio-agent/3.2.1/manifest.json
```

公网回读（curl，无代理）：

```
latest_status=200     {"schema":1,"name":"purebio-agent","version":"3.2.1",
                        "sha256":"b576d712…","bytes":87070, …}
entry_status=200 bytes=87070
remote_sha=b576d712942e3f27403e94267a5936edfbea7ec2bb0147188fbd2eb150d9063c   （与本地一致）
manifest_status=200
```

## 安装器

`src/main/agent-runtime/runtime-installer.ts`（新增）：

- `installPureBioRuntime({runtimeRoot, baseUrl?, fetchImpl?, now?, timeoutMs?})`：
  1. `GET <base>/latest.json`（默认 `https://purescience.work/download/purebio-agent`；20 s 超时；≤64 KiB）；
  2. `GET <base>/<version>/purebio-agent.cjs`，**流式读取并封顶**（≤4 MiB；Content-Length 超限也直接拒）；
  3. 先比字节数再比 sha256，不一致不落盘；
  4. 写 `.staging-<uuid>` → `verifyPureBioRuntimeBundle` 过一遍 → 原子改名到 `purebio/<version>/` →
     写 `purebio/installed.json`（schema/version/sha256/bytes/installedAt/source）。
  失败原因全部具名：`index-unreachable` / `index-invalid` / `entry-unreachable` / `entry-too-large` /
  `entry-bytes-mismatch` / `entry-sha256-mismatch` / `verify-failed` / `io-failed`。
- `readInstalledPureBioRuntime(runtimeRoot)`：读 `installed.json` 后**重新校验**包字节，返回
  `not-installed` / `installed{version,sha256,directory,installedAt,source}` / `invalid{reason,detail}`
  （装完被改一个字节就落 `invalid: entry-sha256-mismatch`，不冒充 installed）。
- `parsePureBioRuntimeBundleManifest` 补了 version 的安全校验（单一安全路径段，`../evil`、`a/b` 落
  `manifest-version`）——version 同时是 URL 段与目录名，不能让它往上爬。

## 真读数

1. 单测：`npx vitest run src/main/agent-runtime/runtime-installer.test.ts src/main/agent-runtime/runtime-bundle.test.ts`
   → **2 files / 16 passed**。覆盖：下载→校验→落位→装配→载入（测试用本机回环 HTTP 服务，真 fetch 流）；
   同长度篡改 `entry-sha256-mismatch` 且不写任何东西；截断 `entry-bytes-mismatch`；index 503 与 entry 404 分开命名；
   version 逃逸 `../evil` → `index-invalid`；Content-Length 超限 → `entry-too-large`；装完后改一字节 →
   `invalid: entry-sha256-mismatch`；无 marker → `not-installed`。
2. 走公网的整链读数（esbuild 临时探针、`env -u http_proxy … node`，从 `https://purescience.work` 真下载到
   scratch 运行时根）：

   ```
   [install] ok version=3.2.1 sha256=b576d712942e3f27… at=1797573244355 src=https://purescience.work/download/purebio-agent
   [state] {"status":"installed","version":"3.2.1","sha256":"b576d712…","directory":"…/purebio-runtime-root/purebio/3.2.1",…}
   [load] ok PureBio-agent v3.2.1 factory=function
   [smoke] agent PureBio-agent run=function
   ```

3. `eslint` 改动文件 0 problems；`typecheck:node` rc=0。

## 还没做的（第三片）

- 设置页「智能体」里 PureBio-agent 卡片上的**下载/安装按钮、进度与状态**（未安装/下载中/已安装/使用中）；
  需要新增 IPC 通道（`purebio-runtime:get-state` / `install` / 状态广播）、preload、九语；
- 把 `runtime-composition.ts` 的 `createPureBioAgent` 调用点从「主进程内 bundled 实现」换成「已下载包」，
  以及「不内置」的默认口径（未安装时该卡片不可选）；
- 发版时把「构建 + 上传 `purebio-agent/<version>/` 与 `latest.json`」接进发版清单（现在是手工 scp，命令与
  路径见上）。

在第三片之前，用户界面上仍看不到下载键。
