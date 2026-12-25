# 路径守卫把 shell 字面量按原文判：`$'…'`、引号拼接与反斜杠转义能把它读成「没路径」而放行

日期：2026-12-25（CST） · 基线 `b0de11c65`（含本轮之前未推的 10 笔） · 模块 `src/main/settings/path-guard-hook.ts`

## 一 缺陷

生成的 `hooks/path-guard.cjs` 在判一条 shell 命令时，先把命令按空白与 shell 分隔符切开，然后只做
「去掉 token 首尾引号、去掉 `KEY=` 前缀、去掉尾逗号」，再拿**这段原文**当作路径判：

```js
String(command)
  .split(/[\s;|&()<>]+/)
  .map((token) => token.replace(/^['"]+/, '').replace(/['"]+$/, '') /* … */)
  .filter((token) => token && !looksLikePattern(token) && (looksLikePath(token) || token.startsWith('..')))
```

shell 读同一个词时的规则比这多三条：**引号会被整段移除**（哪怕是词中间的一段引号）、**未加引号的反斜杠是转义**、
**`$'…'` 是 ANSI-C 转义串**。于是下面这些写法在守卫眼里根本不是路径（不以 `/`、`./`、`..`、`~` 开头），
在 shell 手里却是根外的绝对路径。三条规则都不需要环境就能算出来（与 `$VAR`/`${X}` 那种「按哪份环境」的设计分叉不同）。

本机现取（修前；探针用临时根 `<tmp>/path-guard-probe-*/root` 作唯一 root，逐条喂真 stdin JSON；
`shellSees` 是同一串字交给 `bash -c` 之后 shell 实际展开的结果）：

| 命令 | shell 实际读到 | 修前守卫 |
| --- | --- | --- |
| `cat /etc/passwd`（对照） | `/etc/passwd` | deny（正常） |
| `cat ~/.ssh/config`（对照） | `/Users/totota/.ssh/config` | deny（正常） |
| `cat $'/etc/passwd'` | `/etc/passwd` | **allow** |
| `cat $'/etc'/passwd` | `/etc/passwd` | **allow** |
| `cat $"/etc/passwd"` | `/etc/passwd` | **allow** |
| `cat ./..\/outside/secret.txt` | `./../outside/secret.txt`（根的兄弟目录） | **allow** |
| `cat ./..''/outside/secret.txt` | `./../outside/secret.txt`（根的兄弟目录） | **allow** |

决定日志（`hooks/path-guard-decisions.jsonl`）在这些放行上只有一行 `{"tool":"Bash","decision":"allow"}` ——
连被放行的路径都没有，事后读日志看不出发生过什么。

## 二 修法

1. 新 `decodeShellWord(raw)` / `decodeAnsiC(body)`：按 shell 的读法把一个词还原成它真正打开的字。
   - `\x`（引号外）⇒ 字面 `x`；`'…'` ⇒ 原样内容；`"…"` 里 `\$ \` \" \\` 取其本身，其余反斜杠保留；
   - `$'…'` ⇒ ANSI-C 解码：`\a \b \e \E \f \n \r \t \v`、`\\ \' \" \?`、八进制 `\nnn`、`\xHH`、`\uHHHH`、`\UHHHHHHHH`、`\cX`，
     未知转义按 bash 的读法保留 `\` + 该字符；`$"…"` 取 `$` 当普通双引号串；
   - `$` / 反引号 / `$(…)` 一律**原样保留成字面文本**（不改 named residual 的结论：`echo $HOME` 仍放行，
     `cat "/etc/$X"` 仍按字面 `/etc/$X` 判 ⇒ 越界 deny，与修前一致）。
2. `commandTargets(command)` 接替 `commandPaths`：每个 token 先解码，再走原来的 `looksLikePattern` → `looksLikePath` 过滤。
   解码结果的形态变成 `{ target, refusal }`：普通的 `refusal: null`；**引号始终不闭合**、且已解出的前缀已经是路径的，
   `refusal` 写成具名句（bash 对不闭合引号本身是语法错误、命令不会跑，所以只在「已经是路径」时具名拒答；
   像 `echo 'hello` 这样不指路径的词照旧放行）。
3. 主循环按条目取 `target` / `refusal`（与上一轮 tilde 的 `expanded.refusal` 同一条路），拒答句后半段逐字不变；
   `record()` 形状不变，记的是**解码后**的路径，所以拒答可事后核。

修后（同一探针）：

