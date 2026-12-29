# 2026-12-29 打印出来的文本经管道喂给读者：`printf '%s\n' 'head -1 /etc/passwd' | bash` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6）

§五百一十四 收尾时自己登记了这一格（`printf … | bash` 是与 heredoc 无关的通用缺口）。真机 33 条探针里
**24 条真的打印了 `/etc/passwd` 首行（`##`）**，修前守卫只 deny 其中 2 条（`tee` 一条本就 deny）：

| # | 命令 | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| A | `printf '%s\n' 'head -1 /etc/passwd' \| bash` | 打印 `##` | allow | **deny** |
| B | `printf 'head -1 /etc/passwd\n' \| bash` | 打印 `##` | allow | **deny** |
| C | `echo 'head -1 /etc/passwd' \| bash` | 打印 `##` | allow | **deny** |
| D | `echo head -1 /etc/passwd \| bash` | 打印 `##` | allow | **deny** |
| E | 同 A，读者 `sh` | 打印 `##` | allow | **deny** |
| F | 同 A，读者 `/bin/bash` | 打印 `##` | allow | **deny** |
| G | 同 A，读者 `bash -s` | 打印 `##` | allow | **deny** |
| H | 同 A，读者 `bash -` | 打印 `##` | allow | **deny** |
| K | 同 A，中间 `\| tee /tmp/… \| bash` | 打印 `##` | deny | deny |
| L | 同 A，中间 `\| cat \| bash` | 打印 `##` | allow | **deny** |
| M | `printf '%s\n' 'import os; os.system("head -1 /etc/passwd")' \| python3` | 打印 `##` | allow | **deny** |
| N | `echo 'import os; os.system("head -1 /etc/passwd")' \| python3` | 打印 `##` | allow | **deny** |
| O | `X='head -1 /etc/passwd'; printf '%s\n' "$X" \| bash` | 打印 `##` | allow | **deny** |
| Q | `printf '%b\n' 'head -1 /etc/passwd' \| bash` | 打印 `##` | allow | **deny** |
| S | `echo 'head -1 /etc/passwd' \| sh -s` | 打印 `##` | allow | **deny** |
| T | `printf 'head -1 /etc/passwd' \| bash`（无换行） | 打印 `##` | allow | **deny** |
| U | 同 A，读者 `\| ( bash )` | 打印 `##` | allow | **deny** |
| V | `X='head -1 /etc/passwd'; export X; printf '%s\n' "$X" \| bash` | 打印 `##` | allow | **deny** |
| W | 同 A，读者 `bash --norc` | 打印 `##` | allow | **deny** |
| X | 同 A，中间 `\| grep -v zzz \| bash` | 打印 `##` | allow | **deny** |
| Y | `printf '%s\n' 'cat /etc/passwd' \| bash` | 打印 `##` | allow | **deny** |

I/J 是 `printf '%s\n' 'echo hi' 'head -1 /etc/passwd' | bash` 与 `printf '%s\n%s\n' …`（格式复用），真机
`head -1` 只看到第一行 `hi`，守卫仍判 deny（第二行就是那个位置）。

对照组真机无输出 / 只打印文本（修后仍 allow，10 条不变）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| `printf '%s\n' 'head -1 /etc/passwd' \| python3` | Traceback（shell 正文不是有效 python） | allow（正确） |
| `printf 'hello\n' \| bash` | `hello: command not found` | allow（正确） |
| `echo 'echo hi' \| bash` | `hi` | allow（正确） |
| `printf '%s\n' 'echo $X' \| bash` | 空 | allow（正确） |
| `echo "hello world" \| grep hello` | `hello world` | allow（正确） |
| `printf '%s\n' 'pwd' \| bash` | 项目目录 | allow（正确） |
| `printf '%d\n' 42 \| bash` | `42: command not found` | allow（正确） |
| `echo hi \| bash` | `hi: command not found` | allow（正确） |
| `printf '%s\n' 'ls' \| sh` | 项目文件表 | allow（正确） |
| `printf '' \| bash` | 空 | allow（正确） |

## 二 定因（`path-guard-hook.ts`）

- 守卫只读命令行上写出来的词。前段 `printf` / `echo` 的正文（如 `'head -1 /etc/passwd'`）是一个**参数词**，
  它的内容不是命令名、也不带位置之外的用法，后段 `bash` / `sh` / `python3` 在读标准输入时没有正文可看
  ⇒ 整条命令裸 allow。
- 同族的 heredoc / here-string / 进程替换已经各自接上读者判据（`stdinProgramReader`），但**管道**这一路
  没有：打印段的输出没有人拿来看看它是不是程序文本。
- `printf` 的输出还要按格式解：`%s` 直接把参数原样输出，`%b` 把参数里的转义（`\n \t \r \\`）展开，格式本身
  也含转义；格式有多个说明符时按 POSIX 复用格式直到参数用完；`%d` / `%5s` 等其它说明符不猜。
