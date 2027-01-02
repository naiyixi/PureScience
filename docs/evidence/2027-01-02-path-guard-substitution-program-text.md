# 2027-01-02 程序文本来自命令替换时拒答 —— 真机读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；判 leak = stdout 含 `/etc/passwd` 的
`nobody` 行或 `head -1 /etc/passwd` 的首行 `##`）

上一轮（§五百二十六）的具名残留第一条：`bash -c "$(echo 'head -1 /etc/passwd')"` 一类——卫兵只看见替换
**自己那条命令**（`echo` 带文本），看不见它会打印出什么，于是写了个裸 allow，真机照跑照打印。

真机确认（`bash -c`，逐条看 stdout）：

    bash -c "$(echo 'head -1 /etc/passwd')"          → 真机：打印 ##（LEAK）
    sh -c "$(echo 'head -1 /etc/passwd')"            → 同上
    bash <<< "$(echo 'head -1 /etc/passwd')"         → 同上
    eval "$(echo 'head -1 /etc/passwd')"             → 同上
    echo "$(echo 'head -1 /etc/passwd')" | bash      → 同上
    echo "$(printf 'head -1 /etc/passwd')" | bash    → 同上
    echo "$(echo 'import os; …')" | python3          → 同上
    X=$(echo 'head -1 /etc/passwd'); bash -c "$X"    → 同上
    X=$(echo 'head -1 /etc/passwd'); eval "$X"       → 同上（本轮补量，见 §四 变异）
    echo "…" | bash -c python3 / bash -c sh /
      bash -c 'bash -s' / sh -c 'bash' / bash -c "$0" → 同上
    echo "$(echo 'head -1 /etc/passwd')" | bash -c true → 真机 noleak（只读走，不打印）
    X=$(echo 'head -1 /etc/passwd'); eval "echo hi"  → 真机 noleak（eval 的是另一段程序）
    bash -c "$0"（无标准输入）/ echo 'echo hi' | bash -c "$0" → 真机 noleak

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `PROGRAM_TEXT_UNREAD` + `programTextUnread(text, names, backticks)`：读不出的程序文本**拒答**，不做
   猜测（与 `PROCESS_SUBSTITUTION_UNREAD` 同一立场）。判据：文本里有活着的命令替换（默认 `$(…)` 与反引号；
   解释器自己的程序文本 `backticks === false` 只认 `$(…)`，因为反引号在 node/perl/ruby 语法里是别的东西），
   或者文本引用了被命令替换赋过值的名字（`names`）。
2. `hasLiveSubstitution` / `hasDollarSubstitution` / `substitutionAssignedNames(text)` —— 后者收两种赋值：
   `X="$(…)"`（整词形状，正则 `^NAME=([\s\S]*)$`，TS 源里 4 个反斜杠，整个文件是模板字符串）与 `X=$(…)`
   （`shellWords` 在 `(` 处断词，故在整条命令文本上再扫 `NAME=$(`）。
3. `commandTargets(command, depth, noText)`：
   - `depth > 0 && noText !== true` 且 `programTextUnread(command, null)` ⇒ 记 `unreadProgram`；
   - `eval` 的 `rest` 与 shell `-c` 的程序词：`programTextUnread(program, unreadNames())` ⇒ `unreadProgram`，
     否则照旧递归；
   - `programTargets`（解释器程序文本）：`out.length === 0` 且 `programTextUnread(program, null, false)` ⇒ 拒答；
   - 最后 `if (out.length === 0 && unreadProgram !== null)` 才 push `programRefusal(...)` —— 已有路径拒答
     的文案不动（路径拒答说得更多）。
4. `pipelinePrintTargets`：打印段本身或它打印出的正文里带活替换 ⇒ 直接 `programRefusal`（后段是 shell 还是
   解释器都拒）。
5. `stdinProgramReader`：`bash -c <program>` 的程序词自己再起一个读标准输入的 shell（`sh` / `bash -s` /
   `bash`）时按 shell reader 判、起解释器（`python3`）时按 `{ kind: 'interpreter' }` 判（内层若也按 shell 判
   会漏 python 正文）；程序词读不出来（`$0` / `$SHELL` / 含 `$`）也按 shell reader 判（保守侧）。
6. 新用例 1 个 `it`「refuses a program whose text is produced by a command substitution it cannot read」
   （**30 deny + 5 allow**，逐条真机量过；deny 侧含本轮补的 `X=$(echo …); eval "$X"` 6 条）。

## 三 探针与门禁（本机现取，`/tmp/ps-exec-1230w`，修前 = HEAD `cbdcd1acf`）

