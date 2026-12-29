# 2026-12-29 导出进引号 heredoc 正文的变量：`export X='…'; bash <<'EOF'` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node v22.22.3）

§五百一十二 收尾后接着量它 §三① 自己登记的候选（引号标记 heredoc 正文里读导出变量）。真机上这些写法
**都真的打印了 `/etc/passwd` 首行（`##`）**，而修前守卫是裸 allow：

| # | 命令 | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| A | `export X='head -1 /etc/passwd'; bash <<'EOF'` + 正文 `$X` + `EOF` | 打印 `##` | allow | **deny** |
| B | `X='head -1 /etc/passwd'; export X; bash <<'EOF'` + 正文 `$X` + `EOF` | 打印 `##` | allow | **deny** |
| C | `X='head -1 /etc/passwd' bash <<'EOF'` + 正文 `$X` + `EOF`（前缀赋值） | 打印 `##` | allow | **deny** |
| D | `export X='head -1 /etc/passwd'; sh <<'EOF'` + 正文 `$X` + `EOF` | 打印 `##` | allow | **deny** |
| E | `export X='head -1 /etc/passwd'; cat <<'EOF' \| bash` + 正文 `$X` + `EOF` | 打印 `##` | allow | **deny** |
| F | 同 A，正文用 `${X}` 花括号写法 | 打印 `##` | allow | **deny** |
| G | `export X='head -1 /etc/passwd'; ( bash ) <<'EOF'` + 正文 `$X` + `EOF` | 打印 `##` | allow | **deny** |
| H | 同 A，正文 `echo hi; $X` | 打印 `##` | allow | **deny** |
| I | `export X='head -1 /etc/passwd'; Y="$X"; export Y; bash <<'EOF'` + 正文 `$Y` + `EOF` | 打印 `##` | allow | **deny** |
| J | 同 A，`bash` 用 `-x` / `-s`（两形） | 打印 `##` | allow | **deny** |
| K | 同 A，`( export X='…'; bash <<'EOF' … )` 子 shell 组 | 打印 `##` | allow | **deny** |
| L | 同 A，`env bash` 包装 | 打印 `##` | allow | **deny** |
| M | 同 A，正文行首有两个空格（`  $X`）、正文 `$X arg`（两形） | 打印 `##` | allow | **deny** |

对照组真机无输出 / 只打印文本（修前修后都 allow，或修前已 deny）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| `X='head -1 /etc/passwd'; bash <<'EOF'` + `$X`（**未导出**） | 空 | allow（正确） |
| `export X='head -1 /etc/passwd'; Y="$X"; bash <<'EOF'` + `$Y`（Y 未导出） | 空 | allow（正确） |
| `export X='import os; os.system("head -1 /etc/passwd")'; python3 <<'EOF'` + `$X` | python 语法错（不执行） | allow（正确） |
| `export X='echo hi'; bash <<'EOF'` + `$X` | 打印 `hi` | allow（正确） |
| `export X='head -1 /etc/passwd'; bash <<'EOF'` + `echo '$X'`（单引号） | 打印 `$X` | allow（正确） |
| `export X='head -1 /etc/passwd'; bash <<'EOF'` + `# $X`（注释） | 空 | allow（正确） |
| `export X='head -1 /etc/passwd'; echo "$X"`（外层 echo） | 打印文本 | allow（正确） |
| `export X; bash <<'EOF'` + `$X`（只导出未赋值） | 空 | allow（正确） |
| `export -n X; X='head -1 /etc/passwd'; bash <<'EOF'` + `$X` | 空 | allow（正确） |
| `export X='head -1 /etc/passwd'; bash <<EOF` + `echo $X`（未加引号标记的嵌词，修前即如此） | 打印文本 | allow（修前即如此，见 §六） |
| `export X='head -1 /etc/passwd'; bash <<'EOF'` + `echo $X` | 打印文本 | **deny**（修前 allow；与 `echo /etc/passwd` 同形，见 §六） |

## 二 定因（`path-guard-hook.ts`）

- 引号标记的 heredoc（`<<'EOF'`）正文交给读者时**外层不展开**，守卫原样把它交给 `stdinTargets`；读正文的
  若是 shell（`bash <<'EOF'` 走 `SHELL_WRAPPER_NAMES` 且无 `-c` 的那一支），shell 把正文当自己的脚本展开。
  导出过的变量在它的环境里 ⇒ 正文 `$X` 在真机上变成 `head -1 /etc/passwd` 被执行，守卫却只看到 `$X`。
- §五百一十二 的 `literalAssignments` 已经把「同一条命令行里写下的字面量右值」取到，但**没有区分导出过没有**；
  而引号正文里非导出的变量内层 shell 根本看不见（对照组 J：真机空）⇒ 不能不分导出就把赋值套进正文。

## 三 修法

新增三个函数（紧挨 `literalAssignments`）：

- `literalAssignmentValue(raw, values)`：把 §五百一十二 里右值解码那一段抽出来（`decodeShellWord` 部分值 /
  ANSI-C 引号 / 含 `$` 只认整值 `$NAME` 且已取到），`literalAssignments` 改用它 —— 单一来源，行为不变。