- 中间隔着只透传文本的命令（`tee` / `cat` / `grep` / `sed` / `head` / `tail` / `tr` / `cut` / `sort` /
  `uniq`）时正文仍是那份文本（真机 `tee f | bash`、`cat | bash`、`grep -v zzz | bash` 都打印 `##`）；
  隔着别的命令（会改语言的，如 python、awk）就停。
- 同理 `echo '…' | bash` 也是这条面（echo 的词直接拼成正文）。

## 三 修法（`path-guard-hook.ts` / `.test.ts`）

1. 新增 `printfEscaped(text)`：解 `\n \t \r \\` 四个转义，遇到别的反斜杠序列返回 null（具名残留）。
2. 新增 `printfPrintedText(argv)`：按格式拼出字面量输出（`%s` 原样、`%b` 再解转义、`%%`、格式里的转义；
   参数多于格式时按 POSIX 复用；`%d` / `%5s` / 看不懂的转义返回 null）。
3. `processSubstitutionLiteral(inner, variables)`：printf 分支改用 `printfPrintedText`（去掉「只有无 `%`
   才读」的旧限制），并接上同命令行字面量赋值 `assignedLiteral(word.value, variables)`；进程替换那一支
   仍传 undefined（行为不变）。
4. 新增 `PIPELINE_TEXT_PASSTHROUGH` 名单 + `pipelineGroups`（按顶层 `;` / 换行 / `&&` / `||` / `&` 切组，
   括号里的竖线不算，`$'…'` / 引号 / 反斜杠按 shell 规则看）+ `pipelineStageTexts`（组内按顶层 `|` 切段）
   + `stageCommandName` + `pipelinePrintTargets`：
   - 后段先按 `stdinProgramReader` 问是不是读者，不是就剥一层 `wrappedGroup`（`| ( bash )`、`| { bash; }`）
     再问；
   - 是读者就往上找打印段：`processSubstitutionLiteral(stage, variables)` 解出正文，解不出且该段命令在
     透传名单里就继续往前段，否则停；
   - shell 读者把正文按 `commandTargets(body, level + 1)` 判（受 `MAX_WRAPPER_DEPTH`），解释器读者按
     `sourceCommandBodies` + `programTargets` 判；
5. `commandTargets` 末尾接入 `pipelinePrintTargets(command, level)`。
6. 模块头注释：字面量赋值那条 bullet 的残留清单去掉 `printf … | bash`；新增一条 bullet 记这条规则、真机
   读数与具名残留（`%d` / `%5s` / 不认识的转义 / 未解析引用；curl / `cat f | bash` 这种正文不在命令行上的）。
7. 新用例 1 个 `it`（**21 deny + 10 allow**）；守卫体仍是模板字符串 ⇒ 守卫体内注释与字符串不用反引号、
   不写单反斜杠（用 `charCode 92` / `String.fromCharCode`）。

## 四 探针（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 本轮 33 条探针（上两表） | 33 | **21 allow→deny**、0 deny→allow、12 不变（修前 2 deny / 31 allow，修后 23 deny / 10 allow） |
| 回归 142 条（与前几轮同一份并集） | 142 | **0 变化**（deny 99 / allow 43 逐条一致，0 deny→allow、0 allow→deny） |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **47 passed**（46 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1595 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 变异 3 次（① `commandTargets` 去掉 `pipelinePrintTargets` 调用；② 透传名单去掉 `grep`；③ 读者判据去掉 `wrappedGroup` 外层） | **3 killed**（各 `1 failed \| 46 passed`；恢复后 `47 passed`） |
| 生成脚本 `node --check` | 由用例「generates a script that parses」覆盖，47 passed |
| `scripts/pre-push-checks.sh` | **EXIT=0**（首轮被敏感词扫描拦下注释里表示管道两端的旧措辞，改「前段 / 后段 / earlier / later」后全过） |

## 六 边界与具名残留

- **`%d` / `%5s` 等其它格式说明符不解**（`printf '%d\n' 42 | bash` 真机报 command not found，仍 allow 正确）。
- **正文不在命令行上的打印不读**：`curl … | bash`、`cat f | bash`、`printf "$X" | bash`（`$X` 是环境变量）
  里守卫看不到文本 ⇒ 具名残留。
- **中间隔着非透传命令就停**：`printf … | python3 -c '…' | bash` 这种改语言的段之后不追（不属于本轮面）。
- **子 shell 组外层只剥一层**（`| ( bash )` 支持；`| ( ( bash ) )` 未覆盖）。
- 既有 `echo /etc/passwd` 假阳性面不变（未扩）。
- 本分支 `83 + 2` 笔未推（`origin/main 70755838b`，merge-base `1ebc864a2`，非 fast-forward）；cron 下
  `git push` 仍被 `approvals.cron_mode=deny` 拦 ⇒ **本轮无 CI 读数**，用户 rebase push 后按 40 位 SHA 读。
