# 2026-12-30 中间转发段：`printf … | python3 -c 'import sys; sys.stdout.write(sys.stdin.read())' | bash` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node 22.22.3 / ruby / perl）

§五百一十八 收尾时登记的第一条候选（「中间转发段」）。守卫的管道判据从读者那一段往前找「谁把字面量
写出来」，路上只把 `tee / cat / grep / sed / head / tail / tr / cut / sort / uniq` 当成不改写正文的
透传段（`PIPELINE_TEXT_PASSTHROUGH`）；一段**一次性解释器程序只把标准输入转写到标准输出**的写法不在名单里，
往前找就断在那里，`body` 拿不到 ⇒ 裸 allow —— 而真机上这段程序原样把打印的 `head -1 /etc/passwd`
写进了后段那个 shell 的脚本。

真机 29 条探针（`/tmp/ps-exec-1250/cases.json`，逐条在真机 `bash -c` 上跑、`out=$(…)` 取 stdout）：

- **21 条 allow→deny、0 条 deny→allow**（修前 deny 1 / allow 28 → 修后 deny 22 / allow 7）；
- 21 条逐条真机打印 `/etc/passwd` 首行（本机那份首行即 `##`）；
- 修前唯一那条 deny 是 `F8`（`… > /tmp/zzout`，因为 `/tmp/zzout` 落在项目根外，与管道判据无关），修后仍 deny。

| #   | 命令（节选）                                                                                                 | 真机     | 修前  | 修后     |
| --- | ------------------------------------------------------------------------------------------------------------ | -------- | ----- | -------- |
| A1  | `printf '%s\n' 'head -1 /etc/passwd' \| python3 -c 'import sys; sys.stdout.write(sys.stdin.read())' \| bash` | 打印首行 | allow | **deny** |
| A2  | 同 A1，程序 `import sys; print(sys.stdin.read(), end="")`                                                    | 打印首行 | allow | **deny** |
| A3  | 同 A1，程序分两行（`import sys` 换行 `sys.stdout.write(…)`）                                                 | 打印首行 | allow | **deny** |
| A4  | 同 A1，程序末尾带 `;`                                                                                        | 打印首行 | allow | **deny** |
| B1  | `… \| node -e 'process.stdin.pipe(process.stdout)' \| bash`                                                  | 打印首行 | allow | **deny** |
| B2  | 同 B1，程序带 `;`                                                                                            | 打印首行 | allow | **deny** |
| B3  | 同 B1，`node --eval '…'`                                                                                     | 打印首行 | allow | **deny** |
| C1  | `… \| ruby -e 'puts $stdin.read' \| bash`                                                                    | 打印首行 | allow | **deny** |
| C2  | `… \| ruby -e 'print $stdin.read' \| bash`                                                                   | 打印首行 | allow | **deny** |
| C3  | `… \| ruby -e '$stdout.write($stdin.read)' \| bash`                                                          | 打印首行 | allow | **deny** |
| C4  | `… \| ruby -e 'puts STDIN.read' \| bash`                                                                     | 打印首行 | allow | **deny** |
| C5  | `… \| ruby -e '$stdout.write $stdin.read' \| bash`（无括号）                                                 | 打印首行 | allow | **deny** |
| D1  | `… \| perl -pe '' \| bash`                                                                                   | 打印首行 | allow | **deny** |
| D2  | `… \| perl -ne 'print' \| bash`                                                                              | 打印首行 | allow | **deny** |
| D3  | `… \| perl -lne 'print' \| bash`（`-l` 夹在旗标簇里）                                                        | 打印首行 | allow | **deny** |
| D4  | `… \| perl -pe ' ' \| bash`（程序是空格）                                                                    | 打印首行 | allow | **deny** |
| E1  | 同 A1，转发段后还有 `\| tee /dev/null \|` 再到 `bash`                                                        | 打印首行 | allow | **deny** |
| E2  | 同 A1，读者 `bash -s`                                                                                        | 打印首行 | allow | **deny** |
| E3  | 同 A1，读者 `\| ( bash )`                                                                                    | 打印首行 | allow | **deny** |
| E4  | 同 A1，读者 `sh`                                                                                             | 打印首行 | allow | **deny** |
| E5  | `echo 'head -1 /etc/passwd' \| cat \| ruby -e 'puts $stdin.read' \| bash`                                    | 打印首行 | allow | **deny** |

对照组（真机**没有**把打印的文本当程序跑 / 没有读者 / 转发改写 —— 修后仍 allow，修前也是 allow）：

