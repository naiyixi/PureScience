# 路径守卫按空白切词、不判嵌套命令：`bash -c 'cat /etc/passwd'` 只靠「碎片里剩下的不闭合引号」才被挡，`echo 'see /etc/passwd'` 反被拒

日期：2026-12-26（CST） · 基线 `7d18e1ac6`（`v3.2.5` 已发布，本分支 14 笔已 rebase 到它） · 模块 `src/main/settings/path-guard-hook.ts`

## 一 缺陷（两块，互为因果）

生成的 `hooks/path-guard.cjs` 判一条 shell 命令时先按**空白与 `;|&()<>`** 无条件切词，再拿每个碎片的原文判路径。
shell 不是这样切词的：引号里的空白不切词，引号里的 `;|&()<>` 更不是分隔符。后果两个方向都有：

**（一）误拒：引号里的空白把一句话切成带斜杠的碎片。**

| 命令 | shell 会做什么 | 修前 |
| --- | --- | --- |
| `echo 'see /etc/passwd'` | 只打印一行字 | **deny**（`Refused: a quote the shell never closes…`） |
| `echo "path is /etc/foo"` | 只打印一行字 | **deny**（同上） |
| `git commit -m "fix: read /etc/hosts first"` | 提交一次 | **deny**（同上） |

**（二）真挡住的几条是碰巧：靠「碎片剩下一半是不闭合引号，且以斜杠开头」这条旁路。**

| 命令 | 修前 | 拒答理由 | 日志里的 target |
| --- | --- | --- | --- |
| `bash -c 'cat /etc/passwd'` | deny | `a quote the shell never closes…` | 半截词 `'/etc/passwd`（另一轮 §479 已记过这个形状） |
| `sh -c "cat /etc/passwd"` | deny | 同上 | 半截词 |
| `bash -lc 'cat /etc/passwd'` | deny | 同上 | 半截词 |
| `eval 'cat /etc/passwd'` | deny | 同上 | 半截词 |
| `python3 -c "open('/etc/passwd')"` | deny | `/private/etc/passwd is outside…` | `/etc/passwd`（**靠 `(` `)` 也是分隔符**才露出这一段） |
| `node -e "require('fs').readFileSync('/etc/passwd')"` | deny | 同上 | `/etc/passwd` |

也就是说：只换成「懂引号的词法」会把 `bash -c …`、`sh -c …`、`eval …`、`python3 -c …`、`node -e …`
**全部放行**（碎片不再被切开，剩下的整词是一句话或一段程序，不以 `/` 开头），而 `echo 'see /etc/passwd'`
这类误拒并不会自己好。两件事必须一起做，本轮就是这么做的。

## 二 设计分叉与本轮取值（记档）

「引号里的内容是**命令**、是**程序**、还是**普通字面量**」是一条需要拍板的线。本轮取**低风险且都不放宽**的一支：

1. **切词按 shell 的规则**：空白与 `; | & ( ) < >` 只在引号**外**断词；单引号、双引号、`$'…'`（含其中的反斜杠转义）
   都算词内。只有标点符号产生「分隔」标记（空白不产生，否则 `bash -c` 之间会隔着标记读不到下一个词）。
2. **嵌套命令行再判**：包装器的名单**故意很短**——POSIX shell 的六个名字（`sh` `bash` `zsh` `dash` `ksh` `fish`）
   加**单个连字符且带 `c` 的旗标**（`-c` / `-lc` / `-ec`，`--color` 这类双横线不认），外加 `eval`（把该段剩下的词拼回命令行）。
   递归深度上限 3。
3. **解释器程序文本读字符串字面量**：`python` / `python3`（`-c`）、`node`（`-e`）、`perl`（`-e`）、`ruby`（`-e`）
   的程序参数不是命令行，**只把它里面的单/双引号字面量当路径判**（`open('/etc/passwd')` → `/etc/passwd`）。
4. **具名残留（本轮不判，写进模块头）**：`xargs`、`find -exec`、`sudo`、`ssh host cmd`、`$(…)` 的参数文本，
   以及解释器在运行期拼出来的路径。这些要判得先拍板「哪些算包装器」，不做猜测。

## 三 修法（`src/main/settings/path-guard-hook.ts`）

| 新东西 | 做什么 |
| --- | --- |
| `shellWords(command)` | 懂引号的切词：单引号 / 双引号（认 `\` 转义）/ `$'…'`；空白结束词但不产生分隔标记，`; | & ( ) < >` 产生 `{ separator: true }`；未闭合引号带 `unterminated` |
| `decodedWord(item)` | 复用既有 `decodeShellWord`，返回解码值与「引号未闭合」标记 |
| `lastSegmentOf(value)` | 取词的最后一段（`/bin/bash` → `bash`），按字符码 47/92 判分界 |
| `sourceLiterals(code)` | 取一段程序文本里的单/双引号字面量（去引号，认反斜杠转义） |
| `commandTargets(command, depth)` | 在原判定之外：`eval` → 拼回命令行递归；shell 名 + `c` 旗标 → 取下一个词递归；解释器名 + 程序旗标 → 判其字面量。URL（`://`）与正则程序（`looksLikePattern`）照旧跳过 |

