# 2026-12-28 perl 的正则算符 m// qr// s/// tr/// y//：模式里的引号被读成字符串开头（path-guard）

## 一 读数（本机现取，perl 5.34.1p210 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1228-real.log`）

上一节 §四百九十九 §六① 自己写下的具名残留「`perl m// s/// qr//` 形」这一格。真机实测（每条都打印 `##`，
即 /etc/passwd 首行，或整份文件）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `perl -e 'm{"}; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e "m{'}; system(\"head -1 /etc/passwd\")"` | allow | 打印 `##` |
| `perl -e 's{"}{x}g; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'tr{"}{x}; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'qr{"}; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e '$_="x"; $_ =~ m{"}g; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `perl -e 'm{"}; open my $f, "<", "/etc/passwd"; print <$f>'` | allow | 打印整份 /etc/passwd |

同批实测、修前已 deny（不动）：`perl -e '/"/; system("head -1 /etc/passwd")'`（裸 `/…/` 形）、
`perl -e '"x" =~ /"/; system("head -1 /etc/passwd")'`、`perl -e 'print "x" if "x" =~ m{(?{ system("head -1 /etc/passwd") })}'`、
`perl -e 'my $r = qr{(?{ system("head -1 /etc/passwd") })}; "x" =~ $r'`、
`perl -e '$_="x"; s{x}{system("head -1 /etc/passwd")}e'`（系统调用文本原样落在程序里，被 scan 撞到）。

修后仍 allow 的对照（真机确属「正则不是位置」或普通文本）：`perl -e 'print "x" if "x" =~ m{b}'`、
`perl -e '$_="abc"; s{b}{y}'`、`perl -e 'print "x" if "x" =~ m{/etc/passwd}'`、
`perl -e 'print "x" if "x" =~ m{head -1 /etc/passwd}'`、`perl -e 'print "x" if "x" =~ m{<根内>.txt}'`、
`perl -e 'my %h = (s => 1); print $h{s}'`。

## 二 定因

`m{…}` / `qr{…}` / `s{…}{…}` / `tr{…}{…}` 的定界符不一定是引号；模式里出现的 `"` 或 `'` 是**模式里的字符**，
不是字符串的开头。修前的扫描不认识这些算符的定界符，于是把模式里的引号读成双引号/单引号字面量的开头，
把「到下一个引号为止」的整段（含后面的 `system(...)` 与 `open …` 调用）当作字面量体跳过 ⇒ 裸 allow。

## 三 修法（`1e595d3c5`，只改 `path-guard-hook.ts` 与 `.test.ts`）

- 新增 `perlRegexLiteral(text, i)`：算子 `qr` / `tr` / `m` / `s` / `y`（前一个字符是词字符或 `$@%` 就不算算子；
  定界符不能是词字符或空白；空白后接 `#` 不算定界符；`= , ) ] } ;` 不作定界符，避免把哈希键 `s => 1` 读成算符），
  用既有的 `readDelimitedLiteral`（成对定界符嵌套、反斜杠转义）读模式体；`s` / `tr` / `y` 读两段（成对定界符时
  第二段要再遇到同一个开定界符）；紧跟的字母读成修饰符。
- 新增 `perlPatternCodeBlocks(body)`：从模式体里取出 `(?{ … })` / `(??{ … })` 的代码段（花括号配平、跳过引号字面量）。
- 两处扫描（`sourceLiterals` 与 `sourceCommandBodies`）的 perl 分支都加了这一步：模式体按「正则不是位置」跳过；
  模式里的 `(?{…})`/`(??{…})` 代码段与带 `e` 修饰的 `s///` 替换段**读回程序文本**再扫（所以修前已 deny 的四条不丢）。
- 模块头 124 行那条「perl's m// s/// qr// … still not read (named residual)」删掉，换成新的一段；`sourceLiterals`
  上方「Kept out: perl's m// …」同步改为「skipped as the patterns they are」。
- 新用例 `judges perl regex-quote operators whose pattern carries a quote, and the code a pattern runs`：
  12 deny（上表 7 条 + `(?{…})` ×2、`s///e` ×2、`s///e` 反斜杠斜线形）+ 8 allow。

## 四 探针（修前 `5d158af58` vs 修后 `1e595d3c5`，19 条，日志 `/tmp/ps-exec-1228-probe-{before,after2}.log`）

**6 allow→deny / 7 deny→deny / 6 allow→allow**（合计 19）：allow→deny = 上表前六条（七条里「open 读文件」
那条在探针之外、在用例里；探针里对应的 `m{根内路径}` 对照仍 allow）；deny→deny = `/"/` 裸形、`"x" =~ /"/`、
`(?{…})` ×2、`s///e`、`qx`、`system(`；allow→allow = 控制项、模式里含 `/etc/passwd` 与 `head -1 /etc/passwd`、
根内路径、`s{b}{y}`、`m{b}`。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **38 passed**（原 37，本轮 +1 例） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1586 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 4 次（① 不跳模式 ② 不扫模式里的代码段 ③ 去掉 `e` 修饰符那支 ④ 只在 `sourceLiterals` 不跳） | 各 **1 failed**（还原后 38 passed） |
| `bash scripts/pre-push-checks.sh` | 见下（本轮末跑） |

## 六 边界与具名未办

- 裸 `/…/`（没有 `m` 前缀的匹配算符）仍未读成模式；探针里两条该形在修前就已 deny，但那是别的规则撞上的，
  不算「已解析」。
- 不带 `e` 的 `s///` 替换段是字符串，不当位置读（与修前一致）。
- `perl -e 'use IPC::Run; run("…")'` 仍未判（本机无 IPC::Run 模块）⇒ 未复核，不写读数。
- 其余具名残留不变：运行期拼路径/命令、`$VAR` 展开（待拍板）、`printf|sh`（待拍板）、`osascript -e`（会话侧）、
  `ssh/scp`、`awk` 运行期拼命令、GNU `sed e`。
- 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
