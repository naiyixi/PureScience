# Windows 安装验证：升级段的两个输入从哪来（根因与修复）

> 关联 issue：#72。车道：`Windows Install Verify`（`.github/workflows/windows-install-verify.yml`
> + `scripts/verify/windows-install-verify.ps1`）。本文只记这一件事：**升级段的两端是同一份文件**。

## 一 现象（实读，不推断）

`Windows Install Verify` 在 `98e2ea2fd` 上红，第 5 步 `upgrade-changes-version`：

```
== 1/8 安装 D:\a\_temp\setups\zerolink-purescience-2.33.12-nightly.g4533bd4-win-x64-setup.exe
== 5/8 升级到 D:\a\_temp\setups\zerolink-purescience-2.33.12-nightly.g4533bd4-win-x64-setup.exe
✗ upgrade-changes-version
```

同一条 run（`46258764159`）的解析步骤自己写下了两端：

```
resolved from the repository: nightly -> v2.33.12
```

## 二 根因（两处，缺一处都不会红）

1. **版本解析把滚动预发布当成了版本。** `gh api repos/.../releases?per_page=10` 的第一条是
   `nightly`（滚动预发布，每次指向最近一次主干构建），旧实现只过滤 `draft`，于是「新版」= `nightly`。
2. **产物按子串匹配。** 旧实现用 `Get-ChildItem -Filter "*2.33.12*-win-x64-setup.exe"` 挑包；
   而 nightly 的产物名 `...-2.33.12-nightly.g4533bd4-win-x64-setup.exe` 里同样含着 `2.33.12`，
   且 `-` 排在 `w` 之前 ⇒ 排序后它先被选中。于是「旧版」也拿到了 nightly 那个包。

两处叠起来：装的和升级到的是同一个文件，版本不变是必然结果 —— 这一步在当时那组输入下**无法通过**。

## 三 修法（选择逻辑与断言一起改）

| 位置 | 改动 |
| --- | --- |
| `scripts/verify/windows-install-drill.mjs`（新） | 选择逻辑从 workflow 的 pwsh 里搬出来，本机可跑单测。`resolveDrillVersions` 只认**已发布、非草稿、非预发布**的 tag（并显式排除 `nightly`）；`pickSetupForVersion` 按结尾 `-<版本>-win-x64-setup.exe` **逐字锚定**，并拒绝歧义目录。 |
| `.github/workflows/windows-install-verify.yml` | 两个步骤改为调用上面的脚本（`resolve` / `pick`），并检查 `$LASTEXITCODE`。 |
| `scripts/verify/windows-install-verify.ps1` | 演练开始时比对两个安装包的 sha256：**同一份字节 ⇒ 升级段按跳过具名落档**（`upgrade-skipped.json` + `upgrade-changes-version-skipped` / `upgrade-keeps-runtimes-skipped`，`skipped = $true`），不判红；**两份不同字节却报同一版本 ⇒ 仍判红**（`upgrade-changes-version` 保留，detail 里带两个 sha256）。 |

判据只有一条线：**判红留给真实回归，输入问题具名跳过**。跳过不会掩盖回归，因为只有「字节相同」才跳过。

## 四 读数

### 4.1 选择逻辑（本机，可复跑）

```
npx vitest run scripts/verify/windows-install-drill.test.ts
```

- `Test Files 1 passed (1)` / `Tests 14 passed (14)`。
- 关键两条：`resolveDrillVersions` 在 `nightly(v2.33.12) / v2.33.12 / v2.33.11` 里选出
  `v2.33.11 → v2.33.12`；`pickSetupForVersion([nightly 包], 'v2.33.12')` 返回 `null`
  （旧实现的子串匹配会挑中它，这正是那次红的形状）。
- 同批跑的 `scripts/verify` + `scripts/ci`：`Test Files 25 passed` / `Tests 327 passed`。

### 4.2 真机车道：两个不同版本时升级段是通的（修复前的代码即可证明）

派发 `windows-install-verify.yml`，两端显式给 `v2.33.11 → v2.33.12`（commit `a84e085f0`）：

- run `46266616922`：**success**（整条 8 步）。
- 日志：`pinned by input: v2.33.11 -> v2.33.12` → `== 5/8 升级到 ...\zerolink-purescience-2.33.12-win-x64-setup.exe`
  → `✓ upgrade-changes-version` → `✓ upgrade-keeps-runtimes`。

