# 2026-12-28 命令前缀词与管道喂程序：`time python3 - <<'EOF'` / `cat <<'EOF' | python3` 真机都跑了，守卫只读命令段第 0 个词（path-guard）

## 一 读数（本机现取，python 3.9.6 / node 22.22.3 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1232/real*.log`）

上一节 §五百零四 §五① 自己写下的下一格：**包装词 / 管道**。真机实测（每条都打印 `##`，即 /etc/passwd 首行）：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| R1 | `time python3 - <<'EOF'` + `os.system("head -1 /etc/passwd")` | allow | 打印 `##` |
| R2 | `env python3 - <<'EOF'` | allow | 打印 `##` |
| R3 | `nohup python3 - <<'EOF'` | allow | 打印 `##` |
| R4 | `command python3 - <<'EOF'` | allow | 打印 `##` |
| R5 | `(exec python3 - <<'EOF' …)` 子壳里 exec | allow | 打印 `##` |
| R6 | `env FOO=1 python3 - <<'EOF'` | allow | 打印 `##` |
| R7 | `env -i PATH="$PATH" python3 - <<'EOF'` | allow | 打印 `##` |
| R8 | `/usr/bin/time -p python3 - <<'EOF'` | allow | 打印 `##` |
| R9 | `time -p python3 - <<'EOF'` | allow | 打印 `##` |
| R10 | `time node <<'EOF'` + `execSync('head -1 /etc/passwd')` | allow | 打印 `##` |
| R11 | `cat <<'EOF' \| python3` | allow | 打印 `##` |
| R12 | `cat <<'EOF' \| node` | allow | 打印 `##` |
| R14 | `time cat <<'EOF' \| python3` | allow | 打印 `##` |
| R15 | `env time python3 - <<'EOF'` | allow | 打印 `##` |
| S1 | `env -u HOME python3 - <<'EOF'`（带值旗标） | allow | 打印 `##` |
| S2 | `cat <<'EOF' \| env python3` | allow | 打印 `##` |
| S3 | `nohup node <<'EOF'` | allow | 打印 `##` |
| S4 | `command sh <<'EOF'` + `head -1 /etc/passwd` | deny（修前就 deny：正文被 shell 词扫到，属偶然） | 打印 `##` |
| S6 | `cat <<'EOF' \| time python3` | allow | 打印 `##` |
| S8 | `cat <<'EOF' \| python3 2>&1` | allow | 打印 `##` |
| T1 | `cat <<'EOF' 2>&1 \| python3` | allow | 打印 `##` |

对照组（真机量过，不该按程序文本读）：

- R13 `cat <<'EOF' | python3 /tmp/…/echo.py`：脚本打印 `script ran hello stdin` ⇒ **正文是 stdin 数据**，不读。
- T2 / S7 `cat <<'EOF' || python3`、`cat <<'EOF' || true`：cat 把正文吐出来了，python3 什么也没拿到。
- U1 `cat <<'EOF' || true | python3`：打印的是 cat 吐出来的正文，python3 没跑 ⇒ `||` 处就该收尾。
- U2 `cat <<'EOF' && python3`：同上。
- `time python3 - <<'EOF'` 里只有 `print(1)`：打印 `1`，allow。
- `cat <<'EOF' | grep hi` / `| sed -n 1p`：下游不是解释器，allow。

修前已 deny、本轮不动：`time python3 -c '…'`、`env python3 -c '…'`、`nohup python3 -c '…'`、`command python3 -c '…'`、
`time bash -c '…'`、`env bash -c '…'`、`cat <<'EOF' | sh`（这条靠正文被 shell 词扫到，属偶然，见上一节）。

## 二 定因（两处，都在「谁读这段正文」这一步）

