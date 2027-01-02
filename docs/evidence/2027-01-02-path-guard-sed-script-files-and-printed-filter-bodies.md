# 2027-01-02 sed 脚本里的文件名按路径判、喂给 sed/awk/tee 的 heredoc 正文按文本判 —— 真机读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；判 leak = stdout 含 `/etc/passwd` 的
`nobody` 行或首行 `##`）

上一轮（§五百二十七 §五）的具名残留第一、二条：`sed` 的脚本里写着 `r /etc/passwd` 守卫看不见；
`sed` / `awk` / `tee` 吃 heredoc 正文仍按词判。先量再定 —— 探针分四组（`/tmp/ps-exec-0102b-{p,q,r,s}cases.json`，
每条都用 `bash -c` 真跑过）：

| 组 | 条数 | 真泄漏条 | 修前 真漏放行 | 修后 真漏放行 | 修前 过度拒答 | 修后 过度拒答 |
|---|---:|---:|---:|---:|---:|---:|
| P `$(…)` 替换里的打印词 | 25 | 9 | 0 | 0 | 13 | 13（本轮不动） |
| Q `sed`/`awk`/`tee` 的 heredoc 正文 | 14 | 3 | **1**（Q9） | **0** | 11 | **3**（Q4/Q8/Q10） |
| R 打印段后接管道段（`cat <<'EOF' \| cat`） | 9 | 4 | 0 | 0 | 5 | 5（本轮不动） |
| S `sed` 脚本的 `r`/`w` 命令 | 14 | 9（含 1 条 `/etc/hosts` 属 `SYSTEM_PREFIXES` 白名单） | **3**（S2/S3/S10；另有 S4/S5 把文件写出了根） | **0** | 1 | 3 |

S 组的读数逐条（修前 HEAD `5571677ed` 守卫的判决）：

    sed -e 'r /etc/passwd' <<< x                         真机 LEAK（打印全文）   修前 allow
    sed -n '1r /etc/passwd' <<'EOF' … EOF               真机 LEAK              修前 allow
    sed -n '1p;1r /etc/passwd' <<'EOF' … EOF            真机 LEAK              修前 allow
    sed -n '1p;1r /etc/passwd' 的同族 /x/r/etc/passwd   真机 LEAK              修前 deny（词以 / 开头按路径拒）
    sed -e 'w /tmp/…-w' <<'EOF' hi EOF                  真机写出了文件（exit 0，盘上有）  修前 allow
    sed 's/a/b/w /tmp/…-w' <<< a                        真机写出了文件          修前 allow
    sed -n 'r /etc/passwd' /dev/null                    /dev/null 无行，noleak  修前 allow → 修后 deny（保守）
    sed -n '1p' <<'EOF' /etc/passwd EOF                 真机 noleak（打印正文） 修前 deny → 修后 allow
    sed -n '1p' /etc/passwd                             真机 LEAK（路径参数）   修前 deny

对照组里 `/etc/hosts` 那条（`awk` 里 `getline < "/etc/hosts"`）修前修后都是 allow —— 那是守卫的
`SYSTEM_PREFIXES` 明确允许的系统文件（`/etc/hosts` 在名单里），不是漏，不算进真漏。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `sedScripts(words, from)`：收 `sed` 的脚本 —— `-e <script>`（含 `-e…` 贴写、`--expression`）、
   `--` 之后的第一个词、没有 `-e`/`-f` 时的第一个非选项词；`-f`/`--file` 记下「脚本来自文件」并
   不再把位置词当脚本（该文件路径本身是词，照旧按路径判）；`-l N`、`-i ''`（BSD 的空后缀写法）。
2. `sedScriptFileTargets(script)`：只读脚本里的**文件名** —— 地址（数字、`$`、`/re/`、反斜杠定界的
   正则）之后是命令字母，`;`/换行分隔命令：
   - `r` / `R` / `w` / `W`：参数到行尾（去空白）⇒ 记一个目标；
   - `s<d>pat<d>repl<d>flags` 的 flags 里出现 `w` ⇒ `w` 之后到行尾是文件名；
   - `y`、`a`/`i`/`c`（正文到行尾）、`b`/`t`/`:` 标签、`q`/`Q`/`l`/`L` 的参数跳过不误读。
