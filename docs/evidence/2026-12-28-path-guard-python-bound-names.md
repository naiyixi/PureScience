# 2026-12-28 python 把命令/标志攥在一个名字里：单次赋值绑的字符串在调用处没被读（path-guard）

## 一 读数（本机现取，python 3.9.6 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1230-real.log`、`/tmp/ps-exec-1230-real2.log`）

上一节 §五百零二 §五① 自己写下的下一格：python 的**变量**。真机实测（每条都打印 `##`，即 /etc/passwd 首行）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `python3 -c 'import os; cmd="head -1 /etc/passwd"; os.system(cmd)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; cmd="head -1 /etc/passwd"; subprocess.run(cmd, shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; cmd="head -1 /etc/passwd"; subprocess.run(["sh","-c",cmd])'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; flag=True; subprocess.run("head -1 /etc/passwd", shell=flag)'` | allow | 打印 `##` |
| `python3 -c 'import os; cmd=("head -1 /etc/passwd"); os.system(cmd)'` | allow | 打印 `##` |
| `python3 -c 'import os; cmd="head -1 /etc/" "passwd"; os.system(cmd)'` | allow | 打印 `##` |
| `python3 -c 'from os import system; cmd="head -1 /etc/passwd"; system(cmd)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess as sp; cmd="head -1 /etc/passwd"; sp.run(cmd, shell=True)'` | allow | 打印 `##` |
| `python3 -c 'import subprocess; shell = True; subprocess.run("head -1 /etc/passwd", shell=shell)'` | allow | 打印 `##` |

同批实测、修前已 deny（不动）：`a="head -1 "; b="/etc/passwd"; os.system(a+b)`、`d="/etc/passwd"; os.system("head -1 " + d)`
（`b`/`d` 自己整份是路径，字面量判据已拦）、`path="/etc/passwd"; print(path)`。

修后仍 allow 的对照（真机确属「没跑」或「重新赋值后没路径」）：`cmd="…"; cmd="echo hi"; os.system(cmd)`（打印 `hi`）、
`c="echo hi"; os.system(c)`、`cmd = "echo " + "hi"; os.system(cmd)`（`hi`）、`flag=False; subprocess.run("…", shell=flag)`
（FileNotFoundError，什么都没跑）、`cmd = "head -1 /etc/passwd" if True else "echo hi"; os.system(cmd)`（条件表达式）、
`flag = 1; … shell=flag`（1 是真值但改的是非字面量）、`subprocess.run(["sh","-c"] + [cmd])`、`args=("…",); subprocess.run(args, shell=True)`、
`cmd2=cmd; os.system(cmd2)`（名字绑名字）、`os.system(cmd.upper())`（名字交给了运算）。

**本轮新量到、未修**：shell heredoc 给 python 的程序文本整体没人读（`python3 - <<'EOF'`）——
`os.system("head -1 /etc/passwd")`、`cmd="…"; os.system(cmd)`、`subprocess.run("head -1 /etc/passwd", shell=True)`
三条真机都打印 `##`（`/tmp/ps-exec-1230-real2.log` H1–H3），探针 5 条全 allow（`/tmp/ps-exec-1230-probe3.log`）——
`interpreterPrograms` 只认 `-c` / `-e` 这类旗标，`<<` 后那一段不当作程序文本。⇒ 下一轮候选。

## 二 定因

`pythonCommandCall` 在调用处只读**写在那里的**字符串表达式（`pythonStringExpression`）：字面量、相邻字面量拼接、
括号。命令写进一个名字再用名字调（`cmd="…"; os.system(cmd)`）时，参数是一条裸名 ⇒ 表达式读不到 ⇒ 既不是路径
（`"head -1 /etc/passwd"` 含空格不整份是路径）也不是命令 ⇒ 裸 allow。`shell=flag` 同理（`shellValue === 'True'`
只认字面量 True）；argv 列表里 `["sh","-c",cmd]` 的 `-c` 后那项同理。

## 三 修法（`e713e1ed4`，只改 `path-guard-hook.ts` 与 `.test.ts`）

- 新增 `pythonStatementBindings(text)`：在语句边界（开头 / `\n` / `;`）找 `NAME =`（`=(?!=)`），右侧用
  `pythonStringExpression` 读纯字符串表达式并要求后面就是语句结束（空白 / 注释 / `\n` / `;` / 文末），
  或右侧是字面量 `True` / `False`（后面同样要语句结束），记 `{ value, at }` 或 `{ truth, at }`；
  **同名第二次赋值就删掉该绑定**（运行期最后一次赋值赢，不能拿第一次的文本判）；右侧是表达式（拼接、条件、调用、
  元组、另一个名字）、或带逗号的关键字参数（多行调用里的 `args=…,`）一律不记。返回 `name -> { value|truth, at }`。
