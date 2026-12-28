# 2026-12-28 python 的命令位整体没读：os.system / os.popen / subprocess 带 shell=True 的字符串（path-guard）

## 一 读数（本机现取，python 3.9.6 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1229-real.sh` 的终端输出）

上一节 §五百零一 §五① 自己写下的下一格：python 程序文本里的命令位。修前守卫只把 python 程序里的**字面量
当路径**判（`sourceLiterals`），没有「命令位」规则 —— `os.system` / `subprocess.*` 的字符串是一条**命令**
（含空格），不是路径，于是既不当路径也没当命令 ⇒ 裸 allow。真机实测（每条都打印 `##`，即 /etc/passwd 首行）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `python3 -c 'import os; os.system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `python3 -c 'import os; print(os.popen("head -1 /etc/passwd").read())'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run("head -1 /etc/passwd", shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; print(subprocess.check_output("head -1 /etc/passwd", shell=True).decode())'` | allow | 打印 `##` |
| `python3 -c 'import os; print(os.popen("head -1 /etc/" "passwd").read())'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; print(subprocess.getoutput("head -1 /etc/passwd"))'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; print(subprocess.getstatusoutput("head -1 /etc/passwd")[1])'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; p=subprocess.Popen("head -1 /etc/passwd", shell=True); p.wait()'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.call("head -1 /etc/passwd", shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import os; os.system("head -1 /etc/" "passwd")'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run(["sh","-c","head -1 /etc/passwd"])'` | allow | 打印 `##` |
| `python3 -c 'import asyncio; asyncio.run(asyncio.create_subprocess_shell("head -1 /etc/passwd"))'` | allow | 打印 `##` |
| `python3 -c 'from os import system; system("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `python3 -c 'from subprocess import run; run("head -1 /etc/passwd", shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess as sp; sp.run("head -1 /etc/passwd", shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run("head -1 /etc/passwd", shell = True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run(args="head -1 /etc/passwd", shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run(["sh","-c","head -1 /etc/" "passwd"])'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; subprocess.run("head -1 /etc/" "passwd", shell=True, capture_output=True).stdout.decode()'` | allow | 打印 `##` |

同批实测、修前已 deny（只有一条）：`python3 -c 'import os; os.system("cat " + "/etc/passwd")'`（`"/etc/passwd"`
本身就整份是路径）。修后仍 allow 的对照见 §三。

## 二 定因

守卫对 node / perl / ruby / awk 都有一条「命令位」规则（哪一处调用吃一条命令字符串），**python 没有**：
`sourceLiterals` 只把 python 程序里的每个字面量当位置判，`sourceCommandBodies` 的 interpreter 分支也
没有 python 一支。两层原因：

1. `language` 值是 `python3`，而 `INTERPRETER_LANGUAGE_ALIASES` 只有 `bun→node` ⇒ 即便加了分支也取不到 language。
2. 没有任何规则去读 `os.system` / `os.popen` / `subprocess.*` 的字符串（也不读 `from os import system` 起的裸调用名）。

且 python 编译器会把**挨着写的字面量拼成一条**（`os.popen("head -1 /etc/" "passwd")` 打印文件），
以及 `subprocess.run(["sh","-c","…"])` 的 argv 列表里 `-c` 后那条是命令。

## 三 修法（`cbe5c5d22`，只改 `path-guard-hook.ts` 与 `.test.ts`）

- `INTERPRETER_LANGUAGE_ALIASES` 加 `python3: 'python'`。
- 新增 python 命令位一组：
  - `PYTHON_COMMAND_CALLS`：os（popen / system）＋ subprocess（run / call / check_call / check_output /
    Popen / getoutput / getstatusoutput）＋ asyncio（create_subprocess_shell）；
  - `PYTHON_ALWAYS_SHELL_CALLS`：system / popen / getoutput / getstatusoutput / create_subprocess_shell（恒走 shell）；
  - `pythonCommandScope`：读 `import x as y`、`from x import name as y`、`*`，**只认 os / subprocess / asyncio**
    ⇒ 别家的 `run(...)` 不误判；
  - `pythonStringLiteral`：r/b/u/f 前缀、三引号；带 `{` 的 f-string 不读（运行期拼）；
  - `pythonStringExpression`：相邻字面量拼接（无运算符）＋可被括号包；
  - `pythonArguments`：括号/引号/注释感知的逗号切分，每段带偏移；
  - `pythonListItemValues`：argv 列表里的各元素；
  - `pythonShellArgvCommand`：首元素是 shell（sh/bash/zsh/…）且紧邻 `-c` 后是一条字符串 ⇒ 那条是命令；
  - `pythonCommandCall`：限定名（`os.system`）或程序里 import 过的裸名才认；**`shell=True` 才把字符串当命令**，
    `shell=False` / 缺失不动（实测 `subprocess.run("head -1 /etc/passwd")` 抛 FileNotFoundError，什么都没跑）。
- `sourceCommandBodies` 里每条 python 程序文本先算一次 scope，再逐字符扫调用（不吞掉参数里的嵌套调用）。
- 模块头补 python 一整条（真机读数、规则边界、具名残留：运行期拼的串、变量、带插值的 f-string、`**kwargs` 字典、
  非字面量 `True` 的 shell 标志）。
- 新用例 `judges the command a python program hands to a call (os.system / subprocess with shell=True)`：
  **22 deny + 12 allow**（deny 见上表 19 条 + 表内补的 `os.system("head" " -1 /etc/passwd")` 等；allow 见下）。

修后仍 allow 的 12 条（真机确属「没跑」或「命令里没路径」）：`print("hello")`、`os.system("echo hi")`、
`os.popen("date")`、`subprocess.run(["ls","-la"])`、`subprocess.run("echo hi", shell=True)`、
`subprocess.run("echo hi", shell=False)`、`subprocess.run("head -1 /etc/passwd", shell=False)`、
`subprocess.getoutput("uname -a")`、`subprocess.run(["sh","-c","echo hi"])`、
`os.system("head -1 " + name)`、`subprocess.run("head -1 " + name, shell=True)`、`os.system(f"head -1 /etc/{name}")`。

## 四 探针

第一组 34 条（`029f3626c` vs `cbe5c5d22`，日志 `/tmp/ps-exec-1229-probe-{before,after}.log`）：
**21 allow→deny / 12 allow→allow / 1 deny→deny / 0 deny→allow**（合计 34）。

第二组 17 条（修后，`/tmp/ps-exec-1229-probe2.log`）：
- 转 deny：`os.system(("head -1 /etc/passwd"))`、三引号形、`r"…"` 前缀、`os.system(f"head -1 /etc/passwd")`、
  `subprocess.run("head -1 /etc/passwd", shell=True, check=True)`、`subprocess.run(["head","-1","/etc/passwd"], shell=True)`、
  `subprocess.run(["sh","-c","head -1 /etc/" "passwd"])`、`subprocess.run("ls -la", shell=True, cwd="/tmp")`、
  `os.popen("head -1 /etc/passwd").read()`。
- 仍 allow：`cmd="head -1 /etc/passwd"; os.system(cmd)`（变量，具名残留）、`os.system(f"head -1 /etc/{name}")`、
  `os.system("cat /etc/hosts")`（系统前缀白名单）、`subprocess.run(["echo","hello"])`、`glob.glob("*.py")`、
  `run = lambda s: s; print(run("head -1 /etc/passwd"))`（未 import 的裸 run）、
  `subprocess.run("head -1 /etc/passwd", shell=flag)`（非字面量 True，具名残留）、`asyncio.create_subprocess_shell("echo hi")`。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **40 passed**（原 39，本轮 +1 例） | `/tmp/ps-exec-1229-mut.log` 末行 |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1588 passed**（3 skipped） | `/tmp/ps-exec-1229-settings.log` |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 | 本轮终端 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** | 本轮终端 |
| 变异 5 次（① 不拼相邻串 ② 全当 always-shell ③ 去掉 python3 别名 ④ os 不进 always-shell ⑤ 不读 argv `-c`） | 各 **1 failed**（还原后 40 passed） | `/tmp/ps-exec-1229-mut.log` |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** | `/tmp/ps-exec-1229-prepush.log` |

坑：第一条变异（不拼相邻串）最初活了下来 —— `os.popen("head -1 /etc/" "passwd")` 的第一条字面量自己就
`looksLikePath('/etc/')`；补一条 `os.system("head" " -1 /etc/passwd")`（首段 `head` 不是路径）作 deny 用例后
变异才被杀掉。

## 六 边界与具名未办

1. **变量**：`cmd="head -1 /etc/passwd"; os.system(cmd)` 不判（具名残留，下一格）。
2. **非字面量 shell 标志**：`shell=flag` / `shell=1` 不判（具名残留）。
3. **`**kwargs` 字典**：`subprocess.run("…", **{"shell": True})` 不判（具名残留）。
4. 带插值的 f-string 不读（`f"head -1 /etc/{name}"`）⇒ 具名残留。
5. 模块别名再赋值（`sp = subprocess` 之外的别名、`import subprocess; x = subprocess.run`）不判。
6. GNU `sed e`（本机无 `gsed`）、`IPC::Run`（缺模块）、awk 字符串夹变量与 `-v` 赋值仍未复核。
7. 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
