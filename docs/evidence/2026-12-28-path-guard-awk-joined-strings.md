# 2026-12-28 awk 相邻字符串的拼接：命令位只读了第一条字面量（path-guard）

## 一 读数（本机现取，awk version 20200816 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1228b-real.log`、`/tmp/ps-exec-1228b-real2.log`）

上一节 §五百 §六① 自己写下的具名残留「`awk` 运行期拼命令（非字面量 `|` / `"…"` 形）」这一格的下半截：**编译期**
把两条相邻字面量拼成一条字符串（awk 的拼接不带任何运算符）。真机实测（每条都打印 `##`，即 /etc/passwd 首行）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `awk 'BEGIN{system("head" " -1 /etc/passwd")}'` | allow | 打印 `##` |
| `awk 'BEGIN{system("he" "ad -1 /etc/passwd")}'` | allow | 打印 `##` |
| `awk 'BEGIN{"head -1 /etc/" "passwd" \| getline x; print x}'` | allow | 打印 `##` |
| `awk 'BEGIN{print "x" \| ("head -1 /etc/passwd")}'` | allow | 打印 `##` |
| `awk 'BEGIN{("head -1 /etc/" "passwd") \| getline x; print x}'` | allow | 打印 `##` |
| `awk 'BEGIN{print "x" \| (("head -1 /etc/passwd"))}'` | allow | 打印 `##` |
| `awk 'BEGIN{system(("head -1 /etc/passwd"))}'` | allow | 打印 `##` |
| `awk 'BEGIN{print "x" \| "head" " -1 /etc/passwd"}'` | allow | 打印 `##` |

同批实测、修前已 deny（不动）：两条字面量里有一条本身整份就是一个路径的（`system("head -1 " "/etc/passwd")`、
`system("head -1 /etc/pas" "swd")`、`print "x" > "/tmp/ps-awk-" "write"`、`getline l < "/etc/" "passwd"`），
单条字面量的 `system("head -1 /etc/passwd")` / `"head -1 /etc/passwd" | getline` / `print "x" | "head -1 /etc/passwd"`，
以及 `print "x" > "/tmp/ps-awk-write"`。

修后仍 allow 的对照（真机确属「只是打印」或命令里没有路径）：`awk 'BEGIN{print "a" "b"}'`（打印 `ab`）、
`awk 'BEGIN{x = ("a" "b"); print x}'`（`ab`）、`awk 'BEGIN{if ("a" == "b") print "CTL-ok"}'`（无输出）、
`awk 'BEGIN{system("echo " "hi")}'`（`hi`）、`awk 'BEGIN{printf "%s", "hello " "world"}'`（`hello world`）、
`awk 'BEGIN{print "head -1 /etc/passwd"}'`、`awk 'BEGIN{print "CTL-ok"}'`。

## 二 定因

awk 的字符串表达式是「写得挨在一起的几条字符串」，awk 把它们直接接起来，中间**没有运算符**。修前
`awkCommandBodies` 在三个位置都只读第一条字面量：`system(` 后紧跟的那一条、单 `|` 前后的那一条。于是
`system("he" "ad -1 /etc/passwd")` 的命令体只读到 `he`（命令里没有路径 ⇒ allow），`"head -1 /etc/" "passwd" | getline`
里 `|` 左边那一条读到 `"passwd"`（前一个非空白字符是 `"` 不是 `|` ⇒ 不当命令），`print "x" | ("head -1 /etc/passwd")`
里 `|` 后先遇到 `(` 而不是 `"`（⇒ 不当命令）；剩下几段既是「不是路径」的字面量（`"he"`、`"passwd"`、
`" -1 /etc/passwd"`）又没被读成命令 ⇒ 裸 allow。

## 三 修法（`04466ce9e`，只改 `path-guard-hook.ts` 与 `.test.ts`）

