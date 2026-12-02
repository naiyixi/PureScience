# 2026-12-03 · 对 12-02「名义 3.0」审计的现取复核（第一批）

复核对象：`docs/evidence/2026-12-02-nominal-3.0-audit.md`（下称「底稿」）。
判据与底稿同一条：**可运行的实现符号 + 实机读数**；本轮只回答「底稿那一格说的是不是事实」。

> 范围限制（先写明）：本轮**只复核 7 格**——N13 / N14 / N15 / N17 / N18 / N19 / N27，外加合计行的算术。
> 其余 27 格沿用底稿判定，**没有**经本轮重验。所以下面那张「合计」是「底稿表内的数 + 本轮翻转」的结果，
> 不是一次全量重审。下一次要动对外口径时，应把剩余 27 格一并核过。

## 一 复核结论（逐格，命令可复跑）

| 项 | 底稿 | 12-03 现取 | 依据（现取） |
| --- | --- | --- | --- |
| N13 导入侧强制校验 | ❌ 无符号 | **⚠️ 强校验在，缺「以未验证姿态导入」选项** | `src/main/session-package/import.ts:172` 调 `summarizeSignature(verifySessionPackageFiles(entries))`；`import-session.ts:132` 签名 `invalid` ⇒ 直接 `ok:false, reason:'manifest-invalid'`；`unsigned` 放行进记录。全仓 grep `importAnyway` / `proceedUnverified` 零命中 ⇒ 计划里那句「可选以未验证姿态导入」尚未实现。 |
| N14 审计一页纸 | ❌ 无符号 | **✅** | `src/main/session-package/import-evidence.ts`（提交 `9602ccbd3`，「审计一页纸 —— 报告的最后一段写它不声称什么」），与 `import-evidence.test.ts` 同笔。 |
| N15 公钥与校验器公开用法 | ❌ 无第三方可复跑文档 | **✅** | `docs/verifying-a-record.md`（`0cf8f44fb`，写给收件人的一页：两条命令、退出码语义、公钥指纹怎么比）+ `scripts/verify-session-package.mjs`（零依赖，`14e048a50` 起签名范围覆盖整份清单）。 |
| N17 环境 lock 导出/还原 | ⚠️ 只有界面文案 | **⚠️ 导出与「可还原判定」在，还原执行未见** | `src/shared/environment-lock.ts`：`buildEnvironmentLock` / `assessLockRestorability` / `serializeEnvironmentLock` / `environmentLockFilename`；`reproducibility-service.ts` 已在用 `buildEnvironmentLock`。grep `restoreEnvironmentLock` / `planEnvironmentRestore` **零命中** ⇒ 「还原」这一半仍是缺口，底稿「只有 i18n」也不准确。 |
| N18 R1 判定器 | ❌ 无符号 | **✅（代码与用例）** | `src/shared/reproduction-grade.ts` 的 `gradeReproduction` / `gradeFactsFromReport`，调用点在 `src/main/artifacts/reproducibility-service.ts` 的 `gradeFactsFromReport(...)`；同目录 `reproducibility-service.test.ts`。 |
| N19 输出比较器 | ❌ 无符号 | **✅（代码与用例）** | `src/shared/reproduction-comparator.ts` 的 `compareNumericOutput` / `compareTextOutput`，被 `reproducibility-service.ts` 用于 `DeclaredOutputComparison`。 |
| N27 Notebook 内存准入 | ✅ `runtime-binding.ts` | **❌ 误判：该文件里没有内存准入** | `runtime-binding.ts` 的 `AdmissionGate` / `writeAdmissionGate` 是**写入/拆除**的准入（`globalWriteGate` / `sessionWriteGates`），与内存无关。notebook 运行路径 grep `freemem` / `totalmem` / `MEMORY_PRESSURE` / 内存阈值 全部零命中（唯一的「memory pressure」是 `interpreter-probe-memo.ts` 注释里描述负载）。既没有阈值判定，也没有「要求确认」的界面路径。 |

## 二 合计行的算术

底稿正文写「完成 12 项（N2–N12、N16、N26、N27 之中可验证者）… 未做 19 项」，但底稿**自己的表**逐项数是
✅ 14 / ⚠️ 3 / ❌ 17（合计 34）。两个数都对不上，且都没有包含本轮的五处翻转。

现取（在底稿表的基础上、加上本轮复核）：

| 判定 | 底稿表 | 12-03 现取 | 变化 |
| --- | --- | --- | --- |
| ✅ 完成 | 14 | **17** | N14 / N15 / N18 / N19 由 ❌ 翻 ✅ |
| ⚠️ 部分 | 3 | **4** | N13 由 ❌ 翻 ⚠️ |
| ❌ 未做 | 17 | **13** | 上述五格移出；N27 由 ✅ 翻 ❌ |
| 合计 | 34 | 34 | — |

即：**名义 3.0 的可用面比底稿写的宽**（W2 的四格、W3 的三格都有实现），而底稿唯一一处「把没有写成有」的是
N27 —— 内存压力准入不存在。对外口径因此要改两处：不要再说 W2/W3 的校验、审计一页纸、环境 lock、R1 判定、
输出比较器「没做」；也不要把 N27 算进已完成。

## 三 复跑命令

```bash
# N13 强校验与「未验证导入」选项
git grep -n "verifySessionPackageFiles" -- src/main/session-package
git grep -n "importAnyway\|proceedUnverified" -- src || echo 'no such option'

# N14 / N15
git log --oneline -1 -- src/main/session-package/import-evidence.ts
git show --stat 0cf8f44fb | head -8

# N17 导出 / 可还原判定 / 还原
git grep -n "buildEnvironmentLock\|assessLockRestorability" -- src
git grep -n "restoreEnvironmentLock\|planEnvironmentRestore" -- src || echo 'no restore path'

# N18 / N19
git grep -n "gradeReproduction\|compareNumericOutput\|compareTextOutput" -- src/shared src/main/artifacts

# N27（应当零命中）
git grep -n "freemem\|totalmem\|MEMORY_PRESSURE" -- src/main/notebook
```

## 四 边界（不许读成更强）

1. 「有符号 + 有用例」不等于「有实机读数」。N14 / N18 / N19 本轮取到的是**实现与用例**，没有在真窗口里点过一次；
   底稿的 ✅ 标准写着「实现符号 + 实机读数」，所以这三格严格说只能算**实现成立、读数未取**。
2. N17 的「还原」缺口是我按 grep 判的：没有 `restore*` 符号。若还原走的是另一条命名（如直接调 `provisioner`），
   这条结论会变，需要一次真机还原才能定。
3. N13 的结论依赖「选项」这个词：现在的行为是**硬拒**伪造签名 + 放行未签名老包并记录。计划要求的是
   「验签失败仍可选以未验证姿态导入」，两者不是一回事，因此记 ⚠️ 而不是 ✅。
4. 剩余 27 格未复核（见文首），不许把本文的合计当成全量重审的结论。
