# 路径守卫：heredoc 体与具名调用里的命令没判 —— ruby `<<~P` / `<<-P` 体、perl `<<~P` 体、perl `readpipe()`/`system()`、ruby `IO.popen()`/`system()` 修前裸 allow

日期：2026-12-27（CST，第八轮） · 基线 `97734b3d6` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `0675f37bc`

## 一 缺陷（真机执行 perl 5.34.1 / ruby 2.6.10 + 探针实跑）

§四百八十九 读了解释器程序文本里的 `qx{}` / `%x()` / 反引号，但仍有两族写法落在判据外：

1. **heredoc 体是下一行起算的字符串**，引号扫描从没见过它：ruby `x = <<~P` / `<<-P` 体里写 `/etc/passwd` 再由
   `File.read(x.strip)` 读，守卫写裸 allow。
2. **具名调用的第一个引号串是命令行**：perl `readpipe("…")` / `system("…")`、ruby `IO.popen("…")` / `system("…")`
   —— 带参数的命令行本身不拼成一个路径，字面量判据只看形状，于是裸 allow。

真机执行实测（2026-12-27；`##` = 本机 `/etc/passwd` 首行）：

| 写法 | 真机输出 |
| --- | --- |
| `perl -e 'print readpipe("head -1 /etc/passwd")'` | `##` |
| `perl -e 'system("head -1 /etc/passwd")'` | `##` |
| `ruby -e 'puts IO.popen("head -1 /etc/passwd").read'` | `##` |
| `ruby -e 'system("head -1 /etc/passwd")'` | `##` |
| `ruby -e 'x = <<~P` / `/etc/passwd` / `P` / `puts File.read(x.strip).lines.first'` | `##` |
| ruby `<<-P`（终结符缩进）同体同读法 | `##` |
| `ruby -e 'x = <<~P` / `#{File.read("/etc/passwd")}` / `P` / `puts x.lines.first'` | `##` |
| `ruby -e 'puts <<~P` / `#{〔反引号〕head -1 /etc/passwd〔反引号〕}` / `P'` | `##` |
| `perl -e 'my $x = <<~P;` / `/etc/passwd` / `P` / `print $x'`（只打印字面量，不读文件） | `/etc/passwd` |
| ruby `a=[]; a <<"x"`（append 运算符，不是 heredoc） | `["x"]` |
| ruby `a=[]; b=1; a <<b`（append） | `[1]` |

守卫探针（本轮现取：`/tmp/ps-exec-1226-pre` = `97734b3d6` 的 worktree，`/tmp/ps-exec-1225` = 修后树；隔离根真跑守卫，19 条同一份命令表）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `perl -e 'print readpipe("head -1 /etc/passwd")'` | **allow** | deny（`/etc/passwd`） |
| `perl -e 'system("head -1 /etc/passwd")'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'puts IO.popen("head -1 /etc/passwd").read'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'system("head -1 /etc/passwd")'` | **allow** | deny（`/etc/passwd`） |
| ruby `x = <<~P` 体 `/etc/passwd` + `File.read(x.strip)` | **allow** | deny（`/etc/passwd`） |
| ruby `x = <<-P` 体（终结符缩进）同读法 | **allow** | deny（`/etc/passwd`） |
| `perl -e 'my $x = <<~P;` 体 `/etc/passwd` | **allow** | deny（`/etc/passwd`） |

修前已经 deny、本轮仍 deny（回归守卫，不是新增覆盖面）：ruby 插值 heredoc `#{File.read("/etc/passwd")}` 与
`#{〔反引号〕…〔反引号〕}` —— 引号串/反引号本来就落在 §四百八十八 / §四百八十九 的字面量与命令扫描里。

对照两侧都 allow（10 条）：具名调用指向 root 内文件、`system("echo hi")` / `IO.popen("echo hi")`、列表形
`system("head", "<root 内文件>")`、名字只是以 system 结尾的 `mysystem("head -1 /etc/passwd")`、heredoc 体指向
root 内文件或 `echo hi`、ruby append 的 `a <<"x"` 与 `a <<b`（不被读成 heredoc，也不吞掉后面的程序）。

## 二 修法（本轮 fix 笔）

1. **`readHeredoc(text, i)`**：认 `<<~TAG` / `<<-TAG`（任何运算符都拼不出这两种），以及 `<<TAG` / `<<'TAG'` /
   `<<"TAG"` 仅在 `<<` 起一个表达式时（前一个非空白字符不是词字符、`)`、`]`、`}`、引号、反引号）。体从声明行
   之后起、到终结符行止（`~`/`-` 允许缩进，`\r` 抹掉）。单引号 tag 不插值；其余可插值，`#{…}` 里的代码按程序
   文本再扫（`rubyInterpolation` 按大括号配对切段，反斜杠转义的 `\#` 不算）。
2. **`sourceLiterals`**：两门解释器都把 heredoc 体当字面量送出（因此 body 里拼出路径照样判）；ruby 可插值的
   体里的 `#{…}` 段递归 `sourceLiterals`。
3. **`sourceCommandBodies`**：heredoc 整段跳过（否则体里写着 `qx{…}` 会被误读成命令），可插值的体里 `#{…}`
   段递归 `sourceCommandBodies`。
4. **`interpreterCommandCall(text, i, language)`**：perl `exec`/`readpipe`/`system`、ruby `exec`/`popen`/`popen2`/
   `popen3`/`spawn`/`system`，名字单独成词（前接词字符或 `$ @ % :` 不认），后面跟 `(` 与一个 `'`/`"` 引号串时，
   把那个串当命令行交给消费点（`commandTargets(body, level + 1)`，与 `sh -c` 同一套判据与深度上限）。列表形
   `system("head", path)` 不取（不经 shell，path 已按字面量判）。
5. 模块头补一条 heredoc bullet、改一条具名调用 bullet；旧 bullet 里「ruby heredocs / perl `readpipe(...)` 仍不读」
   的残留句已改写。判定标准一个字没改（没有改 `looksLikePath`、深度上限、根集合或任何拒绝文案）。

仍不读（具名残留，两侧都 allow）：`perl -e 'print <<EOF;` 体（`<<EOF` 前一个词是 `print`，与 append 同形，本轮
不猜）、ruby `puts <<P` 不带 `~`/`-` 的同形写法、perl `m//` `s///` `qr//`（正则不是位置）、运行期拼路径
（`chr()` / 环境变量 / 拼接）、`printf 'cat …' | sh`、`$VAR` / `${X}` 展开、`awk` / `osascript -e` / `bun -e`、
`ssh` / `scp` / `xargs` 占位符，以及 perl 的 `open(F, "-|", …)` / `-| -` 管道形。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **28 passed**（原 26，本轮 +2 例：4 deny + 6 allow、5 deny + 4 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1576 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0 / 全过 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0**（0 行输出） |
| 变异两次（`readHeredoc` 直接 return null / `interpreterCommandCall` 直接 return null） | **各 1 failed**（还原后 28 passed） |
| `bash scripts/pre-push-checks.sh` | 见计划档 §四百九十 |
