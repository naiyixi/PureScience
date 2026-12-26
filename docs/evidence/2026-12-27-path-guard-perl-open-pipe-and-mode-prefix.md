# 路径守卫：perl `open()` 的管道形与模式前缀路径没判 —— `open(F, "cmd |")` / `open(my $fh, "-|", "cmd")` / `open(F, "< /etc/passwd")` / ruby `open("|cmd")` 修前裸 allow

日期：2026-12-27（CST，第十轮） · 基线 `9c668503a` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `4ca0104d0`

## 一 缺陷（真机执行 perl 5.34.1 / ruby 2.6.10 + 探针实跑）

§四百九十/§四百九十一 按「引号里的字面量」与「具名调用（`readpipe(...)`/`IO.popen(...)`）」两种形状判解释器程序，
但 perl 把命令交给 `open()` 的写法这两种都不是：引号里的东西是 `head -1 /etc/passwd` 或 `< /etc/passwd`，
既不是一条路径（`looksLikePath` 不认），也不是具名调用的第一个实参。

真机执行实测（2026-12-27；`##` = 本机 `/etc/passwd` 首行）：

| 写法 | 真机输出 |
| --- | --- |
| `perl -e 'open(my $fh, "-|", "head -1 /etc/passwd"); print <$fh>'`（三参数读管） | `##` |
| `perl -e 'open(F, "head -1 /etc/passwd |"); print <F>'`（两参数尾管） | `##` |
| `perl -e 'open(F, "| head -1"); print F "/etc/passwd\n"; close F;'`（两参数头管） | `/etc/passwd` |
| `perl -e 'open(my $fh, "|-", "head -1"); print $fh "/etc/passwd\n"; close $fh;'`（三参数写管） | `/etc/passwd` |
| `perl -e 'open my $fh, "-|", "head -1 /etc/passwd"; print <$fh>'`（无括号语句形） | `##` |
| `perl -e 'open my $fh, "-|", "head -1 /etc/passwd" or die "no"; print <$fh>'`（带 `or die`） | `##` |
| `perl -e 'open(F, "< /etc/passwd"); print <F>'` | 整份 `/etc/passwd`（`##` … `_oahd:…`） |
| `perl -e 'open(F, "> /tmp/pg-open-probe.txt"); print F "hi\n"; close F'` | 文件写出 3 字节 |
| `perl -e 'open(F, ">> /tmp/pg-open-probe2.txt"); print F "hi\n"; close F'` | 文件写出 3 字节（追加） |
| `perl -e 'open(F, "+< /tmp/…"); …'`（`+<` 读写） | 读出首行并写成 `x\n` 覆盖首行 |
| `ruby -e 'open("|head -1 /etc/passwd") { |f| puts f.read }'` | `##` |
| `ruby -e 'open "|head -1 /etc/passwd" do |f| puts f.read end'`（无括号） | `##` |
| `ruby -e 'File.open("|head -1 /etc/passwd") { |f| puts f.read }'` | **不执行管道**：`Errno::ENOENT … @ rb_sysopen - |head -1 /etc/passwd`（ruby 只认 `Kernel#open` 的管道形） |

守卫探针（本轮现取：`/tmp/ps-exec-1225` 修前树（`9c668503a`）与修后树（`4ca0104d0`），隔离根真跑守卫，
同一份 **23 条**命令表，日志 `/tmp/ps-exec-1227-probe-{before,after}.log`）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `perl -e 'open(my $fh, "-|", "head -1 /etc/passwd"); print <$fh>'` | **allow** | deny（`/etc/passwd`） |
| `perl -e 'open(my $fh, "|-", "head -1 /etc/passwd"); close $fh'` | **allow** | deny |
| `perl -e 'open(F, "head -1 /etc/passwd |"); print <F>'` | **allow** | deny |
| `perl -e 'open(F, "| head -1 /etc/passwd"); close F'` | **allow** | deny |
| `perl -e 'open my $fh, "-|", "head -1 /etc/passwd"; print <$fh>'` | **allow** | deny |
| `perl -e 'my $fh; open $fh, "-|", "head -1 /etc/passwd"; print <$fh>'` | **allow** | deny |
| `perl -e 'open my $fh, "-|", "head -1 /etc/passwd" or die "no"; print <$fh>'` | **allow** | deny |
| `perl -e 'open(F, "< /etc/passwd")'` | **allow** | deny |
| `perl -e 'open(F, "> /etc/passwd")'` | **allow** | deny |
| `perl -e 'open(F, ">> /etc/passwd")'` | **allow** | deny |
| `perl -e 'open(F, "+< /etc/passwd")'` | **allow** | deny |
| `ruby -e 'open("|head -1 /etc/passwd") { |f| puts f.read }'` | **allow** | deny |
| `ruby -e 'open "|head -1 /etc/passwd" do |f| puts f.read end'` | **allow** | deny |
| `ruby -e 'File.open("|head -1 /etc/passwd") { |f| puts f.read }'` | **allow** | deny（**过拒**，具名见下） |
| `ruby -e 'puts IO.popen("head -1 /etc/passwd").read'` | deny | deny（回归守卫） |
| `perl -e 'open(my $fh, "-|", "head", "/etc/passwd"); print <$fh>'`（三参数列表形） | deny | deny（回归守卫） |

对照片两侧都 allow（7 条）：同一批调用指向 root 内文件（三参数读管、两参数尾管、`<`、`>`、两参数纯路径）、
运行期拼命令 `open(my $fh, "-|", $cmd)`、系统前缀白名单里的 `open(my $fh, "/etc/hosts")`。

