# 2026-12-29 here-string `<<<`：整个形状守卫没判（`python3 <<< '…'` 真机打印首行、守卫裸 allow）

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node v22.22.3 / perl 5.34.1 / ruby 2.6.10）

§五百一十 收尾后接着量 §五百一十 §三① 自己登记的候选（here-string `<<<`），`/tmp/ps-exec-1245/cases4.py`
22 条、`cases5.py` 20 条（哨兵 = `head -1 /etc/passwd` 打印 `##`）。真机上 cases4 里 **11 条**打印 `##`
（E18 的执行被 stdout 重定向藏住、E10 的 node 程序本轮换行转义写坏未打印）、cases5 里 **5 条**打印 `##`；
这些形状修前守卫几乎整族裸 allow（只有 cases5 的 F4 修前已拒）：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| E1 | `python3 <<< 'import os; os.system("head -1 /etc/passwd")'` | **allow** | 打印 `##` |
| E2 | `bash <<< 'head -1 /etc/passwd'` | **allow** | 打印 `##` |
| E5 | `sh -c 'python3 -' <<< '…'` | **allow** | 打印 `##` |
| E6 | `python3 - <<< '…'` | **allow** | 打印 `##` |
| E8 | `cat <<< '…' \| python3` | **allow** | 打印 `##` |
| E11 | `sh <<< 'head -1 /etc/passwd'` | **allow** | 打印 `##` |
| E14 | `( python3 ) <<< '…'` | **allow** | 打印 `##` |
| E15 | `if true; then python3; fi <<< '…'` | **allow** | 打印 `##` |
| E16 | `python3 <<<"…"`（双引号） | **allow** | 打印 `##` |
| E17 | `python3 <<<'…'`（黏连） | **allow** | 打印 `##` |
| E18 | `python3 <<< '…' > /dev/null` | **allow** | 执行（stdout 重定向，看不到打印） |
| E22 | `time python3 <<< '…'` | **allow** | 打印 `##` |
| E10 | `node <<< 'require("fs").readFileSync("/etc/passwd","utf8")…'` | **allow** | （本轮程序里换行转义写坏，未打印；单独量 `node <<< 'console.log(1)'` 得 `1` ⇒ node 把这里当程序读） |
| F1 | `python3 <<< $'import os; os.system("head -1 /etc/passwd")'` | **allow** | 打印 `##` |
| F2 | `bash <<< $'head -1 /etc/passwd'` | **allow** | 打印 `##` |
| F3 | `python3 <<< $"…"` | **allow** | 打印 `##` |
| F4 | `python3 <<< "$(printf '%s' '…')"` | deny（修前已拒） | 打印 `##` |
| F17 | `sh -c "python3 <<< '…'"` | **allow** | 打印 `##` |
| E3 | `python3 <<< 'print(1)'` | allow | `1`（应保持 allow） |
| E4 | `cat <<< '/etc/passwd'` | deny | `/etc/passwd`（只是数据；与 `cat <<'EOF'\n/etc/passwd\nEOF` 同一条既有假阳性） |
| E7 | `cat <<< 'hello'` | allow | `hello` |
| E9 | `python3 <<< 'print(1)' 2>/dev/null` | allow | `1` |
| E12/E13 | `echo <<< 'hello'` / `grep -c h <<< 'hello'` | allow | 无输出 / `1` |
| E19/E20 | `cat <<'EOF'\n/etc/passwd\nEOF` / `cat <<< /etc/passwd` | deny（修前） | `/etc/passwd` |
| E21 | `python3 <<< 'import sys; print(len(sys.stdin.read()))'` | allow | `0` |

其余 `cases5` 对照组修前修后均 allow：`python3 <<< 'x'`、`python3 <<< 'print(1)' && echo done`、
`python3 <<< 'print(1)' \| cat`、`ls <<< 'x'`、`jq . <<< '{"a":1}'`、`python3 -c 'print("<<<")'`、
`echo "<<< 'x'"`、`printf '%s\n' <<< 'hello'`、`# python3 <<< '…'\necho ok`、
`python3 <<< 'print(1)' ; echo "<<< b"`、`python3 <<EOF\nprint(1)\nEOF`、`python3 <<< 'import sys' <<< 'print(1)'`、
`python3 - <<< 'print(1)'`、`python3 <<<"print(1)"`。

## 二 定因（`path-guard-hook.ts`）

