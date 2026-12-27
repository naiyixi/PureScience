# 2026-12-27 perl open3 / open2 不带括号形（path-guard）

## 一 读数（本机现取，perl 5.34.1p210 / ruby 2.6.10 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1227-real2.log`）

上一节 §四百九十八 自己写下的具名残留「open3 不带括号形」这一格，真机实测（每条都打印 `##`，
即 /etc/passwd 首行；P1 那条在加 `print <$out>, $in` 的变体里同样打印 `##` 后跟 GLOB）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `perl -e 'use IPC::Open3; open3 my $in, my $out, my $err, "head -1 /etc/passwd"; print <$out>'` | allow | 打印 `##` |
| `perl -MIPC::Open2 -e 'open2 my $out, my $in, "head -1 /etc/passwd"; print <$out>'` | allow | 打印 `##` |
| `perl -e 'use IPC::Open3; my $pid = open3 my $in, my $out, my $err, "head -1 /etc/passwd"; print <$out>'` | allow | 打印 `##` |
| `perl -e 'use IPC::Open3; open3 my $in, my $out, my $err, "head -1 /etc/passwd"; print <$out>, $in'` | allow | 打印 `##` + GLOB |

同批实测、修前已经 deny 的（不需要改）：括号形 `open3(my $in, …, "head -1 /etc/passwd")`、
`open3(undef, …, "head -1 /etc/passwd")`、不带括号列表形 `open3 my … "head", "-1", "/etc/passwd"`
（字面量 `/etc/passwd` 被当路径判）、`perl -e 'system { "head" } "head", "-1", "/etc/passwd"'` 与
`exec { … }` 同形、`print readpipe("head -1 /etc/passwd")`，以及 ruby 的列表形
`system("head", "-1", "/etc/passwd")` / `exec` / `spawn` / `system(*[…])` /
`IO.popen([…])` / `Kernel::spawn("…")` / `open("|…")`。

修后仍 allow 的对照（真机确属「不是命令」或已具名残留）：`open3 my …, "head -1 <roots>/inside.txt"`
（根内路径）、`open2 my …, "echo hi"`、`my $c = "…"; open3 my …, $c`（运行期拼命令，具名残留）、
`perl -e 'print "open3 is a module"'`（只是字符串）。

**未复核**：`perl -e 'use IPC::Run; run("head -1 /etc/passwd")'` —— 本机 perl 5.34.1 未装
`IPC::Run`（`Can't locate IPC/Run.pm in @INC`），拿不到「真机打印 `##`」的读数，本轮不动它，
留给装了该模块的机器或下一次取证。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

`interpreterCommandCall` 里 perl `open2` / `open3` 那一支原来只在紧跟 `(` 时成立；不带括号时直接落到
「下一字符必须是引号」那条（`m` 不是引号 ⇒ 返回 null ⇒ 裸 allow）。现在把括号形与不带括号形收在一处：

- 新增 `perlBareArgumentList(text, from)`：从具名之后扫到语句的 `;` 或行尾（跳字符串字面量里的字符），
  把这一段当作实参表交给已有的 `perlModuleCallBodies`（切开实参 → 跳过句柄声明 → 从第一个引号串起
  逐个要求是字面量 → 以空格连成命令行交 `commandTargets`）。
- 分支条件从 `PERL_MODULE_HANDLE_CALLS.indexOf(name) >= 0 && text.charAt(j) === '('` 改为
  `PERL_MODULE_HANDLE_CALLS.indexOf(name) >= 0`，内部再按 `(` 与否选 `parenthesizedText` 或
  `perlBareArgumentList`。

新增用例 `judges perl open3 / open2 calls without parentheses`：5 deny（含带赋值与带尾随 `print` 的两形）
+ 4 allow（根内路径、无路径命令、运行期 `$c`、只是字符串）。

## 三 探针（修前 `6a5723ea6` vs 修后 `7bbaa7706`，28 条，日志 `/tmp/ps-exec-1227-open3bare-{cur,after}.log`）

**2 allow→deny / 14 deny→deny / 12 allow→allow**（合计 28 条）：

- allow→deny 2 条：表中前两条（不带括号 `open3`、`open2`）。
- deny→deny 14 条：括号形 open3 两形、不带括号列表形、`system { … }` 两形、`exec { … }` 一形、
  `readpipe` 一形、ruby 七形。
- allow→allow 12 条：`IPC::Run run("…")`（未复核残留）、根内路径五条、`echo hi` 四条、运行期 `$c`、
  `{ system => 1 }` 不是调用。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **37 passed**（原 36，本轮 +1 例） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1585 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异三次（去掉不带括号支 / 扫不到分号就停 / 名单去掉 open2） | 三次各 **1 failed**（还原后 37 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

坑（再记一次）：内嵌在 `pathGuardScript` 模板字面量里的源码里写 `'\n'` 会被模板先吃成真换行，
必须写 `'\\n'`（第一次改完 34 个用例全红在 `node --check` 的 `Invalid or unexpected token`）。

## 五 边界与具名未办

- `perl -e 'use IPC::Run; run("head -1 /etc/passwd")'` 仍未判，且本机无该模块 ⇒ 未复核（不写读数）。
- 运行期拼的命令（`my $c = "…"; open3 my …, $c`）按既有口径留作具名残留。
- 只有逗号分隔的多行/多语句实参表：不带括号扫描停在第一个 `;`，`open3 my …, "cmd"` 后面同一行再接
  `, …` 的情形按标量表达式解读，不另判。
- 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
