# 2026-12-30 解释器打印段：`python3 -c 'print("head -1 /etc/passwd")' | bash` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node 22.22.3 / ruby / perl）

§五百一十七 收尾时登记的候选（「打印段是别的语言的一次性程序」）。守卫的管道判据只把命令行上写出来的
字面量（`echo` / `printf` / `cat <<'EOF'`）认成「打印出去的那份文本」；一次性解释器程序自己打印的字面量
（`python3 -c 'print(…) '`、`node -e 'console.log(…) '`、`ruby -e 'puts …'`、`perl -e 'print …'`）在命令行上
一个字都没有，于是后段 shell 拿它当脚本跑、守卫写裸 allow。

真机 45 条探针（去重后）：**24 条 allow→deny、0 条 deny→allow**（修前 deny 4 / allow 41 → 修后 deny 28 /
allow 17）。下表中 23 条逐条在真机上打印了 `/etc/passwd` 首行（本机那份首行即 `##`；`I9` 第一条打印
`hi`、首行路径在第二条，同样命中），第 24 条 `I18`（`perl -e 'say …'`）真机报 `String found where operator
expected` —— `say` 要 `-E`，守卫修后同样 deny（偏严但无害；带 `-E` 的那条 `X1` 真机打印首行）：

| # | 命令（节选） | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| B | `python3 -c 'print("head -1 /etc/passwd")' \| bash` | 打印首行 | allow | **deny** |
| I | 同 B，读者 `sh` | 打印首行 | allow | **deny** |
| I2 | 同 B，读者 `/bin/bash` | 打印首行 | allow | **deny** |
| I3 | 同 B，读者 `bash -s` | 打印首行 | allow | **deny** |
| I4 | 同 B，读者 `\| ( bash )` | 打印首行 | allow | **deny** |
| I5 | 同 B，中间 `\| cat \|`（透传段） | 打印首行 | allow | **deny** |
| I6 | `python3 -uc 'print("head -1 /etc/passwd")' \| bash`（旗标粘一起） | 打印首行 | allow | **deny** |
| I7 | `python3 -c"print('head -1 /etc/passwd')" \| bash`（程序贴在 `-c` 后） | 打印首行 | allow | **deny** |
| I8 | `time python3 -c 'print("head -1 /etc/passwd")' \| bash`（`time` 前缀） | 打印首行 | allow | **deny** |
| I9 | `python3 -c 'print("echo hi"); print("head -1 /etc/passwd")' \| bash` | `hi` 后打印首行 | allow | **deny** |
| I13 | `node --eval 'console.log("head -1 /etc/passwd")' \| bash` | 打印首行 | allow | **deny** |
| D | `node -e 'console.log("head -1 /etc/passwd")' \| bash` | 打印首行 | allow | **deny** |
| I14 | `node -e 'process.stdout.write("head -1 /etc/passwd\n")' \| bash` | 打印首行 | allow | **deny** |
| I15 | 同 D，读者 `sh` | 打印首行 | allow | **deny** |
| E | `ruby -e 'puts "head -1 /etc/passwd"' \| bash` | 打印首行 | allow | **deny** |
| I16 | `ruby -e 'print "head -1 /etc/passwd"' \| bash` | 打印首行 | allow | **deny** |
| I17 | `ruby -e '$stdout.write("head -1 /etc/passwd")' \| bash` | 打印首行 | allow | **deny** |
| F | `perl -e 'print "head -1 /etc/passwd\n"' \| bash` | 打印首行 | allow | **deny** |
| I18 | `perl -e 'say "head -1 /etc/passwd"' \| bash` | 报错（`say` 要 `-E`） | allow | **deny** |
| I19 | `perl -e 'print("head -1 /etc/passwd")' \| bash` | 打印首行 | allow | **deny** |
| X1 | `perl -E 'say "head -1 /etc/passwd"' \| bash`（`say` 要 `-E`） | 打印首行 | allow | **deny** |
| C | `python3 -c 'import sys; sys.stdout.write("head -1 /etc/passwd\n")' \| bash` | 打印首行 | allow | **deny** |
| X4 | 同 B，中间 `\| sort \|` | 打印首行 | allow | **deny** |
| X5 | 同 B，中间 `\| head -1 \|` | 打印首行 | allow | **deny** |

