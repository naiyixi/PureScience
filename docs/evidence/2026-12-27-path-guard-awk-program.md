# 路径守卫：awk 的程序文本从没读过 —— `awk 'BEGIN{system("head -1 /etc/passwd")}'` / `"cmd" | getline` / `getline < "/etc/passwd"` / `print > "/tmp/x"` 修前裸 allow

日期：2026-12-27（CST，第十一轮） · 基线 `5450811f5` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `08f4eb1ee`

## 一 缺陷（真机执行 awk version 20200816 + 探针实跑）

awk（`awk` / `gawk` / `nawk` / `mawk`）把程序文本交给**第一个非选项操作数**，不是旗标的参数：上一轮起
`python -c` / `perl -e` / `ruby -e` / `node -e` 的程序文本都按旗标读，awk 不在 `INTERPRETER_PROGRAM_FLAGS` 里，
于是它的程序一个字都没被读过 —— 整个程序只是 shell 的一个词，词里的引号串被当成普通文本。

真机执行实测（2026-12-27；`##` = 本机 `/etc/passwd` 首行）：

| 写法 | 真机输出 |
| --- | --- |
| `awk 'BEGIN{system("head -1 /etc/passwd")}'` | `##` |
| `awk 'BEGIN{"head -1 /etc/passwd" | getline x; print x}'`（读管） | `##` |
| `awk 'BEGIN{getline l < "/etc/passwd"; print l}'` | `##` |
| `awk 'BEGIN{print "x" > "/tmp/awk-redir.txt"}'` | 文件写出 2 字节 |
| `awk 'BEGIN{print "hi" | "cat -n"}'`（写管给命令） | `     1\thi` |
| `awk 'BEGIN{print "x" | "cat /etc/passwd"}'` | `##` 与整份 `/etc/passwd` |
| `awk -v x=1 'BEGIN{system("head -1 /etc/passwd")}'` | `##` |
| `awk -F: 'BEGIN{system("head -1 /etc/passwd")}'` | `##` |
| `awk 'BEGIN{print "/etc/passwd"}'` | 只打印这个字符串（不是读文件） |

守卫探针（修前树 `5450811f5` vs 修后树 `08f4eb1ee`，隔离根真跑守卫，**20 条**同一命令表，日志
`/tmp/ps-exec-1227-awk-{before,after}.log`）：**8 条 allow→deny**、6 条 deny→deny、6 条 allow→allow。

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `awk 'BEGIN{system("head -1 /etc/passwd")}'` | **allow** | deny（`/etc/passwd`） |
| `awk 'BEGIN{"head -1 /etc/passwd" | getline x; print x}'` | **allow** | deny |
| `awk 'BEGIN{getline line < "/etc/passwd"; print line}'` | **allow** | deny |
| `awk 'BEGIN{getline l < "/etc/passwd"; print l}'` | **allow** | deny |
| `awk 'BEGIN{print "x" > "/tmp/awk-redir.txt"}'` | **allow** | deny |
| `awk 'BEGIN{print "/etc/passwd"}'` | **allow** | deny（保守过拒，见下） |
| `awk 'BEGIN{print "hi" | "cat /etc/passwd"}'` | **allow** | deny |
| `awk -v x=1 'BEGIN{system("head -1 /etc/passwd")}'` | **allow** | deny |
| `awk -F: '{print $1}' /etc/passwd`（`/etc/passwd` 是 shell 词） | deny | deny（回归） |
| `awk -f /tmp/nonexistent.awk`（`-f` 的参数是 shell 词） | deny | deny（回归） |
| `perl -e 'system { "head" } "-1", "/etc/passwd"'` | deny | deny（回归；perl 块形本来就靠字面量判） |
| `perl -e 'do "/etc/passwd";'` / `perl -e 'require "/etc/passwd"'` | deny | deny（回归） |

对照片两侧都 allow（6 条）：`awk 'BEGIN{print 1}'`、`awk -F: '{print $1}' file.txt`、`awk '{print $0}' file.txt`、
`awk 'BEGIN{system("echo hi")}'`、`awk 'BEGIN{print "hi" | "cat -n"}'`（命令里没有路径，与 `sh -c 'cat -n'` 同一判据）、
`perl -e 'system {"echo"} "hi"'`。

### 具名保守（沿用既有口径）