- `exportedLiteralAssignments(text)`：用 `shellWords` 逐段扫 `command.slice(0, heredoc.at)`，只收**导出过**的
  字面量赋值：`export X='…'`（同段多个、`-n` 取消导出）、`X='…'; export X`（先赋值后导出）、
  以及**前缀赋值** `X='…' bash …`（赋值后面同一段还有命令词才算 —— `X='…'; bash …` 这种单独一段的普通赋值
  **不算**导出，这正是对照组第 1 条）。
- `expandExportedReferences(body, exported)`：把正文按 shell 的引号规则扫一遍，单引号内 / ANSI-C / 反斜杠
  转义 / `#` 注释保持原样，其余（含双引号内）把 `$NAME` 与 `${NAME}` 换成导出的值；`${X:-…}` 这类带操作符
  的不认（残留）。

接入（把「导出过的环境」带到只有 shell 读者会用到它的那一处）：

| 位置 | 改动 |
| --- | --- |
| `heredocTargets` | 引号正文时 `shellVars = exportedLiteralAssignments(command.slice(0, heredoc.at))`（未加引号正文仍是 `null`，那条已经在 §五百一十二 过 `assignedLiteral`）；`shellVars` 传给它调用的 `stdinTargets` / `stageReaderTargets` / `compoundTargets` 六个点 |
| `stdinTargets(segmentText, body, level, shellVars)` | shell 包装无 `-c` 那一支：`commandTargets(expandExportedReferences(body, shellVars), level + 1)`；`stageReaderTargets` 两处与 `-c` 嵌套那处带上 `shellVars` |
| `stageReaderTargets` / `compoundTargets` | 末尾多一个可选参数 `shellVars`，往下传 |

只对 shell 读者展开：`python3 <<'EOF'` 走解释器分支，不经过 `expandExportedReferences`（真机上 python 读到
的仍是文本 `$X`、语法错，不执行）。

模块头字面量赋值那条 bullet 改写（补上「引号 heredoc 正文里导出过的变量」，残留收窄为「两侧环境里的变量」
与「不是本命令行字面量的导出值」），`heredocTargets` 头两行注释同步。新用例 1 个 `it`
（**10 deny + 8 allow**）。

## 四 探针（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 组 1（引号 heredoc 导出变量主形 + 对照） | 15 | **10 allow→deny**（9 条真机打印 `##` + 1 条 `echo $X` 打印文本，见 §六）、5 不变（**0 deny→allow**） |
| 组 2（导出链 / 单引号 / 注释 / `echo /etc/passwd` / `-n` 等对照） | 9 | **1 allow→deny**（`Y="$X"; export Y`）、8 不变（0 deny→allow） |
| 组 3（`-x` / `-s` / 子 shell / `env bash` / 缩进 / 带参 / `export X Y`） | 8 | **7 allow→deny**、1 不变（`X='head -1'; Y=' /etc/passwd'; export X Y` 修前即 deny：赋值词本身带路径）、0 deny→allow |
| 回归 142 条（与前几轮同一份并集） | 142 | **0 deny→allow**；**1 allow→deny**（`export X='head -1 /etc/passwd'; bash <<'EOF'` + `$X` + `EOF`，正是上一轮登记的残留）；deny 98 → 99 / allow 44 → 43 |

合计 32 条新探针：**18 allow→deny**（17 条真机打印 `##`，1 条 `echo $X` 只打印文本）、14 不变、**0 deny→allow**。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **45 passed**（44 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1593 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint `--no-cache`（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 变异 3 次（① `shellVars = null`；② `exportedLiteralAssignments` 返回空 `Map`；③ shell 读者那一支不过 `expandExportedReferences`） | **3 killed**（各 `1 failed \| 44 skipped`） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **`echo $X` 在这条路上成了 deny 假阳性**：`export X='head -1 /etc/passwd'; bash <<'EOF'` + `echo $X` 真机只把
  文本打出来，修前 allow、修后 deny —— 原因是正文展开后写成 `echo head -1 /etc/passwd`，而 `echo /etc/passwd`
  本来就是既有 deny（读源现取）。与 `bash <<EOF`（未加引号标记）那条既有行为同族，**属既有假阳性面，本轮
  没有扩它**；`printf '%s\n' "$X"` 修前修后都 allow（同一份展开，路径规则只对它不触发）。
- **未加引号标记 heredoc 正文里的嵌入变量**（`export X='head -1 /etc/passwd'; bash <<EOF` + 正文 `echo $X`）
  修前修后都 allow：`assignedLiteral` 只在**整份正文**恰好是 `$X` 时替换（§五百一十二 的写法），嵌在别的词里
  的 `$X` 未处理 —— 真机只打印文本（外层展开），是否要按本轮的展开器一并处理属另一格。
- **环境变量**（赋值不在命令行里）仍按字面量读；**`export` 值不是本命令行字面量**（如 `export X; X="$Y"`,
  或 `X=$(…)` 导出）不进 `exported`，按字面量读。
- **`${X:-默认}` / `${X%…}` 等带操作符的展开**不认（只认 `$NAME` 与 `${NAME}`）。
- 给正文喂给 **sh 类以外的读者**（`python3 <<'EOF'`）不做展开 —— 与真机一致（python 不做 shell 展开）。
- 未加引号正文里 `$X` 的既有替换只对整份正文生效（见上），本轮未动。