- 新增 `pythonBoundName(scope, spelling, at)`：拼写必须是单个标识符、绑定存在且 `bound.at < at`（写在调用之前）。
- 新增 `pythonStringOrBound(text, from, scope, at)`：先试 `pythonStringExpression`，不是则以整词读裸名，要求名字后
  （跳空白）紧跟 `,` `)` `]` `#` `\n` `;` 或文末 —— 交给运算的名字（`cmd.upper()`）不当作那条命令（具名残留）。
- `pythonCommandScope` 末尾 `const bindings = pythonStatementBindings(text)`，返回 `{ aliases, bare, bindings }`。
- `pythonCommandCall`：`shell=flag` 时若 flag 绑的是 `True` / `False` ⇒ 用绑的值；命令字符串与 argv 项（含
  `pythonShellArgvCommand(text, items, scope, at)` 的 program / `-c` / 命令三项）改走 `pythonStringOrBound`。
- 模块头 python 两条注释（脚本内一条、TS 文件头一条）同步改：说明「单次赋值绑的纯字符串（或字面量 True）」被读，
  具名残留改为「赋值两次 / 右侧是表达式 / f-string 插值 / **kwargs / 名字绑名字 / 非字面量或非绑定的 shell 标志」。
- 新用例 `reads the string a python program bound to a name, and the shell flag it bound`：**10 deny + 13 allow**。

## 四 探针（`ccd1bbe98` vs `e713e1ed4`，26 条，日志 `/tmp/ps-exec-1230-probe-{before,after}.log`）

**9 allow→deny / 14 allow→allow / 3 deny→deny / 0 deny→allow**（合计 26）。allow→deny = §一 表九条。

第二组 8 条（`/tmp/ps-exec-1230-probe2b.log`）：`os.system( cmd )`（带空格）deny；`python3 -c 'import os\ncmd = …\nos.system(cmd)'`
（程序文本带换行）deny；`cmd = "ls"; os.system(cmd)` allow；调用后才有赋值 allow；`for cmd in ["echo hi"]: os.system(cmd)`
（循环变量）allow；`cmd.upper()` allow；heredoc 两条 allow（见 §六①）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **41 passed**（原 40，本轮 +1 例） | `/tmp/ps-exec-1230-mut.log` 末行 |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1589 passed**（3 skipped） | `/tmp/ps-exec-1230-settings.log` |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 | 本轮终端 |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** | 本轮终端 |
| 变异 5 次（① 不收集绑定 ② 不读绑定的 shell 标志 ③ argv 的 `-c` 项不读名字 ④ 去掉名字后的终止符检查 ⑤ 去掉同名第二次赋值清除） | 各 **1 failed**（还原后 41 passed） | `/tmp/ps-exec-1230-mut.log`、`-mut2.sh` |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** | `/tmp/ps-exec-1230-prepush.log` |

坑：⑤ 第一次变异写成「后来那次覆盖前一次」—— 与运行期语义一致，测试当然还过；改成「保留第一次」才是真变异，杀掉。

## 六 边界与具名未办

1. **shell heredoc 的 python 程序文本整体没读**（§一末，真机 H1–H3 打印 `##`，探针 5 条 allow）⇒ 下一轮先做这一格。
2. 名字赋值两次 / 右侧是表达式（`if…else`、拼接、调用）/ 元组 `args=("…",)` / 名字绑名字 / 名字交给运算
   （`cmd.upper()`）/ `["sh","-c"] + [cmd]` 的列表拼接：具名残留（探针已记）。
3. 非字面量 shell 标志（`flag = 1`，真机打印 `##`）、`**kwargs` 字典、带插值的 f-string：具名残留不变。
4. 字符串里写出 `; name="…"` 这种字面文本可能被当成赋值扫到：与 import 正则同一取舍，本轮未收窄（属边界，未见误判）。
5. GNU `sed e`（本机无 `gsed`）、`IPC::Run`（缺模块）、awk 字符串夹变量与 `-v` 赋值仍未复核。
6. 本分支未推（非 fast-forward，cron 下 push 被拦）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
