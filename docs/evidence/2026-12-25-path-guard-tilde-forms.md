# 路径守卫的 tilde 形式：`~root` / `~-` 被当成相对 token 判「在根内」，shell 却展开到根外

日期：2026-12-25（CST） · 基线 `b0de11c65`（含本轮之前未推的 8 笔）· 模块 `src/main/settings/path-guard-hook.ts`

## 一 缺陷

守卫（生成的 `hooks/path-guard.cjs`）把工具输入里读成路径的 token 交给 `path.resolve(cwd, …)` 判定，
原来那一步只展开两种写法：

```js
const expanded = target.replace(/^~(?=\/|$)/, os.homedir())
```

只会命中 `~/…` 与裸 `~`。而 shell 还会展开另外三种 tilde 形式，守卫既不展开也不拒答：

| 写法 | shell 里是什么（本机 `bash -c` 实测） |
| --- | --- |
| `~root/.ssh/config` | `/var/root/.ssh/config`（`echo ~root/...` 逐字） |
| `~-` | `$OLDPWD`（`cd /tmp && cd /var && echo ~-` ⇒ `/tmp`） |
| `~+` | `$PWD` |
| `~otheruser/notes.txt` | 那个账户的家目录 |

`looksLikePath` 认 `value.startsWith('~')`，所以这些 token **被判了**，但 `path.resolve(cwd, '~root/.ssh/config')`
= `<cwd>/~root/.ssh/config` —— 落在项目的根里 ⇒ **放行**，决定日志里只有一行 `allow`。
Bash 工具正是把这串字交给 shell 跑的：shell 一展开，读到的就是根外的文件。

**同族的第二个形状**：`looksLikePattern` 的头判 `/^[~/]*[(^{|+]/` 会把**裸** `~+` / `~-` 读成「一个正则程序」
（`+` 和 `-` 在它眼里是量词类元字符），token 在过滤阶段就被丢掉 ⇒ 连判定都没有。

本机现取（修前；探针用临时数据根做 roots，逐条喂真 stdin JSON）：

```
CMD "cat ~/.ssh/config"        => {"permissionDecision":"deny", …}      （正常）
CMD "cat ~root/.ssh/config"    => (无输出 ⇒ 放行)
CMD "cat ~-/.ssh/config"       => (无输出 ⇒ 放行)
CMD "ls ~+/project/file"       => (无输出 ⇒ 放行)
CMD "ls ~otheruser/notes.txt"  => (无输出 ⇒ 放行)
```

## 二 修法

1. 新 `expandTilde(value, cwd, oldPwd)`，返回 `{ path }` 或 `{ refusal }`：
   - `~` ⇒ `os.homedir()`；`~/…` 与 Windows 写法 `~\…`（按分界字符的 charCode 47/92 判，不在模板字面量里写反斜杠）
     ⇒ `path.join(os.homedir(), 余下)`；
   - `~+` / `~+/…` ⇒ payload 的 `cwd`；`~-` / `~-/…` ⇒ `process.env.OLDPWD`（非空且是绝对路径时）；
   - `~name…` ⇒ 拒答；`~+`/`~-` 拿不到可用基路径（hook 进程没有 `OLDPWD` 就是这种）⇒ 拒答，**不猜**。
2. 主循环：拒答形态（`path` 为 `undefined`）跳过根内判定直接拒；拒答句首改为可替换的
   `expanded.refusal`，后半段（`Allowed roots: … (resolved: …); start from …; to reach another folder …`）**逐字不变**；
   `record()` 仍是 `{ tool, target, resolved, decision }`，未解析时 `resolved` 为 `null`。
3. `looksLikePattern`：整 token 为 `~+` / `~-` 时不再当正则程序。

修后（同一探针，`OLDPWD=''`）：