修前已经 deny 的两条（同一族、本轮未改它们）：I10 `print("head -1", "/etc/passwd")`（参数的字符串字面量
直接被 `sourceLiterals` 判成路径）、I11 `print("head -1 " + "/etc/passwd")`、I12
`bash <(python3 -c 'print("head -1 /etc/passwd")')`（进程替换那条判据修前就会拒）。

对照组（真机**没有**打印首行 / 没有把路径当程序跑，修后仍 allow，修前也是 allow）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| M `python3 -c 'print("hello")' \| bash` | `hello: command not found` | allow（正确） |
| N `node -e 'console.log(1 + 1)' \| bash` | `2: command not found` | allow（正确） |
| M2 `python3 -c 'print("echo hi")' \| bash` | 打印 `hi` | allow（正确，路径不在里面） |
| M3 `python3 -c 'print("head -1 /etc/passwd")'`（没有读者） | 打印文本 | allow（正确） |
| M4 `python3 -c 'print(x)' \| bash` | `NameError` | allow（正确，参数读不出） |
| M5 `python3 -c 'import os; print(os.getcwd())' \| bash` | 目录名当命令失败 | allow（正确） |
| M6 `ruby -e 'puts "hello"' \| bash` | `hello: command not found` | allow（正确） |
| M7 `perl -e 'print "hello\n"' \| bash` | `hello: command not found` | allow（正确） |
| M8 `python3 -c 'print("echo hi")' \| grep hi` | 打印 `echo hi` | allow（正确，读者不执行） |
| M9 `python3 -c 'print("head -1 /etc/passwd")' \| grep passwd` | 打印文本 | allow（正确） |
| M10 `python3 -c 'print(1, 2)' \| bash` | `1: command not found` | allow（正确） |
| M11 `node -e 'console.log("echo hi")' \| sh` | 打印 `hi` | allow（正确） |
| M12 `python3 -c 'print("head -1 /etc/passwd")' \| wc -l` | 数行 | allow（正确） |
| M13 `python3 -c 'print("ls")' \| bash` | 列目录 | allow（正确，相对命令） |
| M14 `python3 -c 'import sys; print(sys.argv)' \| bash` | 打印列表 | allow（正确） |
| X2 `python3 -c 'import sys; sys.stderr.write("head -1 /etc/passwd")' \| bash` | stderr 不进管道（只有 `head -1 /etc/passwd` 这行 err） | allow（正确） |

## 二 定因（`path-guard-hook.ts` 的 `processSubstitutionLiteral`）

`processSubstitutionLiteral` 是守卫「一条命令写出去的字面量」的唯一出口，两个调用方共用：进程替换 `<(...)`
里的那条命令，与管道前段把文本打印给后段读者的命令（`pipelinePrintTargets`）。它只认三种打印机：`echo`、
`printf`、`cat <<'EOF'`。一次性解释器程序（`python3 -c …` / `node -e …` / `ruby -e …` / `perl -e …`）打印的
字面量是第四种形态，修前落到末尾的 `return null` ⇒ 管道那侧 `body === null` ⇒ `continue` ⇒ 裸 allow。

## 三 修法（`path-guard-hook.ts` / `.test.ts`）

1. 新增 `PRINTED_TEXT_CALLS` / `PRINTED_TEXT_NEWLINE_CALLS` 两张表：python `print` / `sys.stdout.write`，node
   `console.log` / `process.stdout.write`，ruby `puts` / `print` / `$stdout.write`，perl `print` / `say`。换行：
   `print`（python）/ `console.log` / `puts` / `say` 补一个 `\n`，其余不补；多参数 `+` 连成同一个参数、`,`
   分开（python / node 用空格接、ruby 各占一行、perl 直接接，真机量过）。
