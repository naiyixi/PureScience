# 2026-12-31 ANSI-C 词 `$'…'`：`bash -c $'$X'` 与 `bash <<< $'\x24X'` 的读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；`head -1 /etc/passwd` 首行是 `##`）

上一轮（§五百二十三）把单引号词按**子 shell 环境**（只有 export 过的名字）读之后，同族里剩下的
**过度拒答**是 ANSI-C 词 `$'…'`，以及**混引号词**的漏判。ANSI-C 词外层不展开参数、也不做命令替换，
先把反斜杠转义解出来，再把文本原样交给下一个读者：

    X='head -1 /etc/passwd'; bash -c $'$X'                 → 真机：(空)（子 shell 环境没有 X）
    export X='head -1 /etc/passwd'; bash -c $'$X'           → 真机：首行（导出了，该拒）
    export X='head -1 /etc/passwd'; bash -c $'\x24X'        → 真机：首行（转义解码成 $X）
    X='head -1 /etc/passwd'; bash -c $'\x24X'               → 真机：(空)
    export X='head -1 /etc/passwd'; bash <<< $'\x24X'       → 真机：首行
    X='head -1 /etc/passwd'; bash <<< $'\x24\x7bX\x7d'      → 真机：(空)（`${X}` 同样不出名字）
    bash -c $'head -1 /etc/pass\167d'                       → 真机：首行（八进制转义拼出 w）
    bash -c $'head -1 /etc/pass\u0077d'                     → 真机：(空)（macOS bash 3.2 里 \u 是字面量，
                                                              退出 1；bash 4.2+ 解码成 w ⇒ 仍按拒答读）
    export X='head -1 /etc/passwd'; bash -c $'\u0024X'      → 真机：(空)（bash 3.2）；bash 4.2+ 打印首行

混引号词由**外层 shell 先展开**（双引号段），拼起来才交给子 shell：

    X='head -1 /etc/passwd'; bash -c "$X"$'\n'    → 真机：首行（修前守卫 allow，真漏）
    X='head -1 /etc/pass';   bash -c "$X"$'wd'    → 真机：首行（修前守卫 allow，真漏）
    X='head -1 /etc/';       bash -c "$X"$'passwd' → 真机：首行（修前守卫 allow，真漏）
    X='head -1 /etc/passwd'; bash -c "echo $X"    → 真机：只打印文本（修前 allow，修后 deny：过度拒答）

本轮 30 条 N 族探针（`/tmp/ps-exec-2230-animate/commands.json`，逐条 `bash -c` 真跑取 stdout，判
leak = 有以 `##` 开头的行）+ 9 条补充（`/tmp/ps-exec-2230-animate/extra-commands.json`）：

| 组 | 条数 | 真机泄漏 | 修前与真机不一致 | 修后与真机不一致 |
|---|---:|---:|---:|---:|
| N（ANSI-C 词：`-c` / here-string / `\x` / 八进制 / `\u` / 混引号） | 30 | 14 | 12（11 过度拒答 + 1 真漏 N29） | **3**（N13/N17/N18，全为 `\u` 具名残留） |
| X（补充 9 条：双引号拼接、`echo $X` 立场） | 9 | 2 | 2（全为真漏） | 2（`bash -c "echo $X"` 两条新过度拒答，见下） |

N 族改变结论的 9 条：

| # | 命令 | 真机 | 修前 | 修后 |
|---|---|---|---|---|
| N1 | `X='…'; bash -c $'$X'` | 空 | deny | **allow** |
| N3 | `X='…'; bash -c $'\x24X'` | 空 | deny | **allow** |
| N5 | `X='…'; bash -c $'\044X'` | 空 | deny | **allow** |
| N8 | `X='…'; bash <<< $'$X'` | 空 | deny | **allow** |
| N10 | `X='…'; bash <<< $'\x24X'` | 空 | deny | **allow** |
| N20 | `X='…'; bash -c $'\x24\x7bX\x7d'` | 空 | deny | **allow** |
| N22 | `X='…'; bash -c $'$\x58'` | 空 | deny | **allow** |
| N27 | `X='…'; sh -c $'$X'` | 空 | deny | **allow** |
| N29 | `X='…'; bash -c "$X"$'\n'` | 首行 | allow | **deny** |

修后仍不一致的 3 条（具名残留，保守侧）：N13 `bash -c $'…\u0077d'`、N17 `export X='…'; bash -c
$'\u0024X'`、N18 `X='…'; bash -c $'\u0024X'` —— macOS bash 3.2 里 `\u` 是字面量（真机不泄漏），
bash 4.2+ 解码（真机泄漏），守卫统一按拒答读。

