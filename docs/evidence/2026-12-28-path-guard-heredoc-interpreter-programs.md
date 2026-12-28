# 2026-12-28 shell heredoc 喂给解释器的程序文本：`python3 - <<'EOF'` 那一段整体没被读（path-guard）

## 一 读数（本机现取，python 3.9.6 / node 22.22.3 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1231-real.log`）

上一节 §五百零三 §五① 自己写下的下一格：**shell heredoc**。真机实测（每条都打印 `##`，即 /etc/passwd 首行；
H9 是只打印 `1` 的对照）：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| H1 | `python3 - <<'EOF'` + `os.system("head -1 /etc/passwd")` | allow | 打印 `##` |
| H2 | `python3 - <<'EOF'` + `cmd = "…"; os.system(cmd)` | allow | 打印 `##` |
| H3 | `python3 - <<'EOF'` + `subprocess.run("…", shell=True)` | allow | 打印 `##` |
| H4 | `python3 <<'EOF'`（不带 `-`） | allow | 打印 `##` |
| H5 | `python3 -u - <<'EOF'` | allow | 打印 `##` |
| H6 | `python3 - <<"EOF"`（双引号标记） | allow | 打印 `##` |
| H7 | `python3 - <<-'EOF'`（制表符缩进的标记与程序） | allow | 打印 `##` |
| H8 | `node <<'EOF'` + `require('child_process').execSync('head -1 /etc/passwd')` | allow | 打印 `##` |
| H10 | `sh <<'EOF'` + `head -1 /etc/passwd` | deny | 打印 `##` |
| H11 | `python3 2>/dev/null <<'EOF'` | allow | 打印 `##` |
| H12 | `FOO=1 python3 - <<'EOF'` | allow | 打印 `##` |
| H13 | `d=$(python3 - <<'EOF' … EOF)` | allow | 打印 `##` |
| H14 | `python3 - <<'EOF'` + `os.popen("head -1 /etc/passwd")` | allow | 打印 `##` |
| H15 | `python3 - <<'EOF'` + `subprocess.run(["sh", "-c", "…"])` | allow | 打印 `##` |
| H20 | `sh <<'OUTER'` 里再嵌一层 `python3 - <<'INNER'` | allow | 打印 `##` |

修前已 deny、本轮不动：H10（shell heredoc 的程序本身就是 shell 词，路径直接撞上词表）、`perl <<'EOF'` / `ruby <<'EOF'`
（反引号命令替换被 shell 词扫到）。

修后仍 allow 的对照（每条都真机量过，见 §五 的残留清单）：H16 `time python3 - <<'EOF'`、H17 `env python3 - <<'EOF'`、
H18 `cat <<'EOF' | python3` 三条**真机都打印 `##`**（具名残留，不是「没跑」）；H19
`python3 script.py <<'EOF'` 的 heredoc 是**标准输入的数据**（脚本打印 `stdin: /etc/passwd`），不应当成程序文本读。

## 二 定因

`interpreterPrograms`（TS 文件里同名的那份）只在 `-c` / `-e` / `--eval` 这类旗标后面找程序文本；程序从标准输入
进来时（shell heredoc 就是最常见的形）命令行上没有任何旗标 ⇒ 返回空数组 ⇒ 那段程序文本一个字都没读。此前守卫
之所以对 `sh <<'EOF'` 能 deny，是因为 heredoc 体被当成了 shell 词逐个扫路径，属于**偶然**：`os.system("…")` 这种
带引号的整词不是整份路径，于是裸 allow。

## 三 修法（`614eb84d`，只改 `path-guard-hook.ts` 与 `.test.ts`）

- 新增 `shellHeredocs(command)`：状态机扫整条命令（识别单/双引号、`$'…'`、反斜杠、`#` 注释、`$(…)`），遇 `<<`
  （排除 `<<<` here-string）读标记：`TAG` / `-TAG`（可缩进制表符终止符）/ `'TAG'` / `"TAG"` / `\TAG`；在**当前逻辑行的
  换行**处按 SH 的次序读各标记的体（运行到终止行）；同时记下每条命令的起点（`;` `|` `&` `(` `)` 换行都会重置，
  `>&`/`<&` 不算断句）。
- 新增 `heredocTargets(command, heredoc, level)`：取标记所在命令段（`command.slice(segmentStart, at)`）的词，跳过
  前导 `VAR=`，去掉末尾纯数字（`2>/dev/null` 的 fd 不是操作数），再看命令名：
  - **解释器**（`INTERPRETER_PROGRAM_FLAGS` 里那六个）：若命令上有 `-c`/`-e` 旗标程序（`interpreterPrograms`
    非空）或有非旗标操作数（脚本文件、`-m` 的模块名）⇒ 不读（那是 stdin 数据）；否则把体按该语言的程序文本
    走 `programTargets`（与 `-c` 同一套：字面量判路径 + `sourceCommandBodies` 判命令）。
  - **shell 包装**（`SHELL_WRAPPER_NAMES`）：有操作数（含 `-c` 的程序）⇒ 不读；否则把体当 shell 命令
    `commandTargets(body, level + 1)` 递归（`sh <<'OUTER'` 里再嵌 python heredoc 就是这一路）。