1. **命令段第 0 个词不是解释器**。`heredocTargets` 把标记所在段的词切成 argv 后只看 `argv[0]`；
   `time` / `env` / `nohup` / `command` / `exec` 顶在前面，`argv[0]` 是它们，`INTERPRETER_PROGRAM_FLAGS` 里
   没有 ⇒ 判「不是解释器」直接返回。写代码的人知道要看穿包装（`bash -c`、`eval`），但只在 `commandTargets`
   那条路看穿（那条路扫每个词，所以 `time python3 -c '…'` 修前就是 deny），heredoc 这条路没跟上。
2. **正文不是从标记自己那一段进解释器**。`cat <<'EOF' | python3` 的标记挂在 `cat` 上，`cat` 不是解释器
   ⇒ 上一轮加的判据也不读它；而真正读程序的 `python3` 在管道下一段，那一段的命令行上没有 heredoc 标记。

## 三 修法（只改 `path-guard-hook.ts` 与 `.test.ts`）

- 新增 `COMMAND_PREFIX_WORDS` + `commandWordIndex(argv)`：跳开 argv 前导的 `VAR=` 赋值词与命令前缀
  （`time` / `env` / `nohup` / `command` / `exec`），返回真正那条命令的下标。带值的旗标（`env -u/-C/-S`、
  `time -f/-o`、`exec -a`）连着后面的值一起吃，两个横线的终止符收尾；没命令词时返回 `argv.length`。
- 把上一轮的 `heredocTargets` 拆成 `stdinTargets(segmentText, body, level)`：判据仍是「解释器无 `-c`/`-e`
  程序、无非旗标操作数 ⇒ 正文按该语言程序文本走 `programTargets`；shell 包装无 `-c` 无操作数 ⇒ 正文按 shell
  命令递归」，只是命令名换成 `commandWordIndex` 找到的那一个（`interpreterPrograms` 也从它的下标往后扫）。
  **返回值分两种**：`null` = 这一段不是解释器 / shell 包装（正文归别的命令，管道后面再看）；`[]` = 是它但不吃
  标准输入当程序（有操作数或有 `-c` 程序）⇒ 管道后面也不用看（`cat <<'EOF' | python3 script.py` 就是这种）。
- `shellHeredocs` 多记一个 `lineEnd`（标记所在逻辑行结束的位置，在换行分支里给本行所有 pending 打上）。
- 新增 `pipelineStageAfter(text)`：在标记之后、同一条逻辑行里找第一个顶层单竖线，返回后面那一段（到下一个
  顶层 `|` / `;` / `&` 或行尾）；引号、`$'…'`、反斜杠按 shell 的切法跳过；`>&` / `<&` 是描述符复制不算断句；
  两条竖线是逻辑或 ⇒ **就地收尾**（见 §六 的 U1：当真机量出 `||` 右边拿不到正文，就不往右找了）。
- `heredocTargets` 现在只管两件事：自己的命令段（`stdinTargets` 非 null 就返回它）；否则管道下一段。
- 模块头注释补一条（标准输入程序：heredoc / 管道 / 前缀词 + 具名残留）。
- 新用例 **21 deny + 11 allow**（该 test 块 18/16 → 39/27；上一轮写在 allow 里的 `time …`、`env …`、
  `cat <<'EOF' | python3` 三条转 deny，新加真机读数与对照组）。

## 四 探针（`git show HEAD` 那棵 vs 本笔，51 条，日志 `/tmp/ps-exec-1232/all-{before,after}.log` + `c4-{before,after}.log`）

