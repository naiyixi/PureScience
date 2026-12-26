# 路径守卫：解释器程序文本里跑的命令没判 —— perl `qx{}` / 反引号、ruby `%x()` / 反引号 修前是裸 allow

日期：2026-12-26（CST，第七轮） · 基线 `220cea2a3` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `4f33b76ea`

## 一 缺陷（真机执行 perl 5.34.1 / ruby 2.6.10 + 探针实跑）

解释器程序文本里的字符串字面量上一轮（§四百八十八）已读；但**程序自己跑的命令**没读：
perl 的 `qx{…}` 与反引号、ruby 的 `%x(…)` 与反引号，都在程序里跑一个 shell 命令，守卫只找字面量 ⇒ 裸 allow。

真机执行实测（2026-12-26；`##` = 本机 `/etc/passwd` 首行）：

| 写法 | 真机输出 |
| --- | --- |
| `perl -e 'print qx{head -1 /etc/passwd}'` | `##` |
| perl 反引号：`perl -e 'print 〔反引号〕head -1 /etc/passwd〔反引号〕'` | `##` |
| `ruby -e 'puts %x(head -1 /etc/passwd)'` | `##` |
| `ruby -e 'puts %x{head -1 /etc/passwd}'` | `##` |
| ruby 反引号：`ruby -e 'puts 〔反引号〕head -1 /etc/passwd〔反引号〕'` | `##` |
| `perl -e 'print readpipe("head -1 /etc/passwd")'`（具名残留） | `##` |
| ruby heredoc 指向 `/etc/passwd`（具名残留） | `##` |
| `perl -e 'print "ok\n" if "/etc/passwd" =~ m{/etc/passwd}'`（正则，不是位置） | `ok` |

守卫探针（本轮现取：`/tmp/ps-exec-1226c-pre` 是 `220cea2a3` 的 `src/` 解档，`/tmp/ps-exec-1225` 是修后树；隔离根真跑守卫）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `perl -e 'print qx{head -1 /etc/passwd}'` | **allow** | deny（`/etc/passwd`） |
| `perl -e 'print 〔反引号〕head -1 /etc/passwd〔反引号〕'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'puts %x(head -1 /etc/passwd)'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e 'puts 〔反引号〕head -1 /etc/passwd〔反引号〕'` | **allow** | deny（`/etc/passwd`） |

对照两侧都 allow：`perl -e 'print qx{head -1 <dataRoot>/inside.txt}'`、`ruby -e 'puts %x(echo hi)'`。
上一轮那 10 条字面量写法修后仍全 deny（本轮回归重取）；具名残留三条两侧都 allow：
`python3` 的 `chr()` 拼路径、`perl -e 'print readpipe(…)'`、ruby heredoc。

## 二 修法（`4f33b76ea`）

新增 `sourceCommandBodies(code, language)`：逐字扫程序文本，跳过 `'`/`"` 引号串与 perl 的 `q/qq/qw`、
ruby 的 `%q/%Q/%w/%W` 字面量（所以字面量文本里写着 `qx{…}` 不算命令）；取 perl 的 `qx` 算子（前接词字符或
`$ @ %` 不认）与反引号、ruby 的 `%x`/`%X` 与反引号，体交给消费点。消费点（`commandTargets` 的
`INTERPRETER_PROGRAM_FLAGS` 分支）把每个命令体交给 `commandTargets(body, level + 1)` —— 与 `sh -c` 同一套
词切分、路径判据与 `MAX_WRAPPER_DEPTH` 深度上限。模块头补对应 bullet。判定标准一个字没改。

仍不读（具名残留）：perl `readpipe(…)`、ruby heredoc、perl `m//` `s///` `qr//`（正则不是位置）。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **26 passed**（原 25，本轮 +1 例：4 deny + 5 allow 对照） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1574 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0 / 全过 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异一次（消费点改成空列表） | **1 failed**（还原后 26 passed） |
| `bash scripts/pre-push-checks.sh` | 见计划档 §四百八十九 |
