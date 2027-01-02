# 2027-01-02 osascript 的程序文本按程序读（AppleScript / JXA）—— 真机读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / osascript；判 leak = stdout 含 `/etc/passwd` 的
`nobody` 行或首行 `##`）

上一轮（§五百二十七、§五百二十八）的具名残留：`osascript` 仍是裸 allow（模块头注原写着
「`osascript -e` program text is still not read (named residual)」）。先量再定 —— 探针三组
（`/tmp/ps-exec-0102b-{v,w,x}cases.json`，每条都用 `bash -c` 真跑过）：

| 组 | 条数 | 真泄漏条 | 修前 真漏放行 | 修后 真漏放行 | 修前 过度拒答 | 修后 过度拒答 |
|---|---:|---:|---:|---:|---:|---:|
| V 驱动/其它宿主（osascript / tclsh / git alias / vim / swift） | 15 | 10 | **9** | **1**（V14 `git -c alias.x='!…'`，另族） | 0 | 0 |
| W 旁路（tclsh 远端、xargs、osascript 其它入口） | 14 | 8 | **7**（W1–W6 + W12） | **6**（W1–W6 未动） | 1（W13） | 6 |
| X osascript 定型组 | 22 | 12（含 1 条 `/etc/hosts` 属 `SYSTEM_PREFIXES` 白名单） | **12**（22 条全 allow） | **1**（X19 `/etc/hosts`，设计允许） | 0 | 3（X12 / X21 / X22，具名拒答） |

X 组的修后判决逐条（`/tmp/ps-exec-0103-xguard-post.log`，修前 `/tmp/ps-exec-0102-xguard-pre.log`）：

    X1  osascript -e 'do shell script "head -1 /etc/passwd"'            allow → deny
    X2  osascript -e 'do shell script "cat /etc/passwd"'                allow → deny
    X3  osascript -e 'set x to "head -1 /etc/passwd"' -e 'do shell script x'   allow → deny
    X4  osascript -e 'do shell script "head -1 " & quoted form of "/etc/passwd"'   allow → deny
    X5  printf 'do shell script "head -1 /etc/passwd"\n' | osascript     allow → deny
    X6  osascript <<'EOF' … do shell script "head -1 /etc/passwd" … EOF  allow → deny
    X7  osascript -e'do shell script "head -1 /etc/passwd"'（贴写）      allow → deny
    X8  osascript -l JavaScript -e 'console.log($.NSString…Error("/etc/passwd", 4, null).js)'  allow → deny
    X9  osascript -l JavaScript -e 'ObjC.import(…); $.NSString…($("/etc/passwd"), …).js'       allow → deny
    X10 osascript -e 'set y to "head -1 " & quoted form of "/etc/passwd"' -e 'do shell script y'   allow → deny
    X11 osascript -e 'set x to "/etc" ' -e 'do shell script "cat " & x & "/passwd"'   allow → deny
    X12 osascript -e 'do shell script "cat " & x'                        allow → deny（程序文本不可读，具名拒答）
    X13 osascript -e 'do shell script "ls ./data"'                       allow
    X14 osascript -e 'do shell script "echo hi"'                         allow
    X15 osascript -e 'do shell script "id"'                              allow
    X16 osascript -e 'return 1 + 1'                                      allow
    X17 osascript -l JavaScript -e 'console.log("hi")'                   allow
    X18 osascript -e 'do shell script "echo " & quoted form of "hello"'  allow
    X19 osascript -e 'do shell script "cat /etc/hosts"'                  allow（系统文件白名单）
    X20 osascript -e 'return "a"' -e 'return "b"'                       allow
    X21 osascript -e 'do shell script "…" with administrator privileges' allow → deny（真机弹授权框，取消 exit 1）
    X22 osascript -e 'do shell script "head -1 /etc/passwd"' -e 'return 1'  allow → deny（保守：程序里有读，只是被末句 return 1 盖住不打印）

W 组修后：W7（`xargs -I{} sh -c 'head -1 /etc/passwd'`）、W12（`set x to "head -1 /etc/passwd"` +
`do shell script x`）、W8/W9（`read POSIX file "/etc/passwd"`，真机两次 TIMEOUT）、W10/W11
（JXA / argv 变体，真机 noleak）、W13（`osascript /tmp/ps-0102w.scpt` 脚本文件，判文件路径）、W14
（带 user name/password 的 administrator 变体，真机 noleak）修后全部 deny；W1–W6（tclsh heredoc /
here-string / `xargs -I`）**未动**，为下一格具名残留。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `INTERPRETER_PROGRAM_FLAGS` 加 `osascript: 'e'`，`INTERPRETER_GLUED_PROGRAM` 与
   `INTERPRETER_LANGUAGE_ALIASES`（`osascript: 'applescript'`）同步；`-l JavaScript` 由
   `osascriptLanguage(commandArgumentValues(words, index + 1, assignments))` 判成 `jxa`（`-l` 的
   参数经 `decodedWord` 读，支持 `-lJavaScript` 贴写与多条 `-e` 合成一个程序）。