3. `commandTargets`：名字是 `sed` 且词不是文本词时，把 `sedScriptFileTargets` 的结果按同一把尺子
   （`looksLikePath || .. || hasParentSegment`）推进目标表 —— 与其它路径同一条拒答路径与文案。
4. `PRINTING_STDIN_NAMES` 加 `sed` / `awk` / `tee`：它们的标准输入（heredoc 正文）是**数据**，不是
   命令行上的词（真机：`sed -n '1p' <<'EOF' /etc/passwd EOF`、`awk '{print}' <<'EOF' … EOF`、
   `tee ./out.txt <<'EOF' … EOF` 都只是打印那行文本）。判据不变：段首命令名是它们之一、无同名
   函数/别名遮蔽、标记所在逻辑行上没有后续管道段；它们自己的脚本与参数照旧判（上面第 1–3 条与既有
   `awkPrograms` / 路径词）。
5. 新用例 1 个 `it`「reads the file names a sed script spells, and a sed/awk/tee heredoc body as text」
   （**7 deny + 10 allow**，逐条真机量过；见 `/tmp/ps-exec-0102b-tcases.json`）。

## 三 探针与门禁（本机现取，`/tmp/ps-exec-1230w`，修前 = HEAD `5571677ed`）

| 项 | 读数 |
|---|---|
| `vitest path-guard-hook.test.ts` | **60 passed**（59 + 新 1 个 `it`） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1608 passed**（3 skipped） |
| prettier / eslint（两文件） | 0 / 0 |
| `tsc node` / `tsc web` | EXIT=0（`NODE_OPTIONS=--max-old-space-size=8192`）/ EXIT=0 |
| 变异 6 次（nosed / noprint / nowrite / noeflag / nosflag / nopositional） | **6/6 killed**（各 1 failed；`/tmp/ps-exec-0102b-mut.log` 与 `/tmp/ps-exec-0102b-mut2.py` 的 noeflag 复跑）；恢复后 60 passed、文件逐字节一致 |
| 跨探针 union 324 条（`/tmp/ps-exec-0101-union2.json`）修前/修后 | **0 变化** |
| 回归 142 条（`/tmp/ps-exec-1229-regress.json`）修前/修后 | **0 变化** |
| 新用例的 17 条（T 组）修前/修后 | 13 条翻转：6 条 allow→deny（D1/D2/D3/D5/D6/D7）+ 7 条 deny→allow（A1/A2/A3/A4/A5/A8/A10）；D4 两遍皆 deny |
| `scripts/pre-push-checks.sh` | EXIT=0（`/tmp/ps-exec-0102b-prepush.log`） |

## 四 边界与具名残留

- **true 漏放行已清零，但只在 macOS 的 BSD sed 上量过**：`R`/`W`（GNU 命令）、GNU sed 的 `e` 命令与
  `s///e` 旗标（会跑 shell）本机没有 GNU sed，**未测量**；脚本由变量给出（`$S`）、或经 `xargs sed`
  一类包装仍在既有具名口径里（与 awk 同形）。
- `-f <文件>`：脚本来自文件，守卫不读文件内容，只判那个文件路径（在根内即 allow）⇒ **脚本内容未读**，
  具名残留。
- `sed`/`awk`/`tee` 作为段首但有后续管道段（`sed -n '1p' <<'EOF' … EOF | cat`）仍按词判（R 组 5 条，
  与上一轮同一条残留，未动）。
- `sed -i` 的 BSD 后缀：只认「空词后缀」（`-i ''`）；`-i .bak` 这种非空词在 macOS 是后缀、在 GNU 是
  脚本，两平台语义不同，守卫按 GNU 读（当脚本）。**未做双平台实测**（本机只有 BSD sed）。
- P 组 13 条（`echo hi $(echo /etc/passwd)` 一类：替换里的打印词仍不豁免）与 R 组 5 条未动，留作下
  一格候选（`/tmp/ps-exec-0102b-{p,r}cases.json` 的修后读数与修前逐条一致）。
