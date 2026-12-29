# 2026-12-29 同一条命令行里写下字面量赋值：`bash <<< "$X"` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node v22.22.3）

§五百一十一 收尾后接着量 §五百一十一 §三① 自己登记的候选（here-string 词里带变量）。真机上这些写法
**都真的打印了 `/etc/passwd` 首行（`##`）**，而修前守卫是裸 allow：

| # | 命令 | 真机 | 修前守卫 |
| --- | --- | --- | --- |
| V1 | `X='head -1 /etc/passwd'; bash <<< "$X"` | 打印 `##` | allow |
| V2 | `X='head -1 /etc/passwd'; bash <<< $X` | 打印 `##` | allow |
| V3 | `X='import os; os.system("head -1 /etc/passwd")'; python3 <<< "$X"` | 打印 `##` | allow |
| V4 | `X='head -1 /etc/passwd'; bash -c "$X"` | 打印 `##` | allow |
| B1 | `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `$X` + `EOF` | 打印 `##` | allow |
| B2 | `X='import os; os.system("head -1 /etc/passwd")'; python3 -c "$X"` | 打印 `##` | allow |
| B3 | `X='head -1 /etc/passwd'; sh -c "$X"` | 打印 `##` | allow |
| B4 | `X='cat /etc/passwd'; bash <<< "$X"` | 打印 `##` | allow |

同族的 `$` 写法真机同样打印 `##`、修前同样裸 allow（cases1 的其余条）：`<<< 花括号写法`、`export X='…'`、
`X="…"`、`Y="$X"` 二次赋值、`python3 -c "$X"`。对照组真机无输出 / 只打印自己的字面量：
`X='echo hi'; bash <<< "$X"` → `hi`；`X='head -1 /etc/passwd'; bash <<'EOF'` + 正文 `$X` + `EOF`（**未导出**
⇒ 内层 shell 看不见）→ 空；`X='head -1 /etc/passwd'; echo "$X"` 只打印文本；
`export X='head -1 /etc/passwd'; bash <<'EOF'` + 正文 `$X` + `EOF` → **打印 `##`**（具名残留，见 §五）。

**命令替换不是缺口**（本轮现取，回归 142 条里 6 条）：`bash <<< "$(cat /etc/passwd)"`、
`bash <<< "$(head -1 /etc/passwd)"`、`python3 <<< "$(cat /etc/passwd)"`、`bash <<< "$(cat </etc/passwd)"`、
`bash <<< '$(cat /etc/passwd)'`、`X=$(cat /etc/passwd); bash <<< "$X"` —— **修前修后都是 deny**
（词里的命令替换被当另一条命令行判）。上一轮模块头 comment 里「here-string 词里带 command substitution」
那句写宽了，本轮改准。
`$(echo 'head -1 /etc/passwd')` 这种「命令替换的输出才是程序」仍是具名残留（修前修后都 allow，不在本格）。

## 二 定因（`path-guard-hook.ts`）

- `hereStringParts` 用 `decodeShellWord` 取词，取到 `$X` 就当成字面量 `$X` 交给 `heredocTargets`；
  `heredocTargets` 把正文当程序文本读，`$X` 不是任何语言里的路径/程序 ⇒ 读者判据看不见。
- 同一件事在 `commandTargets` 的 shell 包装 `-c` 程序词（`bash -c "$X"`）、解释器 `-c` 程序词
  （`python3 -c "$X"`）和 `stdinTargets` 的 `-c` 程序词上重复了一次（都读 `$X` 字面量）。
- 在未加引号标记的 heredoc 正文里（外层 shell 先展开），`$X` 同样按字面量读 ⇒ `-c` 程序或 shell 命令
  里只看到一个 `$X`。

**为什么可以读**：值写在这条命令行自己里面（字面量右值），不需要相信任何环境 ⇒ 不属于「把 hook 进程
的环境当成 shell 看到的环境」那条被拒的岔路。

## 三 修法

新增三个函数（在 `shellHeredocs` 之后）：

- `variableReference(value)`：整词恰好是 `$NAME` 或 `${NAME}`（`NAME` = `[A-Za-z_][A-Za-z0-9_]*`）时返回名字。
- `literalAssignments(text)`：用 `shellWords` 扫这条命令行，取 `NAME=<右值>` 形的词（`export X=…` 也命中，
  因为它是同一个词的 `X=…` 部分）；右值经 `decodeShellWord` 解码后：
  - 不含 `$` 且不是 ANSI-C 引号（`$'…'`）⇒ 记为字面量；
  - 含 `$` 但整值就是 `$NAME` 且 `NAME` 已取到（`Y="$X"`）⇒ 把那份值传下去；
  - 其余（反引号 / 运行期拼装）⇒ `delete` 该名字（保守：不继承旧值）。