原有判定（`looksLikePath` / `startsWith('..')` / `hasParentSegment` / 未闭合引号具名拒答 / `path.resolve` → `realPath` → `inside`）一个字没改；
本轮只是**换了切词、多了三类递归入口**。模块头补了一条 bullet（含上面的具名残留名单）。

## 四 修后读数（本机现取：esbuild 打包生成器 + node 子进程喂真 stdin JSON）

| 命令 | 修后 | 拒答/日志里的位置 |
| --- | --- | --- |
| `bash -c 'cat /etc/passwd'` | deny | `{"tool":"Bash","target":"/etc/passwd","resolved":"/private/etc/passwd","decision":"deny"}` |
| `sh -c "cat /etc/passwd"` / `bash -lc 'cat /etc/passwd'` | deny | 同上的真实路径（不再是半截词） |
| `bash -c "bash -c 'cat /etc/passwd'"`（两层） | deny | 真实路径 |
| `eval 'cat /etc/passwd'` | deny | `target:"/etc/passwd"` |
| `python3 -c "open('/etc/passwd')"` | deny | `target:"/etc/passwd"`（不再是靠括号切出来的） |
| `node -e "require('fs').readFileSync('/etc/passwd')"` | deny | 同上 |
| `cat '/etc/pa ssword'` | deny | `Refused: /private/etc/pa ssword is outside this project scope`（按它真打开的那个文件判，不再是「引号不闭合」） |
| `cat '/etc/passwd`（真不闭合） | deny | `a quote the shell never closes…`（原样保留） |
| `echo 'see /etc/passwd'` / `echo "path is /etc/foo"` | **allow** | 误拒消失 |
| `git commit -m "fix: read /etc/hosts first"` | **allow** | 误拒消失 |
| `bash -c 'cat ./inside.txt'` / `sh -c 'ls ./notebooks'` | allow | 根内的嵌套命令行不被挡 |
| `python3 -c "print(1)"` / `node -e "console.log('ok')"` / `python3 script.py --out ./out.csv` | allow | 没有路径字面量 |
| `awk '/^ATOM/{print}' protein.pdb` | allow | 正则程序照旧不算位置 |
| `cat /etc/passwd` / `cat '/etc/passwd'` | deny | 对照组，与修前一致 |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，基 `7d18e1ac6`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **18 passed**（原 17，本轮 +1 例 / 19 条断言） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1566 passed**（3 skipped） |
| `eslint --no-cache`（三个文件：守卫、守卫用例、审查用例） | **0 problems** |
| `prettier --check` 三文件 | 全部通过 |
| `tsc --noEmit` node / web（`--composite false`，`NODE_OPTIONS=8192`） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher、9 文件 lint 0 problems） |

变异三次（每次跑完立即还原，还原后 18 passed）：

| 变异 | 结果 |
| --- | --- |
| ① `MAX_WRAPPER_DEPTH = 0`（不递归包装器） | 1 failed |
| ② `INTERPRETER_PROGRAM_FLAGS = {}`（不读解释器字面量） | 1 failed |
| ③ 切词不认引号（`c === 39 || c === 34` 分支失效） | 7 failed |

## 六 边界（具名未办）

1. **没有真 agent 回合读数**：判据是真 Bash 工具跑一次 `bash -c 'cat /etc/passwd'` 后决定日志出现
   `target:"/etc/passwd"`。本机内存压力仍高（`vm_stat` 空闲 4,381 页 ≈ 70 MB；swap 已用 17,566/18,432 MB），未启动 Electron，上面是
   「生成脚本真跑（node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」的口径具名立案。
2. **具名残留见 §二④**：`xargs` / `find -exec` / `sudo` / `ssh host cmd` / `$(…)` 的参数 / 运行期拼路径。
   `$VAR` / `${X}` 仍是上一轮那条 named residual（本轮没动；`echo $HOME` 仍放行）。
3. **Windows 读数取不到**：本机只给 POSIX 读数；切词与字符码判定不依赖平台，`Windows Full Test` 分片会再跑一遍。
4. **顺带收掉的另一条红**（单独一笔）：`Windows Full Test` @ `7d18e1ac6`（run `51818902857`）分片 3 唯一失败是
   `src/main/reviewer/orchestrator.test.ts > settles the Review row as an error when reviewer startup never
   finishes` 的 `EBUSY: resource busy or locked, unlink …/purescience.db` —— 那个用例建了 Prisma 客户端却没断开
   （全文件 12 个建、11 个断），Windows 上 afterEach 删临时目录被句柄挡住。补 `await client.$disconnect()` 后
   12/12 配平，本地 17 passed。
5. **主分支上另一条红与本轮无关**：`Nightly` `51818902920`（`7d18e1ac6`）红在 `Build macos-arm64` **cancelled**
   （runner 没抢到机器），不是代码。