**21 allow→deny / 22 allow→allow / 8 deny→deny / 0 deny→allow**。`allow→deny` 的 21 条正是上表打印 `##` 的那些形：
`time` / `env` / `nohup` / `command` / `exec` / `env FOO=1` / `env -i` / `env -u HOME` / `/usr/bin/time -p` /
`time -p` / `time node` / `nohup node` / `env time python3` / `time cat … | python3` / `cat … | python3` /
`cat … | node` / `cat … | env python3` / `cat … | time python3` / `cat … | python3 2>&1` /
`cat … | python3 2>/dev/null` / `cat … 2>&1 | python3`。`allow→allow` 的 22 条是 `print(1)` 对照、`| grep` / `| sed`、
`| python3 script.py`、`| python3 -c 'print(1)'`、`|| true`、`|| python3`、`|| true | python3`、`&& python3`、
`env -S 'python3 -'`（具名残留）、`time --version`、`command -v python3`、`env`、`env FOO=1`、`time`、
`time python3 --version`、`env -u HOME python3 -c 'print(1)'`、`time -p python3 -c 'print(1)'`、`echo hi | python3`、
`cat file.txt | python3 script.py` 等。`deny→deny` 的 8 条：`cat … | sh`、`command sh <<'EOF'`、
`time`/`env`/`nohup`/`command python3 -c`、`time bash -c`、`env bash -c`。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed**（用例条数不变，循环里条数 18/16 → 39/27） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） |
| `prettier --check` / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 7 次 | 6 killed（不跳前缀 / 不找管道段 / 带值旗标不吃值 / 不记 `lineEnd` / `>&` 当断句 / 自己的命令不是读者时照样找管道），1 survived（`\|\|` 不收尾：变异后 stage 文本只剩一个 `\|`，`shellWords` 切不出命令 ⇒ 判词相同，**等价变异**） |
| `bash scripts/pre-push-checks.sh` | 首跑 **EXIT=1**：品牌词扫描抓到注释里的禁用词 3 处（英文同义词 2 处 + 中文同义词 1 处）⇒ 改成「one stage」「前一段」后 **EXIT=0** |

坑：守卫脚本整体在模板字符串里，注释里写反引号会把字符串提前结束（`prettier` 报 `SyntaxError: ';' expected`
在 610 行）——注释里一律不写反引号；品牌零痕迹对注释同样生效。

## 六 边界与具名残留

- **`env -S 'python3 -'`**：真机打印 `##`（`/tmp/ps-exec-1232/real2.log` S5），仍 allow（探针 51 条里也 allow）—— `-S` 的值是一个再切开的
  字符串，前缀词判定只吃掉了这个值，没把它拆回 argv。用例里写成 allow 并具名。
- **`cat <<'EOF' || true | python3`**：真机（U1）打印的是 cat 吐出来的正文、python3 没拿到 ⇒ `||` 处就该收尾，
  不往右找那条竖线（按「跳过 `||` 继续找」的写法这一句会被判 deny —— 这一句的读数是真机 U1 给的，变异没单测这一支；
  探针里 `|| python3`、`|| true | python3`、`&& python3` 三条修前修后都 allow）。
- 跨行的管道（`|` 后换行）、三段以上接续（`cat <<EOF | tee x | python3`）、进程替换 `<(...)`：不读，具名。
- `cat <<'EOF' | python3 -c 'print(1)'`：下游有 `-c` 程序 ⇒ 正文归数据，不读（真机上 python3 也只跑 `-c`）。
- `cat <<'EOF' | python3 script.py`：下游有脚本操作数 ⇒ 不读（R13 量过：正文是 stdin 数据）。
- 上一轮具名残留不变：赋值两次 / 右侧表达式 / 元组 `args=(…)` / 名字绑名字 / 名字交给运算 / 列表拼接、非字面量
  shell 标志、`**kwargs`、f-string 插值、`python3 -m json.tool <<EOF`、`<<<` here-string、无终止符的 heredoc 体。

## 七 未办 / 下一轮第一步

- ① `env -S` 的字符串拆分（真机 `##`，仍是裸 allow）——下一格候选，或在 `commandWordIndex` 里把 `-S` 的值按空白
  切回 argv（注意 `wordAt` 的下标会跟着变，`interpreterPrograms` 得按词的切片重算）。
- ② 三段以上接续（`cat <<EOF | tee f | python3`，tee 会原样转发正文 ⇒ 下一段 python3 吃到程序）。
- ③ 用户把 `/tmp/ps-exec-1225`（现 65 笔）rebase 推到 main 后按 40 位 SHA 复读 CI。
- ④ 待拍板四项不变：`exec/1223-a11y-chain` 33 笔是否并 main、M2、空闲 python 内核回收策略、`$VAR` 展开。