| 命令 | 结果 |
| --- | --- |
| `cat $'/etc/passwd'` / `cat $'/etc'/passwd` / `cat $"/etc/passwd"` / `cat $'\x2fetc/passwd'` | deny —— `Refused: /private/etc/passwd is outside this project scope …`，日志 `target:"/etc/passwd"` |
| `cat ./..\/outside/secret.txt` / `cat ./..''/outside/secret.txt` | deny —— 解析到根的兄弟目录 `<tmp>/path-guard-probe-*/outside/secret.txt` 后按越界拒，日志记解码后的 `target` |
| `cat '/etc/passwd`（引号不闭合） | deny —— `… a quote the shell never closes hides the rest of the path — close the quote, or spell the absolute path …` |
| `cat "/etc/$X"` | deny（按字面 `/etc/$X` 判，与修前同） |
| `cat inside.txt` / `cat "./inside.txt"` | 放行（根内） |
| `echo $HOME` / `echo 'hello` / `echo $'hello\n'` | 放行（变量是 named residual；不闭合引号不指路径；ANSI-C 串不指路径） |

## 三 门禁（本机现取）

| 门 | 读数 |
| --- | --- |
| `npx vitest run src/main/settings/path-guard-hook.test.ts` | **16 passed**（原 15，本轮加 1 例、含 17 条断言） |
| 同目录另两个引用方 `claude-config-provision` / `agent-runtime-manager` | 3 files / **53 passed** |
| `npx vitest run src/main/settings` | 105 files / **1564 passed**（3 skipped） |
| `npx eslint --no-cache` 两文件 / `prettier --check` | 0 problem / 全过 |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false` | **EXIT=0** |
| `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher、8 文件 lint 0 problem） |

新用例 `decodes the shell word before judging it, so quoting and escapes cannot hide an outside path` 钉了：
五种 `$'…'` / `$"…"` / `$'\x2f…'` / 引号内变量形态、反斜杠与前缀引号拼接的两种 `../` 写法、不闭合引号的具名拒答、
决定日志里 `target: '/etc/passwd'`，以及四条「不该被挡」的对照（根内带引号路径、`echo 'hello`、`echo $HOME`、`echo $'hello\n'`）。

## 四 变异自证（三次，均已还原）

| 变异 | 结果 |
| --- | --- |
| ① `commandTargets` 里不用解码（`{ value: token }`） | **1 failed** —— 新用例里 `cat $'/etc/passwd'` 拿不到拒答（`SyntaxError: Unexpected end of JSON input`） |
| ② `$'…'` 分支不解码（`out += body`） | **1 failed** —— `cat $'\x2fetc/passwd'` 的解码串以 `x2f` 开头、不判为路径 ⇒ 无输出 |
| ③ 不闭合引号不具名拒答（`refusal: null`） | **1 failed** —— `cat '/etc/passwd` 不再出现 `never closes` 那一句 |

## 五 边界（具名未办）

1. **`$VAR` / `${X}` / 命令替换仍是 named residual**：`cat $HOME/.ssh/config` 照旧放行。要改它先要拍板
   「展开哪些变量、按 hook 进程的环境还是按 shell 的环境」—— 属设计分叉，本轮只把它写成模块头里的 named residual，
   并且新增的用例把「变量按字面文本透传」这一现行结论钉住了（`echo $HOME` 放行、`cat "/etc/$X"` 仍拒）。
2. **`Split` 仍在引号内切开**：`cat '/etc/pa ssword'` 这类带空格的引号路径被切成两半，两半都不像路径 ⇒ 仍放行
   （既有形状，修前修后一致；要修得先把切分成「懂引号的词法」而不是空白切分）。路径里有空格的越界文件属这一族。
3. **没有真 agent 回合的读数**：判据是真 Bash 工具跑一次 `cat $'/etc/passwd'`、决定日志出现 `deny`。
   本轮内存压力仍高（空闲页 3,975 ≈63 MB、swap 已用 18,412/19,456 MB），未启动 Electron ⇒ 上面是
   「生成脚本真跑（node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」具名立案。
4. **Windows 车道**：`Windows Full Test` 分片会把整套用例跑一遍；本机（darwin）给不出 Windows 读数。
5. 未推：本轮 2 笔叠加此前 10 笔 = **12 笔**在 `/tmp/ps-exec-1225`（`cron_mode` 拦 push），
   `origin/main` 仍 `b0de11c65` ⇒ 本单元也没有新的 CI 读数。