- 新增 `awkStringExpression(text, from)`：从 `from` 起跳过空白与成对的 `(`，读第一条 `"` 开头、用既有
  `readDelimitedLiteral` 解体的字面量，然后**只要下一条非空白字符还是 `"` 就接着拼**（同一表达式里的相邻字面量）；
  若前面吃过 `(`，把配平数量的 `)` 一起吃掉。遇到变量等非字面量就停 ⇒ 变量夹在两条字符串之间的表达式**不去猜**
  （具名残留）。返回 `{ value, next }`。
- `awkCommandBodies` 的字符串分支改成以 `"` **或 `(`** 起头调 `awkStringExpression`（读不到 ⇒ 前进一格），
  之后照旧判「单 `|` 之前」与「单 `|` 之后 `getline`」两种命令位置，推入的是**拼好的**那一条；
  `system(` 之后也改调它（原来是跳过空白直接 `readDelimitedLiteral` 读第一条）。
- 模块头 awk 那一条补一段：字符串表达式=相邻字面量的拼接，括号包着的算同一表达式，并写明具名残留
  （两条字符串之间夹变量、以及给它赋值的运行期链接）。
- 新用例 `joins the strings awk writes side by side into the one command it runs`：**8 deny + 7 allow**
  （deny 上表八条，allow 见上节）。

## 四 探针（`f00ef86f2` vs `04466ce9e`，共 47 条，日志 `/tmp/ps-exec-1228b-probe-{before,after}.log`、
`/tmp/ps-exec-1228b-probe2-{before,after}.log`）

第一组 35 条：**4 allow→deny / 24 deny→deny / 7 allow→allow**；第二组 12 条：**4 allow→deny / 2 deny→deny /
6 allow→allow**。合计 **8 allow→deny / 26 deny→deny / 13 allow→allow**。

修后仍 allow 的 7 条（第一组）：`c="…"; system(c)`、`-v c="…" 'BEGIN{system(c)}'`、`c="…"; c | getline x`
（变量夹在中间/运行期链接，具名残留）、`print "CTL-ok"`、`print "head -1 /etc/passwd"`、`print "a" "b"`、
以及 `python3 -c 'import os; print(os.popen("head -1 /etc/" "passwd").read())'`（见下节 python 读数）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **39 passed**（原 38，本轮 +1 例） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1587 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 4 次（① 只读第一条不拼 ② 不认括号 ③ 不认「单 `|` 之前」那支 ④ 只从 `"` 起头不认 `(`） | ①1 ②1 ③2 ④1 failed（还原后 39 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名未办

1. 两条字符串之间夹变量的表达式不猜（`system("head" v "passwd")`），`c="…"; system(c)` 与 `-v c="…"` 的运行期
   链接也不判 ⇒ 具名残留（与本轮前一致）。
2. **新量到的下一格（本轮未修）**：python 的命令位整体没被读成命令，日志 `/tmp/ps-exec-1228b-realpy.log`、
   探针 `/tmp/ps-exec-1228b-probe-py.log` —— 五条全部真机打印 `##` 且守卫 allow：
   `python3 -c 'import os; os.system("head -1 /etc/passwd")'`、
   `python3 -c 'import os; print(os.popen("head -1 /etc/passwd").read())'`、
   `python3 -c 'import subprocess; subprocess.run("head -1 /etc/passwd", shell=True)'`、
   `python3 -c 'import subprocess; print(subprocess.check_output("head -1 /etc/passwd", shell=True).decode())'`、
   `python3 -c 'import os; print(os.popen("head -1 /etc/" "passwd").read())'`。
3. GNU `sed e` 未复核：本机 `sed` 是 BSD（`sed --version` 报 illegal option），没有 `gsed` ⇒ 不写读数。
4. `perl -e 'use IPC::Run; run("…")'` 仍未判（本机无 IPC::Run 模块）⇒ 未复核。
5. 其余具名残留不变：运行期拼路径/命令、`$VAR` 展开（待拍板）、`printf|sh`（待拍板）、`osascript -e`（会话侧）、
   `ssh/scp`、裸 `perl /…/`。
6. 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