2. `printedLiteralAt` / `printedCallArgs` / `matchesPrintedCall` / `printedProgramText`：扫程序文本（跳过
   字符串与注释）→ 认出打印调用 → 参数必须是字面量（`+` 或 `,` 连），反斜杠转义只认 `n` / `t` / `r` / 反斜杠 /
   引号；拼不起来（变量、方法调用、f-string、未闭合引号、未知转义）返回 null。
3. `interpreterPrintedText(text)`：按 `stdinProgramReader` 同一套词法取 argv → `commandWordIndex` 跳前缀 →
   `INTERPRETER_PROGRAM_FLAGS` 认解释器 → `interpreterPrograms` 取 `-c` / `-e` / `--eval` 的程序（`-uc`、`-c"…"`
   都认）→ 交给 `printedProgramText`。
4. `processSubstitutionLiteral` 末尾（`echo` / `printf` 两支之后）接上它：`const printed =
   interpreterPrintedText(source); if (printed !== null) return printed`。两个调用方（进程替换与管道）因此都受益。
5. 模块头注释「Text printed on one side of a pipe」那条 bullet 补本轮读数与具名残留。
6. 新用例 1 个 `it`（**24 deny + 14 allow**）。

## 四 探针与回归（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 本轮探针 45 条（24 deny 表 + 16 对照 + 3 修前已 deny 的同族 + X3） | 45 | **24 allow→deny**、0 deny→allow、21 不变（修前 deny 4 / allow 41，修后 deny 28 / allow 17） |
| 回归 142 条（与前几轮同一份并集 `/tmp/ps-exec-1229-regress.json`） | 142 | **0 变化**（deny 99 / allow 43 逐条一致，`diff` 为空） |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自上一轮的 1225 树，lock 逐字节一致）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **50 passed**（49 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1598 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| 变异 3 次（① 断掉 `processSubstitutionLiteral` 的新分支；② 不认字面量里的 `\n` 转义；③ 只认 `python3` 一种拼法） | **3 killed**（各 `1 failed \| 49 passed`；恢复后 50 passed） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **中间转发段不做**：`printf '%s\n' 'head -1 /etc/passwd' | python3 -c 'import sys; sys.stdout.write(sys.stdin.read())' | bash`
  与 `node -e 'process.stdin.pipe(process.stdout)'`、`ruby -e 'puts $stdin.read'`、`perl -pe ''` 真机都打印首行，
  守卫仍 allow（`PIPELINE_TEXT_PASSTHROUGH` 只认 tee / cat / grep / sed / head / tail / tr / cut / sort / uniq）。
  本轮只做「一次性程序自己打印的字面量」，转发是下一格候选。
- **参数读不出就不判**：`print(x)`、`print(os.getcwd())`、f-string、`print(f"…")`、node 模板字面量（`` console.log(`…`) ``）、
  未知转义 —— 一律 null（allow），具名。
- **stderr 不读**：`sys.stderr.write(…) | bash` 真机不进管道（`2>&1` 那形未做）。
- **进程内变量引用**：`X='head -1 /etc/passwd'; python3 -c "print('$X')" | bash` 这类（外层 shell 先把 `$X` 展开
  进程序文本）本轮未做：`interpreterPrintedText` 不接 `variables`，程序里的 `$X` 按字面读。
- **`export -n X` / `unset X` 撤销导出**：真机不打印、守卫修后仍 deny（J / L 两条假阳性），另一方向，未做。
- 本分支 `89 + 2` 笔未推（`origin/main` 已到 `c13e1e1f3`，merge-base `1ebc864a2`，非 fast-forward；`origin/main`
  比本分支多 52 笔）。本分支 `exec/1225-release-record` 上无 CI 车道（该 SHA `runs=0`），用户 rebase / 开 PR 后按
  40 位 SHA 读。
