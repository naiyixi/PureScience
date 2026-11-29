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

<!-- LANE_READINGS -->
