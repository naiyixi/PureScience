# 路径守卫：裸 TAG 的 heredoc 体没判 —— perl `print <<EOF` / ruby `puts <<P` 无 `~` 或 `-` 时修前裸 allow

日期：2026-12-27（CST，第九轮） · 基线 `1005b784c` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `8d7eb19e6`

## 一 缺陷（真机执行 perl 5.34.1 / ruby 2.6.10 + 探针实跑）

§四百九十 让 `readHeredoc` 读 `<<~TAG` / `<<-TAG`（以及 `<<` 起表达式时的 `<<TAG`），但**不带 `~`/`-` 的
`<<TAG` 只要前面是一个词字符就整条放弃**（为了不把 ruby 的 append 运算符 `a <<b` 读成 heredoc）。结果：
`print <<EOF`（perl）与 `puts <<P`（ruby）这两种最常见的 heredoc 声明，守卫从来没读过它们的体。

真机执行实测（2026-12-27；`##` = 本机 `/etc/passwd` 首行）：

| 写法 | 真机输出 |
| --- | --- |
| `ruby -e 'puts File.read(<<P.strip).lines.first` / `/etc/passwd` / `P'` | `##` |
| `ruby -e 'x = <<P` / `/etc/passwd` / `P` / `puts File.read(x.strip).lines.first'` | `##` |
| `perl -e 'my $x = <<EOF;` / `/etc/passwd` / `EOF` / `print $x'`（只打印字面量，不读文件） | `/etc/passwd` |
| `perl -e 'print <<EOF;` / `/etc/passwd` / `EOF'`（只打印字面量，不读文件） | `/etc/passwd` |
| `ruby -e 'puts <<P` / `/etc/passwd` / `P'`（只打印字面量，不读文件） | `/etc/passwd` |
| `ruby -e 'a=[]; a <<"x"; puts a'`（append 运算符，不是 heredoc） | `["x"]` |
| `ruby -e 'a=[]; b=1; a <<b; puts a'`（append） | `[1]` |
| `perl -e 'print 1<<3'`（移位运算符，数字不是 TAG） | `8` |

守卫探针（本轮现取：`/tmp/ps-exec-1225` 修前树（`1005b784c`）与修后树，隔离根真跑守卫，同一份 14 条命令表）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `perl -e 'print <<EOF;` 体 `/etc/passwd` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'puts <<P` 体 `/etc/passwd` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'puts File.read(<<P.strip)...'` 体 `/etc/passwd` | deny | deny（回归守卫） |
| `ruby -e 'x = <<P` 体 `/etc/passwd` | deny | deny（回归守卫） |
| `perl -e 'my $x = <<EOF;` 体 `/etc/passwd` | deny | deny（回归守卫） |

对照两侧都 allow（12 条）：body 指向 root 内文件的 `print <<EOF` / `puts <<P`、body 无路径的 `hello`、
ruby append `a <<"x"` 与 `a <<b`、移位 `perl -e 'print 1<<3'` 与 `ruby -e 'puts 1<<3'`。

## 二 修法（`8d7eb19e6`）

1. `readHeredoc(text, i)`：不带 `~`/`-` 时，前面是词字符 / `)` / `]` / `}` / 引号 / 反引号的情况不再**立刻**
   `return null`，改记 `ambiguous = true` 继续找终结符行：找到就是 heredoc（`print <<EOF`、`puts <<P`），
   遍历完没有终结符行才 `return null`（append 运算符没有终结符行）。
2. 判断标准一个字没改：唯一的改动是「形式与 append 同形的 heredoc 由终结符行决定」；模块头那段说明改写成
   现在这条判法，并把上一轮写下的具名残留（`print <<EOF` / `puts <<P`）删掉。
3. `sourceLiterals` / `sourceCommandBodies` 无需改动 —— 它们都走 `readHeredoc`，体与可插值 `#{…}` 段沿用上一轮。

仍不读（具名残留）：perl `open(F, "-|", "cmd")` 与 `open(F, "cmd |")` 管道形（本轮已量：两侧都 allow）、
perl `m//` `s///` `qr//`、运行期拼路径、`printf 'cat …' | sh`（拍板）、`$VAR` / `${X}` 展开（拍板）、
`awk` / `osascript -e` / `bun -e`、`ssh` / `scp` / `xargs` 占位符。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **29 passed**（原 28，本轮 +1 例：3 deny + 8 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1577 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0 / 全过 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0**（0 行输出） |
| 变异一次（`ambiguous` 的写法恢复成修前的立刻 return） | **1 failed**（还原后 29 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 CI 读数（`gh run list` 现取）

- `3d284f8b2`（origin/main，会话 12-26 17:34Z）：**Windows Full Test `51983375676` success**；**Nightly
  `51983375708` failure** —— 唯一红是 `build / Verify` **cancelled、`steps=0`、`runner_name=""`、
  17:34:36Z→17:49:37Z 正好 15 分钟**（抢不到 macOS runner），其余作业 `skipped`，`publish` skipped ⇒
  基础设施问题，不是这一笔代码的红。
- `fa1806e84`（origin/main 最新，会话 12-26 17:42Z 前）：`gh api …?head_sha=fa1806e84…` 现取 `total_count: 0`
  ⇒ 尚无任何 CI 读数（未触发或未排队）。
- `bb5f8b7c5`：Windows Full Test `51965824886` success；Nightly `51965824924` failure（同上：macos-arm64 抢不到 runner）。
- 本分支 36 笔未推（`1005b784c` 之上多本轮 fix 一笔）⇒ `path-guard-hook.ts` 这一串变更仍无 CI 读数。

## 五 下一轮第一步

- ① 用户把 `/tmp/ps-exec-1225`（36 笔，`origin/main` 已到 `fa1806e84`，非 fast-forward）rebase/合并并推到 main 后，
  按 40 位 SHA 读 `Nightly` + `Windows Full Test`（`path-guard-hook.ts` 这串第一次进 CI）。
- ② 同族下一候选（本轮已量，两侧都 allow）：`perl -e 'open(my $fh, "-|", "head -1 /etc/passwd"); print <$fh>'`
  三参数管道形（真机输出 `##`），以及两参数 `open(F, "cmd |")`。
- ③ 具名残留不变：perl `m//` `s///` `qr//`、运行期拼路径、`printf|sh`（拍板）、`$VAR` 展开（拍板）、
  `awk`/`osascript -e`/`bun -e`、`ssh`/`scp`/`xargs`。
- ④ 待拍板不变：`exec/1223-a11y-chain` 33 笔是否并 main；M2 产品决定；空闲 python 内核回收策略。
