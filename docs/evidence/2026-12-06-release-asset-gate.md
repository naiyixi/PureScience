# 2026-12-06 · 稳定版发布也按清单核一遍（发布后门禁，Release 车道）

## 1. 结论一句话

稳定版 `Release` 的 `publish` 现在和 nightly 走同一条判据：上传是 best-effort，判据是上传之后拿
`SHA256SUMS.txt`、认证记录、`version.json` 与五个 feed 逐件核对页面 —— 缺的从发布用的同一目录有界重传，
仍缺则具名红。真页现取 **17/17**。

## 2. 为什么（不是「补一个检查」）

上一轮在 nightly 上量到的形状（run `47551863483`，2026-12-05）：`softprops/action-gh-release` 把整批
文件**并行**上传，整批只报一个错 —— 日志里 `##[error]other side closed`，九个上传里有八个
`✅ Uploaded`，而 `SHA256SUMS.txt` 点名的 `…_amd64.deb` 谁都下不到。

稳定版 `publish` 用的是**同一个 action**，而且它比 nightly 多上传 receipt 描述不了的两类文件：

- `version.json` —— 公开下载页读取的清单；
- 五个 feed（`latest.yml` / `latest-linux.yml` / `latest-mac.yml` / `arm64-mac.yml` / `x64-mac.yml`）
  —— electron-updater 发现更新的唯一入口。

这两类一旦在上传里静默丢掉，页面不会少一个「安装包」那么显眼，结果是「装了但永远收不到更新」。
所以 release 模式把它们的名字**显式点名**（`--require-published`）：发布步骤自己把这几行写进上传列表，
缺了就是流水线没产出它承诺的东西，不是门禁过敏。

## 3. 改了什么

| 文件 | 内容 |
| --- | --- |
| `scripts/ci/verify-published-assets.mjs`（`git mv` 自 `verify-nightly-assets.mjs`） | 同一份解析两用：nightly 仍按 receipt；release 模式额外点名 `version.json` + 五个 feed，`*.blockmap` 只在目录里真有它时才要求（未公证的 mac 路径不产出，不能一律要求）。承诺文件既不在目录也不在页面上 ⇒ 具名「从未产出」，不做修复尝试 |
| `.github/workflows/release.yml` | 上传步骤降为 `continue-on-error: true`（它只能尽力而为）；新增 `Verify every published asset against its receipt`（`if: always()`），tag 取 `inputs.release_tag || github.ref_name` —— 手动发布指向已有 tag 时不能核错页 |
| `.github/workflows/nightly.yml` | 只改脚本路径（同一判据，不新写第二份） |
| `scripts/ci/verify-published-assets.test.ts` | 原 11 例保留；新增 4 例：六个承诺文件都要求 / 被丢的 feed 从目录重传 / 从未产出则具名红且不尝试修复 / blockmap 条件要求 |
| `scripts/ci/release-workflow.test.ts`（新） | 3 例钉住：上传不当门禁、核对在其后且 `always()`、tag 取发布目标；门禁要求的每个字面量都必须真的出现在上传列表里（`*-mac.yml` 这类 glob 也算） |

## 4. 读数（本机现取）

### 4.1 真页：v3.1.1，17/17

从真实 Release 页只下小件（两份 receipt + `version.json` + 五个 feed + win 的 blockmap，共 552 KB），
安装包不下；安装包的摘要用**GitHub 自己算的 asset digest** 与 `SHA256SUMS.txt` 逐条比对：

```
$ node scripts/ci/verify-published-assets.mjs --tag v3.1.1 \
    --directory /tmp/ps-rel311 --require-published --no-repair
release assets: 17/17 verified from naiyixi/PureScience@v3.1.1
release assets: 17/17 present and matching
EXIT=0
```

17 件 = 8 个安装包（receipt 摘要 ↔ GitHub digest）+ 2 份 receipt + `version.json` + 5 个 feed + win blockmap
（后 6 件与 blockmap 用本地字节算 sha256 与 GitHub digest 比）。没有一行 `digest not verified`。

### 4.2 门禁自证（变异，各自只红对应那一例）

| 变异 | 结果 |
| --- | --- |
| 承诺文件既不在目录也不在页面时不报（`missingPromised` 置空） | verify 用例 **1 failed / 14 passed** |
| `release.yml` 去掉上传的 `continue-on-error` | release 工作流用例 **1 failed / 2 passed** |
| 两处还原 | **22 passed**（3 文件） |

### 4.3 常规门禁

- `npx vitest run scripts/ci` → **28 files / 325 passed**
- `tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json` → **0 / 0**
- `eslint --no-cache` 四个改动文件 → **0 error 0 warning**
- `scripts/pre-push-checks.sh` → 八段全过

## 5. 边界（这份证据不说明什么）

1. **新核对接线还没在真实稳定版发布里跑过**：下一次发版才是它的第一趟。判据是日志出现
   `release assets: 17/17 present and matching`（件数以那一版的上传列表为准）。
2. **修复路径在稳定版上只有单测**：真页 v3.1.1 是完整的 17/17，没有可修的东西；nightly 的真实缺件修复
   已在上一轮量过（`re-uploaded … (attempt 1)` → 10/10）。
3. **blockmap 是条件要求**：只有 artifacts 目录里真的产出它时才点名（公证后的 mac 路径会丢掉 staple 前的
   blockmap）。因此「某版本该有 mac blockmap 却没有」这类判断仍归 `scripts/verify-release.mjs` 的发布清单复核。
4. 安装包的**字节**没有在本机重算：用的是 GitHub 对自己存储的字节算的 `digest`，与 receipt 逐条比。
   这能抓「名字对、字节被截断」，抓不到「GitHub 的 digest 本身就错」。
5. 这仍然只证明**页面与清单一致**，不证明安装包能装、能升级；那两件事分别由 Windows P0 与
   `macOS Upgrade Smoke` 负责。