| 命令 | 结果 |
| --- | --- |
| `cat ~/.ssh/config` | deny（句首 `Refused: /Users/totota/.ssh/config is outside this project scope`，与修前逐字同） |
| `cat ~root/.ssh/config` | deny —— `Refused: the shell reads ~root as another account home, which this guard cannot resolve — spell the absolute path. …` |
| `cat ~-/.ssh/config` / `ls ~-` | deny —— `… the shell reads ~- as the previous directory, which this guard cannot resolve here …` |
| `ls ~+/notebooks`（cwd 在根内） | 放行（`~+` 就是当前目录） |
| `ls ~+`（cwd 在根外） | deny —— 句子给的是解析后的绝对路径 + `outside this project scope` |
| `cat ~\Documents\notes.txt`（Windows 写法） | deny —— 解析到 `<家目录>/Documents\notes.txt` 后按越界拒 |
| `cat ./~notes.txt` | 放行（名字以 `~` 开头的项目内文件写相对路径仍可达） |

## 三 门禁（本机现取）

| 门 | 读数 |
| --- | --- |
| `npx vitest run src/main/settings/path-guard-hook.test.ts` | **15 passed**（原 14，本轮加 1 例、内含 7 条断言） |
| `claude-config-provision.test.ts` + `agent-runtime-manager.test.ts`（同目录仅有的另两个引用方） | 2 files / **37 passed** |
| `npx eslint --no-cache`（两文件） / `prettier --check` | 0 problem / 全过 |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false` | **EXIT=0** |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| `bash scripts/pre-push-checks.sh` | 见本轮报告（退出码 0） |

新用例 `refuses the shell tilde forms it cannot resolve instead of reading them as a relative token`
另外钉了两件小事：决定日志里记的是 `{ tool: 'Bash', target: '~root/.ssh/config', decision: 'deny' }`；
`~-` 在 `OLDPWD` 有值且指向根外时走的是普通越界句（`outside this project scope`），不是「无法解析」那句。

## 四 变异自证（三次，均已还原）

| 变异 | 结果 |
| --- | --- |
| ① 调用点换回旧逻辑（`charAt(0)==='~' && (len===1 || charAt(1)==='/')` 才展开） | **1 failed** —— 新用例里 `cat ~root/.ssh/config` 拿不到拒答（`SyntaxError: Unexpected end of JSON input`） |
| ② 去掉 `looksLikePattern` 的 `~+` / `~-` 例外 | **1 failed** —— 裸 `ls ~-` 无输出 |
| ③ `~+` 不再从 cwd 解析（`base` 只认 `~-`） | **1 failed** —— `expected '{"hookSpecificOutput":{"hookEventName…' to be ''`（`ls ~+/notebooks` 被误拒） |

## 五 边界（具名未办）

1. **`$VAR` / `${X}` / 命令替换仍放行**：`cat $HOME/.ssh/config` 这类 token 从来不被读成路径
   （生成脚本的原话是「allows anything it cannot read as a path」）。改它要先拍板「展开哪些变量、按 hook 进程的环境
   还是按 shell 的环境」，属设计分叉 —— 本轮只在模块头把它写成 **named residual**，没有顺手放开或顺手拒。
2. **没有真 agent 回合的读数**：判据是真 Bash 工具跑一次 `cat ~root/.ssh/config`、决定日志里出现 `deny`。
   本轮内存压力高（空闲页 ≈64 MB、swap 已用 18.4/19.5 GB），未启动 Electron ⇒ 上面是「生成脚本真跑（node 子进程 +
   真 stdin JSON）」的读数，按「单测不算实机」具名立案。
3. **`~\…` 的 Windows 语义**：在 darwin 上用分界字符模拟（92），Windows 车道会把整套用例跑一遍
   （`Windows Full Test` 分片），本机给不出 Windows 读数。
4. 名字以 `~` 开头的项目内文件（`~notes.txt`）：现在按 shell 的读法当「另一个账户」，要写 `./~notes.txt` 才放行。
