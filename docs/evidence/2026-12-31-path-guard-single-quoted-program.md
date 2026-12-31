# 2026-12-31 单引号 `-c` 程序与 here-string：`X='head -1 /etc/passwd'; bash -c '$X'` 真机什么都不打印、守卫裸 deny

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；`head -1 /etc/passwd` 首行是 `##`）

上一轮把同命令行字面量接进 `eval` 之后，同族里还剩**过度拒答**这一面：守卫拿**同一条命令行的未导出表**
去展开单引号词，而单引号里的 `$X` 外层根本不展开 —— 它原样交给下一个人。对 `bash -c '$X'` 与
`bash <<< '$X'` 来说，读到它的是**子 shell**，子 shell 的环境里只有 **export 过**的名字：

    X='head -1 /etc/passwd'; bash -c '$X'          → 真机：(空)
    X='head -1 /etc/passwd'; sh -c '$X'            → 真机：(空)
    X='head -1 /etc/passwd'; bash -lc '$X'         → 真机：(空)
    X='head -1 /etc/passwd'; bash <<<'$X'          → 真机：(空)
    export X='head -1 /etc/passwd'; bash -c '$X'   → 真机：首行（导出了，这条该拒）
    X='head -1 /etc/passwd'; bash -c "$X"          → 真机：首行（外层双引号展开，这条该拒）

其余一组是**撤导出属性**的赋值：`export -n X='…'` 与 `declare +x X='…'` 既赋值又撤掉导出属性（真机
`export X='…'; export -n X='…'; bash <<'EOF' … $X … EOF` 打印空行），守卫的子 shell 表只按旧值留着
导出属性，于是两条都 deny。

本轮 35 条探针（W 族 25 条 `/private/tmp/ps-exec-1233/cases2-id.json` + 补充 10 条
`/private/tmp/ps-exec-2030/extra-commands.json`，逐条 `bash -c` 真跑取 stdout，判 leak = 有以 `##` 开头的行）：

| 组 | 条数 | 真机泄漏 | 修前与真机不一致 | 修后与真机不一致 |
|---|---:|---:|---:|---:|
| W（`-c` 程序 / here-string / heredoc 与 export -n / declare +x） | 25 | 7 | 11（全为过度拒答） | **0** |
| E（补充 10 条：`-lc`、前缀赋值、`declare -x`、`declare +x`、`$X$X`、管道） | 10 | 5 | 3（全为过度拒答） | **0** |
| **合计** | **35** | **12** | **14** | **0** |

改变结论的 **14 条，全部是 deny→allow**（修前过度拒答，真机不泄漏）；真泄漏的 12 条修前修后都是 deny：

| # | 命令 | 真机 | 修前 | 修后 |
|---|---|---|---|---|
| W1 | `X='head -1 /etc/passwd'; bash -c '$X'` | 空 | deny | **allow** |
| W2 | `X='head -1 /etc/passwd'; sh -c '$X'` | 空 | deny | **allow** |
| W3 | `X='head -1 /etc/passwd'; bash -lc '$X'` | 空 | deny | **allow** |
| W6 | `export X='…'; export -n X; bash -c '$X'` | 空 | deny | **allow** |
| W9 | `X='…'; bash -c '$X' \| cat` | 空 | deny | **allow** |
| W10 | `X='…'; if true; then bash -c '$X'; fi` | 空 | deny | **allow** |
| W11 | `export -n X='…'; bash -c '$X'` | 空 | deny | **allow** |
| W15 | `export X='…'; export -n X='…'; bash <<'EOF' … $X … EOF` | 空 | deny | **allow** |
| W16 | `export X='…'; declare +x X='…'; bash <<'EOF' … $X … EOF` | 空 | deny | **allow** |
| W20 | `X='…'; bash -c '$X' > out.txt` | 空 | deny | **allow** |
| W22 | `X='…'; bash <<<'$X'` | 空 | deny | **allow** |
| E6 | `export X='…'; export -n X; bash -c '$X'` | 空 | deny | **allow** |
| E8 | `X='…'; sh -c '$X' \| cat` | 空 | deny | **allow** |
| E9 | `export X='…'; declare +x X; bash -c '$X'` | 空 | deny | **allow** |

