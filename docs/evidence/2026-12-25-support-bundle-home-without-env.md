# 支持包的家目录来源：`$HOME` 不是 Windows 上的家目录，读了它等于不脱敏也没校验

日期：2026-12-25（CST） · 基线 `b0de11c65` · 模块 `src/main/diagnostics/support-bundle.ts`

## 一 缺陷

`createSupportBundle` 原来写的是：

```ts
const homeDir = input.homeDir ?? process.env.HOME ?? ''
```

生产入口 `src/main/diagnostics/support-bundle-ipc.ts` 调 `create()` **不传** `homeDir`，所以每次都走这个默认值。
Windows 上 `$HOME` 不是原生的家目录来源，从桌面启动的打包应用通常**没有**这个变量
（本仓 `src/main/agent-framework/codex.ts` 与 `src/main/acp/provisioner.ts` 都写明了这件事）。
于是 `homeDir = ''` → `needles = []` → 日志里的家目录路径**不被替换**，而该模块的读回校验找的就是同一批 needles，
所以它也**必然通过**。这个模块最核心的隐私保证（「读回检查才是保证，不是脱敏那一步」）在这条链上等于空转。

本机实测（`node -e`，POSIX）：

| 环境 | `process.env.HOME` | `os.homedir()` |
| --- | --- | --- |
| `HOME=''` | `""` | `""`（Node 在 POSIX 上先看 `$HOME`，定义了就用它） |
| `HOME` 未设置 | `undefined` | `/Users/totota`（回落到账户记录） |

Windows 上 Node 文档写明 `os.homedir()` 取 `USERPROFILE` —— 也就是打包应用实际有那个变量。

## 二 修法

1. 默认值 `process.env.HOME ?? ''` → `homedir()`（`node:os`），注释写清为什么不用 `$HOME`。
2. 新增**具名 fail-closed**：`needles.length === 0` 时抛出
   `Support bundle aborted: no home directory or user name to redact, so the read-back check would have nothing to look for.`
   —— 与「仍带泄漏的包」一样拒绝产出，而不是悄悄把一个「没查也通过」的包发出去。
3. `SupportBundleInput.homeDir` 的文档注释同步为 `os.homedir()`。

## 三 门禁（本机现取）

| 门 | 读数 |
| --- | --- |
| `npx vitest run src/main/diagnostics/support-bundle.test.ts src/main/diagnostics/support-bundle-ipc.test.ts` | **2 files / 33 passed**（原 31，本节加 2 例） |
| `npx vitest run src/main/diagnostics` | **27 files / 233 passed** |
| `eslint --no-cache` / `prettier --check`（两个改动文件） | 0 problem / 全过 |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json` | **EXIT=0** |
| `npx tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher 可解析、新增文件 lint 0 problem） |

新增两例：

1. `defaults the scrub root to the account home when the app has no $HOME` —— 删掉 `process.env.HOME`、不传 `homeDir`/`userName`，
   日志里写账户家目录路径，断言 `redactions ≥ 1` 且解包后的日志不含家目录。
2. `refuses to write a bundle whose read-back check would have nothing to look for` —— `homeDir: ''` / `userName: ''`
   必须抛（`/nothing to look for/`）且**不留产物文件**。

## 四 变异自证（三次，均已还原）

| 变异 | 结果 |
| --- | --- |
| ① 默认值改回 `process.env.HOME ?? ''` | 1 failed（命中新加的 fail-closed） |
| ② 默认值与 fail-closed 都去掉（= 原实现） | **2 failed**：`expected 0 to be greater than or equal to 1`（`redactions: 0`）与 `promise resolved "{ … }" instead of rejecting`（四千字节的包照发） |
| ③ 只去掉 fail-closed | 1 failed |

## 五 边界（具名未办）

- **真机窗口面为零**：支持包导出走 `showSettingsSaveDialog`，要真窗口才能点。本轮内存压力很高
  （空闲页 ≈64 MB、swap 已用 18.4/19.5 GB），**没有**「Windows 真机导出支持包后磁盘内容不含家目录」的读数；
  上面是源码级 + 单测级证明，按「单测不算实机」的口径具名立案，等一次真机导出再补。
- POSIX 上若 `HOME` 被显式设为空串，`os.homedir()` 仍返回空串，此时走新加 fail-closed（拒绝导出）。
  这是刻意的：没有可脱敏的身份就拒绝，而不是产出一个「校验没有可检查项」的包。