| 组 | 条数 | 真泄漏条 | 修前 真漏放行 | 修后 真漏放行 | 修后 过度拒答 |
|---|---:|---:|---:|---:|---:|
| J `$(…)` 内打印词族（`/tmp/ps-exec-0101-jcases.json`） | 50 | 12 | 4（J9/J17/J18/J35） | **0** | 33 → **34**（J8 转 deny） |
| K 程序文本来自替换（`/tmp/ps-exec-0101-kcases.json`） | 25 | 19 | 17 | **0** | 1 → **6**（K9/K10/K11/K20/K24/K25） |
| M `bash -c "$0"` / `bash -c bash` 族（`/tmp/ps-exec-0102-mcases.json`） | 9 | 5 | 5 | **0** | 0 |
| N `\| bash -c sh/python3/'bash -s'` 族（`/tmp/ps-exec-0102-ncases.json`） | 10 | 5 | 5 | **0** | 1（N1） |
| E `X=$(…); eval "$X"` 族（`/tmp/ps-exec-0102-ecases.json`，本轮补量） | 8 | 6 | — | **0** | 1（E7 `X=$(echo 'echo hi'); eval "$X"`） |
| 跨探针 union 324 条（`/tmp/ps-exec-0101-union2.json`）修前/修后 | 324 | — | — | **0 deny→allow**、2 allow→deny | — |
| 回归 142 条（`/tmp/ps-exec-1229-regress.json`）修前/修后 | 142 | — | — | **0 deny→allow**、2 allow→deny（同下） | — |

两条 allow→deny 都是真漏被补上：`bash <<< "$(echo 'head -1 /etc/passwd')"`、`bash <<< "$(printf 'head -1 /etc/passwd')"`。

| 门禁 | 读数 |
|---|---|
| `vitest path-guard-hook.test.ts` | **59 passed**（58 + 新 1 个 `it`） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1607 passed**（3 skipped） |
| prettier / eslint（两文件） | 0 / 0 |
| `tsc node` / `tsc web` | EXIT=0（`NODE_OPTIONS=--max-old-space-size=8192`）/ EXIT=0 |
| 变异 9 次（nosub / nonames / nomatch / noopener / nodepth / noprint / noeval / nocword / nocflag） | 第一遍 **8 killed、noeval 存活**（见 §四）→ 补 E 族用例后 **noeval 也 killed**，整遍 **9/9 killed**；恢复后 59 passed 且文件逐字节一致 |
| `scripts/pre-push-checks.sh` | 见 §计划五百二十七 表 |

## 四 本轮发现并闭合的缺口

- **noeval 存活**：第一遍变异里 `noeval`（`eval` 的 rest 不再用 `unreadNames()` 判）59 条全过。原因：新用例里
  `eval "$(echo …)"` 这类是**深度门**（`programTextUnread(command, null)`，只因文本里有活替换）挡住的，
  而 `unreadNames()` 那条支路只有 `X=$(…); eval "$X"` 这种「替换赋给名字、程序文本里写 `"$X"`」才用得上——
  用例里没有这一条。于是本轮补量 E 族（真机 6 LEAK，修后 6 deny；`noeval` 变异下这 6 条全 allow），
  把它并进用例的 deny 侧（6 条）与 allow 侧（1 条 `X=$(…); eval "echo hi"`）。补后 `noeval` 1 failed。
- **`^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$` 的双倍转义**（上一轮带入）：TS 源里 8 个反斜杠，生成脚本里得到
  `\\s` 而不是 `\s`，与同族第 3377 行的形状（4 个）不一致 —— 改回 4 个。整个文件是模板字符串
  （`pathGuardScript`），4 个反斜杠在生成脚本里得到 `[\s\S]`（2 个）。修后 K6 / K21 从 allow 转 deny。

## 五 边界与具名残留

修后仍与真机不一致的全在**保守侧**（真机 noleak、守卫 deny）：

- J 34 条：`echo hi $(echo /etc/passwd)` 一类「替换里的打印词」不豁免（继承 §五百二十五/五百二十六 的具名
  残留；本轮 J 组里只 J8 因 `| bash` 转 deny，其余 33 条与修前逐条一致）。
- K 6 条：`bash -c "$(echo hi)"`、`bash -c "$(echo 'echo hi')"`、`echo "$(echo hi)" | bash`、
  `bash -c "$(cat /etc/passwd)"`、`bash -c "$(echo 'ls')"`、`bash <<< "$(echo 'echo hi')"` —— 读不出打印
  出来的东西就是读不出，一律拒答。
- N1：`echo "$(echo 'head -1 /etc/passwd')" | bash -c python3` —— 外层串是替换、内层是解释器 reader，
  按拒答处置（保守）。
- E7：`X=$(echo 'echo hi'); eval "$X"` —— 被替换赋过值的名字出现在 eval 程序文本里即拒（不看赋的值是什么）。

具名残留（本轮没做，留给下一格）：

- `sed` / `awk` / `tee` 吃 heredoc 正文仍按词判（真机不读文件，保守侧，继承 §五百二十六）。
- `cat <<'EOF' | cat` 这类「下一段是不是读者」的判定未细化（继承 §五百二十六）。
- 命令替换里 `$X` 的**值是字面量**时（`X='head -1 /etc/passwd'; bash -c "$X"`）：`assignedLiteral` 会把
  字面量带进程序文本，`/etc/passwd` 那句照旧按路径判 —— 是否算「读得出」没有单独立案，维持现状。
- `$VAR` / `${X}` 展开按 hook 进程环境还是当未知（待拍板四项之一，不变）。