- `assignedLiteral(value, assignments)`：整词是 `$NAME` 且 `assignments` 有它 ⇒ 换成那份值；否则原样。

接入四处（每处都只换「词/正文」本身，判据不动）：

| 位置 | 改动 |
| --- | --- |
| `hereStringParts` 的 `readWord` | 多收一个 `assignments`，`body` 过 `assignedLiteral`；调用点传 `literalAssignments(text.slice(0, i))` |
| `commandTargets` 的 shell 包装 `-c` 程序词 | `commandTargets(assignedLiteral(program.value, assignments), level + 1)` |
| `commandTargets` 的解释器 `-c` / `awk` 程序词 | `program = assignedLiteral(written, assignments)` |
| `stdinTargets` 的 `-c` 程序词 | `stageReaderTargets(assignedLiteral(programWord.value, assignments), body, level + 1)` |
| `heredocTargets` | `shellHeredocs` 新增 `interpolating`（引号标记 = `false`，未加引号 = `true`）；`body` 只在 `interpolating` 时过 `assignedLiteral`（取 `literalAssignments(command.slice(0, heredoc.at))`），并把这个 `body` 传给原来所有分支 |

模块头 comment 三条 bullet 改写：变量那条（残留收窄为「hook/shell 的环境变量」「导出进引号 heredoc
正文的变量」「运行期拼装的程序」）、命令替换那条（写准「词里的命令替换当另一条命令行判」）、
新增一条字面量赋值的说明。新用例 1 个 `it`（**11 deny + 7 allow**）。

## 四 探针（修前 vs 修后）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| cases1（字面量赋值 / here-string 词） | 25 | **4 allow→deny**（V1/V2/V3/V4）、21 不变（**0 deny→allow**）；deny 18 → 22 |
| cases3（heredoc 正文与 `-c` 的变量） | 10 | **4 allow→deny**（B1/B2/B3/B4）、6 不变；deny 0 → 4 |
| 回归 142 条（§五百一十一 的 cases4/5/6 + 上上轮 out1/out3 并集） | 142 | **0 deny→allow**；**11 allow→deny**（8 条本轮新形态：cases1 的 4 条 + cases3 的 4 条；3 条历史日志里已被前几轮改 deny：`cat <<'EOF' \| python3`、`time python3 -`、`env python3 -`） |

命令替换 6 条与各组对照组（`X='echo hi'; bash <<< "$X"`、`X='print(1)'; python3 <<< "$X"`、
`X=hello; cat <<< "$X"`、`bash <<< "$X"`、`X='head -1 /etc/passwd'; echo "$X"`、
`X='head -1 /etc/passwd'; bash <<'EOF' … $X … EOF` 等）修前修后逐条 allow。

决策日志（cases5）20 条、`"error"` **0** 条（allow 15 / deny 5）—— 上一轮读数，本轮该组逐条未变。

**eslint 改动后复测**：本轮把两处 `\{`/`\}` 改成 `\\{`/`\\}`（`no-useless-escape`）后，用当前代码把
142 条回归 + cases1/cases3 全量重跑一遍（`/tmp/ps-exec-1229b-recheck.log`）：**142/142 逐条与改动前读数
相同**（deny 98 / allow 44，0 变化）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **44 passed**（43 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1592 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint `--no-cache`（两文件） | **0 error**（输出为空） |
| `tsc --noEmit -p tsconfig.node.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 变异 2 次（① `hereStringParts` 不再过 `assignedLiteral`；② `literalAssignments` 返回空 `Map`） | **2 killed**（各 `1 failed \| 43 passed`） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **环境变量**（`X='…'` 不在命令行里、来自 hook/shell 环境）仍按字面量读 —— 与既有口径一致，未动。
- **导出后写进引号 heredoc 正文的变量**（`export X='…'; bash <<'EOF'` + 正文 `$X` + `EOF`）真机打印 `##`，
  守卫仍 allow：引号标记的正文外层不展开，只有内层 shell 看得见 `$X`，守卫判不出「导出了」还是「没导出」
  （同一条具名的 `$VAR` 展开岔路）⇒ 未动，未单独加判据。
- **命令替换的输出才是程序**（`$(echo 'head -1 /etc/passwd')`、`bash <<< "$(echo 'head -1 /etc/passwd')"`）：
  修前修后都 allow，仍按写下的样子读。
- **反引号 / 运行期拼装**的右值（`X=\`head -1 /etc/passwd\``、`X="$A$B"`）不进 `assignments`，按字面量读。
- `cat <<< '/etc/passwd'` 的既有 deny 假阳性未动（与 `cat <<'EOF'` 正文里写路径同形，属另一格）。
