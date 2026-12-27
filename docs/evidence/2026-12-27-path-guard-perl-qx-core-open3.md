# 2026-12-27 perl qx 的空白形 / CORE:: 限定名 / IPC::Open3·Open2 的 open3·open2（path-guard）

## 一 读数（本机现取，perl 5.34.1 / ruby 2.6.10p210 / macOS 27.0.1 arm64）

上一条把 perl / ruby 的具名调用裸字符串形修掉之后，同一条线上还留着三格，真机逐条跑（每条都
打印 `##`，即 /etc/passwd 首行；日志 `/tmp/ps-exec-1227-real.log`）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `perl -e 'print qx "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `perl -e 'print qx (head -1 /etc/passwd)'` | allow | 打印 `##` |
| `perl -e 'CORE::system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'CORE::exec("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'print CORE::readpipe("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'use IPC::Open3; my $pid = open3(my $in, my $out, my $err, "head -1 /etc/passwd"); print <$out>'` | allow | 打印 `##` |
| `perl -MIPC::Open2 -e 'open2(my $out, my $in, "head -1 /etc/passwd"); print <$out>'` | allow | 打印 `##` |
| `ruby -e 'Kernel::system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `ruby -e 'Kernel::exec("head -1 /etc/passwd")'` | allow | 打印 `##` |

修前已经 deny 的对照：`perl -e 'print qx{head -1 /etc/passwd}'`（无空白那一形）、
`ruby -e 'Kernel.system("head -1 /etc/passwd")'`（点号限定那一形）、
`perl -e 'use IPC::Open3; open3(my $in, my $out, my $err, "head", "-1", "/etc/passwd")'`（列表形：字符串
字面量 `/etc/passwd` 被 `sourceLiterals` 当路径判掉）。

不是命令的对照（真机实测，修后仍 allow）：`perl -e 'CORE::GLOBAL::system("head -1 /etc/passwd")'`
（`Undefined subroutine &CORE::GLOBAL::system`）、`perl -e 'main::system("head -1 /etc/passwd")'`
（`Undefined subroutine &main::system`）、`ruby -e 'Foo::system("head -1 /etc/passwd")'` 与
`perl -e 'Foo::system("echo hi")'`。

另：`perl -e 'print qx/ head -1 /etc/passwd /'` 真机是语法错（`Bareword found where operator
expected`），`perl -e 'use IPC::Open3 (); open3(…)'` 是 `Undefined subroutine &main::open3`。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

1. **`qx` 空白形**：`perlCommandOperator` 在 `qx` 之后跳过空格/制表符再取分隔符（仍只认非词字符，
   所以 `qxfoo` 或裸词不读成算符）。
2. **`::` 限定名**：`interpreterCommandCall` 的 `prev === ':'` 早退改为问 `interpreterBuiltinScope`
   —— 只有 perl `CORE::`、ruby `Kernel::` 两个作用域放行（`CORE::GLOBAL::` 读出的作用域名是
   `GLOBAL`，拒；`main::`、`Foo::` 同理）。
3. **`open3` / `open2`**：perl 名单加入这两个名字；`interpreterCommandCall` 对它们走
   `PERL_MODULE_HANDLE_CALLS` 那一支：`parenthesizedText` 取括号内实参，`perlModuleCallBodies`
   用 `splitPerlArguments` 切开、跳过前面不是引号串的句柄声明（`my $in`、`my $out`、`my $err`），
   从第一个引号串起逐个要求是字面量、以空格连成一条命令行交 `commandTargets`；有一个不是字面量
   （运行期拼的 `$c`）就整条不判，留作具名残留。

模块头「具名调用」段与 `perlCommandOperator` 上方各加一段记这一族。新增用例
`judges perl qx with a space, CORE:: / Kernel:: names and IPC::Open3 / Open2 calls`：9 deny + 8 allow。

## 三 探针（修前 `b179d3c67` vs 修后 `5440ecafc`，24 条，日志 `/tmp/ps-exec-1227-perlmod-{before,after}.log`）

**10 allow→deny / 3 deny→deny / 11 allow→allow**（合计 24 条）：

- allow→deny 10 条：上表九条，加 `perl -e 'use IPC::Open3; open3(my $in, my $out, my $err, "head -1
  /etc/passwd"); sleep 0'`（不读 `$out` 的那一形，真机也起了子进程）。
- deny→deny 3 条：`qx{…}`、`ruby -e 'Kernel.system(…)'`、`open3(…, "head", "-1", "/etc/passwd")` 列表形。
- allow→allow 11 条：`CORE::GLOBAL::system`、`main::system`、`Foo::system`（perl/ruby）、`my $qx = 1;
  print $qx`、`qx "echo hi"`、`qx "head -1 <roots>/inside.txt"`、`open3(…, "head -1 <roots>/inside.txt")`、
  `open3(…, "echo hi")`、运行期 `$c` 那一条、`ruby -e 'Kernel::system("echo hi")'`。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **36 passed**（原 35，本轮 +1 例：9 deny + 8 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1584 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异三次（去掉 `::` 作用域允准 / 去掉 `qx` 空白跳过 / 去掉 open3·open2 那一支） | 三次各 **1 failed**（还原后 36 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（fix 提交前；docs 提交后复跑见计划档本轮 §四） |

坑（再记一次）：`perlCommandOperator` 与 `interpreterCommandCall` 都在 `pathGuardScript` 的模板
字面量里（源文件约 192–2160 行），内嵌区注释里的反引号会破坏模板；本轮改的注释里已无常用反引号。

## 五 边界与具名未办

- `perl -e 'use IPC::Run; ...'`、perl 模块里不带括号的 `open3 my $in, …` 未判（残留）。
- 运行期拼的命令（`my $c = "…"; open3(…, $c)`）按既有口径留作具名残留。
- 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