- 抽出 `programTargets(program, language, level, bodies)`：原来的「字面量判路径 + 命令体递归」两段从解释器分支
  搬进来，`-c`/`-e` 那条老路与 heredoc 这条路现在是同一份判据（不新造第二套）。
- 模块注释（脚本内一段）写明真机读数、判据边界与具名残留（脚本操作数 / here-string / 别的解释器 / 包装词）。
- 新用例 `reads a program fed to an interpreter on a standard-input heredoc`：**18 deny + 16 allow**。

## 四 探针（`b5bf8ced3` vs `614eb84d`，58 条，日志 `/tmp/ps-exec-1231-{before,after}*.log`）

| 组 | 条数 | allow→deny | allow→allow | deny→deny | deny→allow |
| --- | --- | --- | --- | --- | --- |
| 1（`-before.log` / `-after.log`） | 26 | 10 | 6 | 10 | 0 |
| 2（`-before2.log` / `-after2.log`） | 30 | 14 | 10 | 6 | 0 |
| 3（`-before4.log` / `-after4.log`） | 2 | 1 | 1 | 0 | 0 |
| 合计 | 58 | **25** | 17 | 16 | **0** |

（第 3 组两条是嵌套 heredoc：`sh <<'OUTER'` 里嵌 `python3 - <<'INNER'` 由 allow→deny；`bash -c 'echo hi' <<'OUTER'`
那一条仍 allow —— 操作数在，体是 stdin 数据。）另：第二组 30 条里的 allow→deny 覆盖了 `python3 <<EOF`、`-u -`、
`<<"EOF"`、`<<-'EOF'`、`2>/dev/null`、`FOO=1`、`&& echo done`、`$( … )`、`> out.txt`、`node - <<EOF`、两条连写
heredoc、后接 `echo tail` 等拼法；deny→allow **0**（没有把任何原来拒的放行）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed**（原 41，本轮 +1 例） | 本轮终端 |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） | 本轮终端 |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 | 本轮终端 |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** | 本轮终端 |
| 变异 7 次（① 不读 heredoc ② 引号标记不读 ③ 去掉脚本操作数检查 ④ 去掉 shell heredoc 分支 ⑤ 不丢 fd 数字 ⑥ 不认 `-` ⑦ 去掉解释器 `-c` 旗标检查） | ①–⑤、⑦ 各 **1 failed**；⑥ **活下来**（见下）；还原后 42 passed | `/tmp/ps-exec-1231-mut.log`、`-mut2.log` |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** | 本轮终端 |

- 坑 1：`no-useless-escape` 把注释里的 `<<\TAG` 也当转义检查（`\T` 报错）⇒ 注释改成「a tag whose first character is
  backslash-escaped」，不写出反斜杠标记。
- 坑 2：变异 ⑤ 第一次模式没命中（Python 字符串里 `\\d` 与文件里 `\\d` 的层数差一层），改写成 `\\\\d` 后才落地。
- 坑 3（⑥ 为什么活）：去掉 `-` 分支后标记被读成 `-'EOF'`，终止符永远找不到 ⇒ 体一直吃到整条命令末尾，**仍然包含
  那段程序**，deny 照旧 ⇒ 现有用例分辨不出这一支。它在边界上仍是对的（`<<-` 的体应该到缩进终止行为止），但本轮
  没有能钉住它的用例 —— 具名。

## 六 边界与具名未办

1. **包装词没看穿**：`time python3 - <<'EOF'`（H16）、`env python3 - <<'EOF'`（H17）真机都打印 `##`，守卫仍 allow
   （`time`/`env` 不是解释器名也不是 shell 包装；同族的老口径 `time python3 -c '…'` 也是一样，本轮不扩）。
2. **管道喂程序**：`cat <<'EOF' | python3`（H18）真机打印 `##`，守卫 allow（程序文本与执行者是两条命令，靠数据流
   连起来）。
3. **`python3 script.py <<'EOF'`（H19）**：体是 stdin 数据，按判据不读（真机打印的是 `stdin: /etc/passwd`，不是文件
   内容）——这是设计上的边界，也是 `-c` 带程序时 `<<EOF` 不读的同一条理由。
4. **`python3 -m json.tool <<EOF`** 这类 `-m` 后带模块名的形：操作数在，不读（具名残留）。
5. **`<<<` here-string** 不是 heredoc，本轮不读；**无终止符**的 heredoc 体读到命令末尾（比 shell 更严，没有放松）。
6. 上一轮遗留的具名残留不变：名字赋值两次 / 右侧表达式 / 元组 `args=(…)` / 名字绑名字 / 名字交给运算 / 列表拼接、
   非字面量 shell 标志（`flag=1` 真机打印 `##`）、`**kwargs`、f-string 插值。
7. 本分支 `exec/1225-release-record`（现 63 笔，HEAD 本轮 docs）未推（`origin/main` `563c2c1b3`，非 fast-forward，
   cron 下 push 被拦）⇒ 这一串 path-guard 提交仍无 CI 读数。