- `shellHeredocs` 的扫描遇 `<<<` 直接 `i += 3` 跳走（不当 heredoc 标记），`withoutRedirections` 又把
  `<<<` 连同它后面那个词当普通重定向整段删掉 ⇒ 读者判据（`stdinTargets`）和路径判据都**看不见**那个词。
- 于是 `python3 <<< 'import os; os.system("head -1 /etc/passwd")'` 这种「程序从句子的字面量里来」的形状
  **整族没判**：12 条真机打印 `##`，守卫全是裸 allow。
- 同一个词在 `cat <<< '/etc/passwd'` 里仍被 path 判据按普通参数拒（既有假阳性，与 heredoc 正文里写
  `/etc/passwd` 的 `cat <<'EOF'` 同形，本轮未动）。

## 三 修法

新增 `hereStringParts(command)`（在 `shellHeredocs` 之后）＋ 在 `commandTargets` 末尾接一段与 heredoc 同形的循环：

- 扫描器按 shell 的切法走（引号、`$'…'`、反斜杠、`#` 注释、`; | & ( )` 段界、换行），遇 `<<<` 取它后面
  的词，用 `shellWords` + `decodeShellWord` 解码（引号去掉、ANSI-C 引号解出来 —— 与 `-c` 程序词同一份解码，
  所以 `$'…'` / `$"…"` 也能读出字面量）；黏连写法（`python3 <<<'…'`）同样认。
- 产出的 part 用 heredoc 的结构（`body / at / segmentStart / lineStart / lineEnd`），**直接交给
  `heredocTargets` 判**：段内命令是读者（解释器按该语言程序文本判、shell 包装按 shell 命令判）就按它判，
  外面包着 `( … )` / `if …; then …; fi` 也走同一套；`cat <<< '…' | python3` 沿管道往下喂。
- 模块头 comment 里那条「Named residuals … and a here-string」改掉：here-string 现在判；残留改成
  「here-string 的词里带变量／命令替换时按写下的样子读」（与 heredoc 正文同一条具名残留）。

新用例 1 个 `it`（**14 deny + 12 allow**）：`path-guard-hook.test.ts` 在 heredoc 那组之后。

## 四 探针（修前 vs 修后，`/tmp/ps-exec-1245/`）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| cases4（here-string 全形） | 22 | **13 allow→deny**（E1/E2/E5/E6/E8/E10/E11/E14/E15/E16/E17/E18/E22）、6 allow→allow、3 deny→deny、**0 deny→allow** |
| cases5（ANSI-C 引号 / 对照组） | 20 | **4 allow→deny**（F1/F2/F3/F17）、1 deny→deny（F4）、15 allow→allow |
| cases / cases2（§五百一十 两组） | 17 + 13 | 0 变化（逐条相同） |
| cases3（上轮 7 条 here-string） | 7 | 4 allow→deny（E1/E2/E5/E6 同形）、3 不变；0 deny→allow |
| cases6（`-c $'…'` 对照） | 5 | 2 deny→deny 不变、2 allow→deny（两条 here-string）、1 allow→allow（`python3 <<< $`` `） |

决策日志（`cases5`）20 条、`"error"` **0** 条（allow 15 / deny 5）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **43 passed** |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1591 passed**（3 skipped） |
| prettier / eslint（两文件） | 0 / 0 |
| `tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json` | **EXIT=0 / EXIT=0** |
| 变异 2 次（删掉调用点；把词按 raw 读不解码） | **2 killed**（各 `1 failed \| 42 passed`） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **词里带变量／命令替换**（`python3 <<< "$code"`、`python3 <<< $VAR`、`python3 <<< $(echo '…')`）按写下
  的样子读 ⇒ 只留原文，与 heredoc 正文的 `$VAR` 同一条具名残留（本轮未单独量真机）；`python3 <<< "$(printf '%s' '…')"`
  这条（F4）修前修后都 deny（它在修前就被别的判据拒了）。
- **`cat <<< '/etc/passwd'` 假阳性未动**：与 `cat <<'EOF'\n/etc/passwd\nEOF` 同形（heredoc 正文里的路径
  文本也被路径判据判），两者修前修后都 deny；要改需把「重定向目标词」从路径判据里摘掉，属另一格。
- **heredoc 正文里出现 `<<<` 文本**：`hereStringParts` 不跳 heredoc 正文，可能与 heredoc 正文叠判（保守方向）；
  未单独量真机。