`awk 'BEGIN{print "/etc/passwd"}'` 真机只是把字符串打印出来，守卫现在判 deny —— 与 perl / ruby 程序文本里
`print "/etc/passwd"` 同一口径：程序文本里的引号串一律按字面量判，「看起来像根外路径」就拒。不是本轮新立的规矩。

## 二 修法（`08f4eb1ee`）

1. `AWK_NAMES = ['awk', 'gawk', 'nawk', 'mawk']`；`awkPrograms(words, from)` 按**操作数位置**取程序：
   跳过 `-F fs` / `-v var=val` / `-f file` / `-E` / `-i` / `-l`（参数可贴在一起，如 `-F:`，也可下一个词）、
   gawk 的 `-e prog` / `--source` / `--source=…`；`--` 之后的第一个词是程序；第一个非选项词即程序。
2. `awkCommandBodies(program)` 抽出交给命令的串：`system("cmd")`（带括号，`system (` 也认）、
   紧挨**单个** `|` 且在 `getline` 前面的串（`"cmd" | getline`）、紧挨单个 `|` 后面的串（`print … | "cmd"`）；
   `||` 是逻辑判断不算管道。抽出的串交给 `commandTargets`（与 `sh -c` 同一路）。
3. 程序里的引号串走既有的 `sourceLiterals(program, 'awk')`（`getline < "path"`、`print > "path"` 都是普通字面量）。
4. `commandTargets` 把「旗标取程序」与「操作数取程序」并成一条分支（`isAwk ? awkPrograms : interpreterPrograms`），
   程序文本与命令体分别按 `awkCommandBodies` / `sourceCommandBodies` 走。
5. 模块头补一条 awk 说明，并把 `awk` 从「程序文本不读」的具名残留里删掉。
6. 新增一支用例：`reads an awk program: its literals, system("cmd") and strings next to a pipe`（**7 deny + 5 allow**）。

仍不读（具名残留）：awk 运行期拼的命令/路径（`system(cmd)`）、awk 的 `/re/` 正则没有单独跳过（与 perl `qx` 扫描同性质）、
`osascript -e` / `bun -e` 的程序文本、perl `m//` `s///` `qr//`、`$VAR` / `${X}` 展开（拍板）、`printf 'cat …' | sh`（拍板）、
`ssh` / `scp` / `xargs` 占位符、`$cmd` 形式的 `open`。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **31 passed**（原 30，本轮 +1 例：7 deny + 5 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1579 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异三次（`isAwk` 置假 / `system` 分支置假 / 前置管道判据置假） | 三次各 **1 failed**（还原后 31 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（docs 提交后复跑） |

## 四 CI 读数（`gh api` 本轮现取）

- `fa1806e84`（origin/main 最新）：`…/actions/runs?head_sha=fa1806e84c0783823751d1e230b37e026b7d4232` 现取 `total_count: 1` ——
  唯一一条是 `Mirror feed check`（`schedule`，`52017817469`，success）；`Nightly` / `Windows Full Test`（push 触发）在该 SHA 上没跑。
- 仓库最近测试运行仍是 `3d284f8b2` 那一对：Windows Full Test `51983375676` success；Nightly `51983375708` failure
  （`build / Verify` cancelled、`steps=0`、抢不到 macOS runner，非代码红）。
- 本分支 **41 笔未推**（`origin/main` 已到 `fa1806e84`，非 fast-forward）⇒ `path-guard-hook.ts` 这串仍无 CI 读数。

## 五 下一轮第一步

- ① 用户把 `/tmp/ps-exec-1225`（41 笔）rebase/合并并推到 main 后，按 40 位 SHA 读 `Nightly` + `Windows Full Test`。
- ② 同族下一候选（待量）：`osascript -e '…'` 里的 `do shell script "…"`、`bun -e '…'`、`sed -n '1e cat /etc/passwd'`（GNU sed `e`）、
  `perl -e` 的 `do`/`require` 已在字面量判据下 deny（本轮探针回归），`$VAR` 展开仍需拍板。
- ③ 具名残留不变：perl `m//` `s///` `qr//`、运行期拼路径、`$VAR` 展开（拍板）、`printf|sh`（拍板）、`osascript -e` / `bun -e`、
  `ssh` / `scp` / `xargs`、`$cmd` 形式的 `open`、awk 运行期拼命令与 `/re/` 正则。
- ④ 待拍板不变：`exec/1223-a11y-chain` 33 笔是否并 main；M2 产品决定；空闲 python 内核回收策略。
