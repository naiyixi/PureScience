# P22 全链路验收（本机段）— 断网安装 + 首次设置（2026-12-13 读数）

P22 的判据是「全程日志/录像归档」。本档记本机能做的那几段的**原始读数**，与本机做不到的段分开写。

## S1 安装包从官方镜像取、逐字节对得上

| 步骤 | 读数 |
| --- | --- |
| feed | `https://purescience.work/download/feed/latest-mac.yml` → `version: 3.2.0`，`zerolink-purescience-3.2.0-mac-arm64.zip`，`size: 296870891` |
| 下载 | `curl -L https://purescience.work/download/feed/zerolink-purescience-3.2.0-mac-arm64.zip` → **296,870,891 B**（与 feed 逐字节相等） |
| 校验 | `shasum -a 512` 的 base64 = `zRXLb6ItlGJd1LgiJ8bP90it8ZizJtivx2s6vmoaLHDQfOlMShvcVrNbhNIy2gv5Bj/GC+OCvwTiP/LNgPAwFA==`，**与 feed 的 sha512 完全一致**；sha256 = `6cc53a141a2ed55df0a069e848957edc49b24f86cb776a9519082ce0cff2336d` |
| 解包 | `ditto -x -k app.zip` → `PureScience.app`，754M，装在 `/tmp/ps-p22/Applications/`（**不动 `/Applications`**，那是工作区外） |

签名与公证（同一份二进制，不是另编一份）：

```
codesign --verify --deep --strict --verbose=2 → valid on disk / satisfies its Designated Requirement（rc=0）
Identifier=com.zerolink.purescience
Authority=Developer ID Application: kai wang (UGQZPJ74DF)
Timestamp=Dec 10, 2026 at 02:48:24          TeamIdentifier=UGQZPJ74DF
spctl -a -vvv -t exec → accepted            source=Notarized Developer ID
```

## S2 断网等效下的首启（不是「有网时也能开」）

断网的做法：只对这一个进程把出口指到死端口 —— `--proxy-server=127.0.0.1:9`（Electron 全进程代理，
Chromium 网络栈一律走它）。**没有断用户的网，也没有改系统代理**。

第一次尝试失败在**我自己的隔离参数**上，记在这里因为它暴露了一个真实约束：

- `--user-data-dir=<tmp>` 对打包版**不隔离数据**：应用照样读到用户真实工作区（19 个真实项目全列出来了），
  因为配置根由 `src/main/storage-root.ts` 的 `resolveStorageRoot()` 决定，打包版只认
  `PURESCIENCE_E2E_STORAGE_ROOT`（`PURESCIENCE_STORAGE_ROOT` 只在 `!app.isPackaged` 时生效）。
- 这意味**任何对打包版做验收的人，只要忘了设 `PURESCIENCE_E2E_STORAGE_ROOT`，就会在用户真实数据上跑**。
  这条应写进验收清单，属于本轮的附带发现。

改成 `PURESCIENCE_E2E_STORAGE_ROOT=/tmp/ps-p22/storage` 后的读数：

```
data root = /tmp/ps-p22/storage（应用自建：purescience.db / settings.json / claude / runtime-support）
首启界面   = 首次设置（五步向导）→ 环境检查：
             System compatibility 就绪（macOS arm64 is supported）
             App storage permission 就绪（/tmp/ps-p22/storage 可写）
             Secure credential storage 就绪
推进       = 第 2 步「智能体运行时」离线可用：本机检测到 Claude Agent v2.1.212 / OpenCode v1.19.3 /
             CodeBuddy，标「已安装·3」，不需要联网即可继续
             → 第 3 步「连接模型」表单渲染（提供商类型 / 名称 / Base URL / API 格式…），离线时点继续
             只报 `Base URL is required.` 这句表单校验，没有假装连上
```

截图：`/tmp/ps-p22/firstrun-isolated.png`（首启）、`/tmp/ps-p22/wizard-step1.png` / `step2.png` / `step3.png`。

## 本机做不到 / 还没做的段（不写成已完成）

- **真实课题（S3）**：要在打包版里配真模型 + 笔记本运行时并跑一次真分析，未起。
- **签名包导出与第三方校验（S4）**：需要用应用导出 `.science` 再在干净环境跑
  `node scripts/verify-session-package.mjs --json`，未起。
- **R1 还原（S5）**：未起。
- 断网只做到「该进程出不去网」这一层；操作系统的真断网（拔网/关 Wi-Fi）没有做，因为会打断用户在用网络。