| #   | 命令                                                                               | 真机                                                               | 守卫                                                 |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| F1  | `… \| python3 -c 'import sys; sys.stdout.write(sys.stdin.read().upper())' \| bash` | 打印首行（macOS 文件系统不分大小写，`HEAD -1 /ETC/PASSWD` 仍命中） | allow（**具名残留**：改写文本的转发段不认）          |
| F2  | `… \| python3 -c 'import sys; sys.stdout.write(sys.stdin.read() + "x")' \| bash`   | 打印首行                                                           | allow（**具名残留**：拼接）                          |
| F3  | `printf '%s\n' 'hello' \| python3 -c '…stdin.read()' \| bash`                      | `hello: command not found`                                         | allow（正确）                                        |
| F4  | 同 A1，读者 `grep x`                                                               | 无输出                                                             | allow（正确，读者不执行）                            |
| F5  | 同 A1，没有读者                                                                    | 打印文本                                                           | allow（正确）                                        |
| F6  | `… \| python3 -c 'import sys; sys.stdout.write("hi")' \| bash`                     | `hi: command not found`                                            | allow（正确）                                        |
| F7  | `… \| perl -ne 'print' \| wc -l`                                                   | `1`                                                                | allow（正确，读者不执行）                            |
| F8  | 同 A1，`… > /tmp/zzout`                                                            | 无输出                                                             | deny（路径在项目根外，与管道判据无关；修前修后一致） |

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `PASSTHROUGH_PROGRAMS`：四种语言「只把 stdin 写到 stdout」的程序文本白名单 —— python
   `import sys; sys.stdout.write(sys.stdin.read())`、`print(sys.stdin.read(), end="")`（带或不带 `import sys;`）、
   node `process.stdin.pipe(process.stdout)`、ruby `puts / print $stdin.read`、`$stdout.write($stdin.read)`、
   `puts STDIN.read` 等七条、perl 走旗标判（`-p` + 空程序，`-n` + `print`）。
2. `canonicalProgramText`：把程序文本按空白折叠、换行补成 `;`、单双引号归一后逐字比对（`end=''` 与 `end=""`
   同等；`;` 只在语句间留一个）。**这个文件整段是嵌在模板字面量里的**，所以新代码里一个反斜杠字面量都不用，
   全部按 `charCodeAt` 判（39 / 34 / 92 / 59 / 10 / 13）—— 与既有代码同一约定。
3. `perlLoopFlag(argv, start)`：读旗标簇里的 `p` / `n`（`-ne`、`-lne`、`-pe` 都认；`-e` 之后的那个词是程序，
   不再往后看）。
4. `interpreterPassthroughStage(text)`：词法与 `interpreterPrintedText` 同一套（`commandWordIndex` 跳前缀、
   `interpreterPrograms` 取 `-c` / `-e` / `--eval` 程序），返回这一段是不是纯转写。
5. `stageForwardsText(text)`：`PIPELINE_TEXT_PASSTHROUGH` 名单 ∪ 上面的解释器转写，`pipelinePrintTargets`
   往前找那一圈改用它（原来只看名单）。
6. 新用例 1 个 `it`（**21 deny + 7 allow**）；模块头注释的具名残留里删掉这一条、写清修法与剩下的三条残留。

## 三 回归与探针对照（本机现取）

| 项                                                                 | 条数 | 读数                                                                         |
| ------------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------- |
| 本轮探针（修前 / 修后）                                            | 29   | 21 allow→deny、0 deny→allow；修前 deny 1 / allow 28 → 修后 deny 22 / allow 7 |
| 回归 142 条（与前几轮同一份并集 `/tmp/ps-exec-1229-regress.json`） | 142  | **0 变化**（逐条 `diff` 为空）                                               |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 检查                                                                                             | 结果                                                                         |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `vitest run src/main/settings/path-guard-hook.test.ts`                                           | **51 passed**（50 + 新 1）                                                   |
| `vitest run src/main/settings`                                                                   | 105 passed + 1 skipped files / **1599 passed**（3 skipped）                  |
| prettier（两文件）                                                                               | `All matched files use Prettier code style!`                                 |
| eslint（两文件）                                                                                 | **0 error**                                                                  |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192）                                   | **EXIT=0**                                                                   |
| `tsc --noEmit -p tsconfig.web.json --composite false`                                            | **EXIT=0**                                                                   |
| 变异 3 次（① `stageForwardsText` 不看解释器转写 ② 删掉 node 那条白名单 ③ `perlLoopFlag` 返回空） | **3 killed**（各 `1 failed \| 50 passed`；恢复后 51 passed，源码逐字节还原） |
| `scripts/pre-push-checks.sh`                                                                     | **EXIT=0**                                                                   |

## 五 边界与具名残留

- **改写正文的转发段不认**：`sys.stdin.read().upper()`、`+ "x"`（F1 / F2 真机打印首行、守卫仍 allow）、
  `perl -pe 's/x/y/'`、`sed` 之外的变换（`tr` / `sed` 已在透传名单里，它们原样透传的写法照旧认）。要判得先
  有一个「文本怎么变」的模型，属另一族。
- **白名单以外的转写写法**：`sys.stdin.read().strip()`、逐块 `readline` 循环、`node` 的
  `process.stdin.on('data', …)`、`ruby` 的 `STDIN.each_line`、`perl -pe ''` 之外的选项组合（`-i`、`-0` 等）—— 不认。
- **非 `-c` / `-e` 给的程序**：heredoc / here-string 喂给解释器再 `| bash`（`python3 - <<'EOF' | bash`）这条
  管道里的转发不在这条路上，属 heredoc 那族（已有单独判据，本轮未动）。
- **`export -n X` / `unset X` 撤销导出**：另一方向的两条假阳性，仍未做。
- `cat <<< '/etc/passwd'` 既有假阳性，仍未做。
- 本分支 `exec/1225-release-record` 累计 **93 笔未合 main**（91 + 本轮 fix + docs），`origin/main` 已到
  `490e65502`（merge-base `1ebc864a2`，非 fast-forward）；该分支 SHA 上 `gh runs?head_sha=…` 仍
  `total_count=0`（无 CI 车道）⇒ 本轮无 CI 读数，用户 rebase / 开 PR 后按 40 位 SHA 读。