即：升级断言本身没坏，坏的是默认路径下两端的解析。

### 4.3 真机车道：默认路径（修复后）

修复落在 `c88895091`（选择逻辑 + ps1 跳过）与 `3c55017b1`（把 resolve 挪到 checkout 之后）。
第一次派发（`46269110361`，`c88895091`）在 11 秒内 `MODULE_NOT_FOUND` 退出 —— 那个步骤原本排在
checkout 之前、只需要 `gh`，改成跑仓里的脚本后必须先 checkout；第二笔把它挪到 checkout + setup-node 之后。

**默认路径（无输入，两端由仓库解析）—— run `46269262472`：success**

```
[windows-install-drill] repository: v2.33.11 -> v2.33.12 (eligible: v2.33.12, v2.33.11, …；无 nightly)
old  = D:\a\_temp\setups\zerolink-purescience-2.33.11-win-x64-setup.exe
new  = D:\a\_temp\setups\zerolink-purescience-2.33.12-win-x64-setup.exe
== 5/8 升级到 …\zerolink-purescience-2.33.12-win-x64-setup.exe
✓ upgrade-changes-version
✓ upgrade-keeps-runtimes
✓ upgrade-names-a-deleted-runtime
✓ rollback-restores-the-previous-install
✓ healthy-update-is-left-alone
```

**只给同一版本（`v2.33.12 → v2.33.12`）—— run `46269276674`：success（具名跳过，不判红）**

```
[windows-install-drill] input: v2.33.12 -> v2.33.12
old  = …\zerolink-purescience-2.33.12-win-x64-setup.exe
new  = …\zerolink-purescience-2.33.12-win-x64-setup.exe
SKIPPED: 新旧两个安装包是同一份字节 (sha256 48759360CDD44CA6741E47A33A457491F91AC7C49CB85900B6F3507FB32DEA39) —— 没有可升级的旧版，升级段的版本断言按跳过记录
  ↳ D:\a\_temp\ps-winverify\evidence\upgrade-skipped.json
== 5/8 升级到 …
✓ upgrade-changes-version-skipped
```

那个 sha256 与 `RELEASE-CERTIFICATION.json` 里 `windows-x64` 的 `zerolink-purescience-2.33.12-win-x64-setup.exe`
逐字相同（`48759360…2dea39`）—— 车道拿到的确实是被认证的那一份产物。

该 run 上传的 `windows-install-evidence` 附件（现取，非转述）：

```
upgrade-skipped: {"reason": "新旧两个安装包是同一份字节，无旧版可升",
                  "sha256": "48759360CDD44CA6741E47A33A457491F91AC7C49CB85900B6F3507FB32DEA39",
                  "note": "未做升级步骤，未声明通过"}
report.installerPair.identical: True
steps: OK installed-launcher-exists / reads-readiness-and-runtimes / broken-runtime-is-detected /
       repair-restores-runtimes
       SKIP upgrade-changes-version-skipped / upgrade-keeps-runtimes-skipped
       OK upgrade-names-a-deleted-runtime / rollback-restores-the-previous-install /
          healthy-update-is-left-alone
report.failure: None
```

即：断言数量没有变少 —— 两条 delta 判据被显式标成跳过，其余六条照旧真跑。

### 4.4 连续三次默认路径（验收判据：不再出现「同版本对比」）

同一提交 `3c55017b1` 上，连续三次**无输入**派发，两端的解析与第 5 步结论完全一致：

| run | 解析 | 第 5 步 | 整条 |
| --- | --- | --- | --- |
| `46269262472` | `v2.33.11 -> v2.33.12`（无 nightly） | `✓ upgrade-changes-version` / `✓ upgrade-keeps-runtimes` | success |
| `46270126313` | `v2.33.11 -> v2.33.12` | `✓ upgrade-changes-version` / `✓ upgrade-keeps-runtimes` | success |
| `46270139349` | `v2.33.11 -> v2.33.12` | `✓ upgrade-changes-version` / `✓ upgrade-keeps-runtimes` / `✓ rollback-restores-the-previous-install` | success |

加上 4.3 的「同一份字节 ⇒ 具名跳过」（`46269276674`，success）与 4.2 的显式两端（`46266616922`，success），
issue #72 的三条验收各有一条真机读数。