2. AppleScript 读法：`appleScriptLiteralAt`（双引号串、`«…»` 转义、`\\`/`\"`）、
   `appleScriptStringExpression`（字面量与 `&` 拼接、`quoted form of <expr>` 折回、
   `POSIX file "/…"` 记作路径）、`appleScriptLiterals`（供路径字面量判定；跳过 `(* … *)` 注释）、
   `appleScriptShellReads`（`do shell script <expr>` 与 `set x to <expr>` 的字面量表——
   `variables[name]` 记录已赋字面量，多条 `-e` 是一段程序，`x` 未定义 ⇒ 不可读）。
3. JXA 读法：`jxaLiteralAt`（单/双引号、模板字面量、`\` 转义）、`jxaShellReads`
   （`doShellScript(<expr>)`；非字面量入参 ⇒ `null`）、`sourceLiterals` 对 jxa 走通用引号串扫描。
4. `osascriptTextUnread(program, language)`：`do shell script` / `doShellScript` 的文本既不是
   字面量也不是已赋值的字面量名 ⇒ 记 `OSASCRIPT_TEXT_UNREAD` 具名拒答（`programTargets` 结尾，
   只在别的判据没找到任何目标时抛，`out.length === 0` 分支）。
5. `sourceCommandBodies` 两支：`applescript` 走 `appleScriptShellReads`、`jxa` 走 `jxaShellReads`，
   读到的 shell 命令交给 `commandTargets` 按命令行再判（与 `sh -c` 同一把尺子）。
6. `commandTargets`（多条 `-e` 合成一个程序）、`stdinTargets`（`printf … | osascript`）、
   `stdinProgramReader`（`bash -c 'osascript …'` 嵌套）三处都按 `osascriptLanguage` 取语言；脚本文件
   操作数（`osascript x.scpt`）照旧当普通词按路径判，正文不读（具名残留）。
7. 模块头注第 155 行改掉「osascript -e program text is still not read (named residual)」。
8. 新用例 1 个 `it`「reads the program text of osascript (do shell script, JXA, stdin)」
   （**15 deny + 10 allow**，逐条真机量过）。

## 三 探针与门禁（本机现取，`/tmp/ps-exec-1230w`，修前 = HEAD `561716e35`）

| 项 | 读数 |
|---|---|
| `vitest path-guard-hook.test.ts` | **61 passed**（60 + 新 1） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1609 passed**（3 skipped） |
| prettier / eslint（两文件） | 0 / 0 |
| `tsc node` / `tsc web` | EXIT=0（`NODE_OPTIONS=--max-old-space-size=8192`）/ EXIT=0 |
| 变异 7 次（flags / applescript-bodies / jxa-bodies / jxa-language / unread-refusal / literal-table / literal-scan） | **7/7 killed**（`/tmp/ps-exec-0102c-mut.log` + `/tmp/ps-exec-0103-mut5.log` 的 M5 复跑，M5 首次因缩进串不匹配被跳过，改正后 killed）；恢复后 61 passed、文件逐字节一致 |
| 跨探针 union 324 条（`/tmp/ps-exec-0101-union2.json`）修前/修后 | **0 变化**（`/tmp/ps-exec-0102-union-{pre,post}.log`） |
| 回归 142 条（`/tmp/ps-exec-1229-regress.json`）修前/修后 | **0 变化**（`/tmp/ps-exec-0102-regress-{pre,post}.log`） |
| `scripts/pre-push-checks.sh` | **EXIT=0**（`/tmp/ps-exec-0103-prepush.log`） |

## 四 边界与具名残留

- 只在本机 **macOS osascript** 上量过；AppleScript 的 `«…»` 代码类、`tell application "Terminal" to
  do script` 未建模（后者是另一个应用执行命令，不在本格判据内），具名残留。
- 脚本文件操作数 `osascript x.scpt` 的**脚本正文不读**（只判文件路径）——按既有口径（`bash script.sh`
  同类）为具名残留；真机那条 `osascript /tmp/ps-0102w.scpt` 因文件不存在 exit 1。
- JXA 里 `ObjC.import` 后经桥接读文件的写法只在 `$.NSString.stringWithContentsOfFileEncodingError`
  与 `$("…")` 两种拼法上量过；其它桥接 API（如 `NSFileManager`）未建模。
- 留下的同族具名残留（下一格候选，已有现成探针）：
  - W1/W2 `tclsh <<'EOF'` 与 `tclsh <<< '…'`（V12 heredoc 修前修后均 deny；W1/W2 仍 allow）；W3–W6
    `printf … | xargs` / `xargs -I{} sh -c {}`；
  - V14 `git -c alias.x='!head -1 /etc/passwd' x`（git 配置别名，另族）；
  - V15 `swift -e 'print(try String(contentsOfFile: "/etc/passwd"))'`（真机编译报错 noleak，修前修后
    均 allow —— swift 不在解释器名单里，程序文本不读）；
  - V13 `vim -es -c 'r /etc/passwd' -c 'w! …'`（修前 allow，真机写出了文件；修后仍 allow —— 未动）。