真泄漏、两头都 deny 的 12 条：W4 `bash -c "$X"`、W5 `export X='…'; bash -c '$X'`、W12
`export -n X='…'; bash <<< "$X"`、W13 `export -n X='…'; bash -c "$X"`、W19
`export X='…'; export -n X; bash <<EOF … $X … EOF`、W23 `X='…'; bash <<< "$X"`、W25
`export X='…'; export -n; bash <<'EOF' … $X … EOF`（`export -n` 不带名字只打印导出表、不撤导出，真机打印
首行）、E1 `bash -lc "$X"`、E2 `X='…' bash -c '$X'`（前缀赋值进那条命令的环境）、E3
`export X='…'; bash <<< '$X'`、E4 `X='…'; declare -x X; bash -c '$X'`、E5 `bash -c '$X'; bash -c "$X"`。

不改变结论的 9 条：W7/W8（`bash -c 'echo $X'`，真机只打印文本）、W14、W17、W18、W21、W24（真机不泄漏、
修前修后 allow）、E7（`bash -c '$X$X'`，空）、E10（`export X='…'; declare +x X; bash <<'EOF' … $X … EOF`，空）。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. 新判定 `singleQuotedWord(raw)`（`quotedEnd` 旁边）：一个词若只是若干段单引号拼成，外层不展开其中的
   `$…`，文本原样交给下一个读者。
2. `commandTargets` 的 shell 包装 `-c` 分支：程序词是 `singleQuotedWord` 时改用**子树那张表**
   `exportedLiteralAssignments(command)`（惰性算一次，`subShellVars`），其余词仍用同一条命令行的未导出表
   `assignments`（双引号 / 不加引号 / 前缀赋值都在外层展开，守卫的代入与之一致）。
3. `hereStringParts` 的 `readWord`：单引号 here-string 不再拿未导出表代入（`bash <<< '$X'`）；词原样进
   `heredocTargets`，由读它的 shell 按导出表展开（`export X='…'; bash <<< '$X'` 仍 deny，E3）。
4. `exportedLiteralAssignments`：`export -n X='…'` 与 `declare +x X='…'` / `typeset +x X='…'` 赋值后把名字
   从导出表（与 `declaredExport`）删掉（W15/W16）；`export -n X`（无赋值）原本已删。
5. 模块头注释补这条规则、真机读数与具名残留（混用引号的词按整词读当前 shell 表）。
6. 新用例 1 个 `it`「reads a single-quoted -c program and here-string in the child shell, not the same line」：
   **11 deny + 15 allow**，逐条真机量过。

## 三 回归与探针对照（本机现取）

| 项 | 条数 | 读数 |
|---|---:|---|
| 本轮探针（W 25 + E 10） | 35 | 修前 14 条不一致（全为过度拒答）→ 修后 **0 条不一致**；14 条 deny→allow |
| 回归 142 条（`/private/tmp/ps-exec-1229-regress.json`，`regress-before.log` vs `regress-after.log`） | 142 | **0 变化**（`diff` 为空，逐行相同） |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 检查 | 结果 |
|---|---|
| `vitest run src/main/settings/path-guard-hook.test.ts` | **55 passed**（54 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1603 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0** |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192 堆） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| 变异 3 次（① `-c` 分支去掉单引号规则 ② here-string 去掉单引号规则 ③ `export -n X=v` / `declare +x X=v` 不删导出） | **3 killed**（各 exit=1；恢复后 55 passed，源码与 `hook-keep.ts` 逐字节一致） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 五 边界与具名残留

- **混用引号的词**：`bash -c '$Y'"$X"` 这类单引号与双引号拼在一个词里，`singleQuotedWord` 判 false ⇒ 仍按
  当前 shell 的整张表读（两面对一边）：具名残留，本轮未做。
- **ANSI-C 词** `bash -c $'$X'`：`$'…'` 同样不展开，本轮判 false，属同一族具名残留（未取真机读数，不写结论）。
- **`export -n` 不带名字**（W25）：真机只打印导出表、不撤导出 ⇒ 该拒、仍拒；但它把整张导出表打进 stdout
  这件事本身不归守卫管。
- **既有残留不变**：右值非纯字面量（`X='$Y'`）、改写正文的转发段、白名单外转写写法、`cat <<< '/etc/passwd'`
  假阳性、heredoc 喂解释器再 `| bash` 的转发、`unset` 写在 `if`/`while` 条件里、`eval` 后 7 条过度拒答
  （§五百二十二）。
- 本分支 `exec/1225-release-record` 累计 **101 笔未合 main**（99 + 本轮 fix + docs），`origin/main` 在
  `490e65502` 之后更多；该分支 SHA 上 `gh runs?head_sha=…` 仍 `total_count=0`（无 CI 车道）⇒ 本轮无 CI
  读数，用户 rebase / 开 PR 后按 40 位 SHA 读。