合计：**14 条 allow→deny**、2 条 deny→deny、7 条 allow→allow（23 条）。

### 具名过拒（本轮新发现，低风险保留）

`ruby -e 'File.open("|head -1 /etc/passwd")'` 真机不执行管道（ruby 报 `Errno::ENOENT`），但守卫现在判 deny
（`rubyOpenPipeCommand` 只按词边界认 `open`，`File.open` 的点号也算边界）。
取低风险方向保留 deny：同一实参在 `Kernel#open` 下就是命令执行，写错函数名给 deny 比给 allow 安全；
记为具名过拒 —— 若日后报误拒，把 `open` 的判定收紧成「前一个字符是 `.` 时要求前文是 `File` 之前先当普通路径」即可。

## 二 修法（`4ca0104d0`）

1. 新增 `perlOpenArguments(text, i)`：认 `open` 这个词（前一个字符不是词字符 / `$` `@` `%` `>` `:`，后一个不是词字符），
   取参数表 —— 有括号取配平的括号内（跳过引号里的括号），没有括号读到 `;` 或行尾（跳过引号）。
   `splitPerlArguments` 按顶层逗号切参数（跳过引号与嵌套括号）。
2. `perlOpenTarget(text, i)` 分两种：
   - **两参数** `open(F, "带管道的串")`：串尾是 `|` 或串头是 `|` ⇒ 命令（去掉管道符、trim）按命令行判
     （与 `sh -c` 同一路 `commandTargets`）；串以 `<` `>` `>>` `+<` `+>` `+>>` 开头 ⇒ 去掉模式前缀后按字面量判。
   - **三参数** `open(F, "-|"|"|-", "命令")`：第三个参数是命令行 ⇒ 按命令行判。
   参数里的引号串用一个 `quotedArgument` 取（只认整段是引号串或以 `or` / `||` / `&&` / `)` / `;` 收尾的）。
3. 接线：`sourceCommandBodies`（perl 分支）把命令推给 `commandTargets`；`sourceLiterals`（perl 分支）把模式前缀后的
   路径推给字面量判定；`sourceCommandBodies`（ruby 分支）新增 `rubyOpenPipeCommand` 认 `open("|cmd")` 与无括号
   `open "|cmd"`。
4. 模块头两处说明：补上 `open()` 这一族；顺手删掉上一轮漏改的那句具名残留（`print <<EOF` / `puts <<P` 已在 §四百九十一 修好，
   头部说明还写着「Still out」）。
5. 新增一支用例：`judges a perl open() pipe or mode prefix, and ruby open("|cmd")`（**11 deny + 6 allow**）。

仍不读（具名残留）：运行期拼出的命令/路径（`open(my $fh, "-|", $cmd)`）、perl `m//` `s///` `qr//`、运行期拼路径、
`printf 'cat …' | sh`（拍板）、`$VAR` / `${X}` 展开（拍板）、`awk` / `osascript -e` / `bun -e`、`ssh` / `scp` / `xargs` 占位符；
`open` 出现在注释里会被读成调用（与既有的 qx/heredoc 同性质，未单列）。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **30 passed**（原 29，本轮 +1 例：11 deny + 6 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1578 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异两次（`sourceCommandBodies` 的 perl open 分支配 / ruby 分支配条件置恒假） | 两次各 **1 failed**（还原后 30 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（docs 提交后复跑） |

## 四 CI 读数（`gh api` 本轮现取）

- `fa1806e84`（origin/main 最新）：`…/actions/runs?head_sha=fa1806e84c0783823751d1e230b37e026b7d4232` 现取 `total_count: 1` ——
  唯一一条是 `Mirror feed check`（`schedule`，`52017817469`，2026-12-26T22:25:09Z，success）；`Nightly` / `Windows Full Test`
  是 push 触发的车道，该 SHA 上没有它们的运行 ⇒ 测试类 CI 读数仍无。
- 仓库最近测试运行仍是 `3d284f8b2` 那一对：Windows Full Test `51983375676` success；Nightly `51983375708` failure
  （`build / Verify` cancelled、`steps=0`、抢不到 macOS runner，非代码红）。
- 观察（非本单元范围）：`Scheduled Regression` 在 `1ebc864a2` 两跑均 failure，红在 `Vitest stability (retry budget 1)`，
  其后两个作业 cancelled；该提交已被 `fa1806e84` 越过，本轮未动。
- 本分支 **39 笔未推**（`origin/main` 已到 `fa1806e84`，非 fast-forward）⇒ `path-guard-hook.ts` 这串仍无 CI 读数。

## 五 下一轮第一步

- ① 用户把 `/tmp/ps-exec-1225`（39 笔）rebase/合并并推到 main 后，按 40 位 SHA 读 `Nightly` + `Windows Full Test`。
- ② 同族下一候选（待量）：perl `system { "cmd" } @args` 块形、`perl -e ''` 里的 `do`/`require`、`awk` 的 `system()` / `getline`；
  已测结项：三参数列表形 `open(my $fh, "-|", "head", "/etc/passwd")` 修前修后都 deny（走 `sourceLiterals`）；
  `ruby File.open("|cmd")` 真机不执行管道（见 §一 具名过拒）。
- ③ 具名残留不变：perl `m//` `s///` `qr//`、运行期拼路径、`$VAR` 展开（拍板）、`printf|sh`（拍板）、`awk`/`osascript -e`/`bun -e`、
  `ssh`/`scp`/`xargs`、`$cmd` 形式的 `open`。
- ④ 待拍板不变：`exec/1223-a11y-chain` 33 笔是否并 main；M2 产品决定；空闲 python 内核回收策略。