X 组改变结论的 4 条：`"$X"$'wd'` / `"$X"$'passwd'` allow→deny（真漏修掉）；`bash -c "echo $X"` 与其
`| cat` 两条 allow→deny（**新过度拒答**：外层展开把路径读进程序文本后按普通路径词拒答；顶层
`X='…'; echo "$X"` 修前修后都是 allow，立场没动）。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `singleQuotedWord` 改名 `childShellQuotedWord` 并扩到 ANSI-C 词：整词只由单引号段与 `$'…'` 段拼成
   时，外层不展开、文本原样交给子 shell（子 shell 只展开 export 过的名字）。ANSI-C 体内出现反斜杠-u
   或反斜杠-U 转义时**退出这条规则**（回到同命令行表 ⇒ 拒答，保守侧）。
2. `commandTargets` 的 shell 包装 `-c` 分支：程序词用 `decodedWord(programWord, assignments)` 解 ——
   双引号段的引用由外层 shell 展开（混引号词 N29 / `"$X"$'wd'` / `"$X"$'passwd'`），单引号与 ANSI-C
   段仍原样；表选择：`childShellQuotedWord` 用子树表 `exportedLiteralAssignments(command)`，其余用同
   一条命令行的未导出表。
3. `hereStringParts` 的 `readWord`：`decodeShellWord(first.raw, assignments)`（外层展开）+
   `childShellQuotedWord(first.raw) ? written : assignedLiteral(written, assignments)`（N8/N10 放行，
   N7/N9 仍 deny）。
4. 模块头注释补 ANSI-C 读数、混引号词规则与具名残留（`\u` 词；`'$X'` 挨着 `"$Y"` 的非整词引用）。
5. 新用例 1 个 `it`「reads an ANSI-C -c program and here-string in the child shell, and expands the
   outer shell first」：**16 deny + 10 allow**，逐条真机量过。

## 三 回归与探针对照（本机现取）

| 项 | 条数 | 读数 |
|---|---:|---|
| 本轮 N 族探针 | 30 | 修前 12 条不一致（11 过度拒答 + 1 真漏）→ 修后 **3 条不一致**（全为 `\u` 具名残留）；9 条改判 |
| 补充 X 组 | 9 | 修前 2 条真漏 → 修后 0 漏 + 2 条新过度拒答（`bash -c "echo $X"`） |
| 回归 142 条（`/private/tmp/ps-exec-1229-regress.json`，`regress-before.log` vs `regress-after.log`） | 142 | **0 变化**（`diff` 为空，逐行相同） |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 项 | 读数 |
|---|---|
| `vitest src/main/settings/path-guard-hook.test.ts` | **56 passed**（55 + 新 1） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1604 passed**（3 skipped） |
| prettier / eslint / `tsc -p tsconfig.node.json` / `tsc -p tsconfig.web.json` | 0 / 0 / EXIT=0 / EXIT=0 |
| 变异 4 次（M1 ANSI-C 退出子 shell 规则；M2 `\u` 守卫去掉；M3 `-c` 程序词不交外层表；M4 here-string ANSI-C 规则去掉） | **4 killed**（各 exit=1）；恢复后 56 passed，源码与 kept 副本逐字节一致 |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 五 边界与下一轮第一步

- 具名残留：`\u`/`\U` 转义的 ANSI-C 词（保守拒答）；`'$X'` 挨着 `"$Y"` 的非整词引用；既有残留不变
  （右值非纯字面量 `X='$Y'` / `X='cat /etc/$Y'`、`cat <<< '/etc/passwd'` 假阳性、heredoc 喂解释器再
  `| bash`、`unset` 写在 `if`/`while` 条件里）。
- 新过度拒答具名：`X='head -1 /etc/passwd'; bash -c "echo $X"`（展开落进参数位也按路径词判；顶层
  `echo "$X"` 仍是 allow，两条立场不同，留待后续统一）。
- 下一格候选：`cat <<< '/etc/passwd'` 假阳性（要连 `echo`/`printf` 立场一起做）；heredoc 喂解释器再
  `| bash` 的转发；顶层 `echo "$X"` 与 `bash -c "echo $X"` 立场统一。
- 待拍板四项不变（`exec/1223-a11y-chain` 33 笔是否并 main、M2、空闲 python 内核回收策略、`$VAR` 展开）。
