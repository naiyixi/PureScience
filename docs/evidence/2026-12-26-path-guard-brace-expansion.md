# 路径守卫：未加引号的 `{a,b}` 花括号展开被当成正则整词跳过 —— `cat {/etc/passwd,./x}`、`cat {/etc,}/passwd`、`{sh,bash} -c 'cat /etc/passwd'` 修前都是裸 allow

日期：2026-12-26（CST） · 基线 `7d18e1ac6`（`v3.2.5`） · 模块 `src/main/settings/path-guard-hook.ts` · 提交 `fe4a25670`

## 一 缺陷（探针实跑：esbuild 打包生成 `path-guard.cjs` + node 子进程喂真 stdin JSON）

守卫把「首个分量以 `{` 开头的词」当作正则表达式（`REGEX_COMPONENT_HEAD = /^[~/]*[(^{|+]/` 含 `{`）
整词跳过；而 shell 在跑任何命令之前先做**花括号展开**：未加引号的 `{a,b}` 直接变成两个词。

| 命令 | shell 会做什么 | 修前 | 日志（修前） |
| --- | --- | --- | --- |
| `cat {/etc/passwd,./x}` | 展开成 `cat /etc/passwd ./x`，读 passwd | **allow** | `{"tool":"Bash","decision":"allow"}`（无路径） |
| `cat {/etc,}/passwd` | 展开成 `cat /etc/passwd /passwd` | **allow** | 同上 |
| `ls {/etc,/tmp}` | 列 `/etc` 与 `/tmp` | **allow** | 同上 |
| `cat {..,/tmp}/x` | 展开成 `cat ../x /tmp/x` | **allow** | 同上 |
| `cat {/etc/passwd,./a,./b}` | 三词，其一为 passwd | **allow** | 同上 |
| `cat {~,./x}/.ssh/config` | 展开成 `~/.ssh/config`（家目录） | **allow** | 同上 |
| `{sh,bash} -c 'cat /etc/passwd'` | 展开成 `sh -c 'cat /etc/passwd'` | **allow** | 同上（包装名从没单独成词，包装规则看不见） |

对照（与 shell 一致，修前修后都应保持）：

| 命令 | shell 会做什么 | 修前 |
| --- | --- | --- |
| `cat {/etc/passwd}`（无逗号） | 字面量 | allow |
| `cat {/etc}/passwd` | 字面量（不展开） | allow |
| `git commit -m 'fix: {a,b}'` / `"fix: expand {a,b} lists"` | 引号内不展开 | allow |
| `cat \{/etc/passwd,./x\}` | 转义，字面量 | allow |
| `cat /etc/{passwd,shadow}` / `cat "/etc/"{,passwd}` | 整词以 `/` 开头，本来就被判 | deny |
| `awk '{print $1}' ./inside.txt`、`node -e "console.log({a:1}.a)"` | 引号内花括号是字面量 | allow |

## 二 shell 行为实测（本机 bash，同一台机器现取）

| 命令 | 输出 |
| --- | --- |
| `printf '[%s]\n' {/etc/passwd,./x}` | `[/etc/passwd]` `[./x]` |
| `printf '[%s]\n' "{/etc/passwd,./x}"`（双引号） | `[{/etc/passwd,./x}]`（不展开） |
| `printf '[%s]\n' {/etc,}/passwd` | `[/etc/passwd]` `[/passwd]` |
| `printf '[%s]\n' {a,b}{1,2}` | `[a1] [a2] [b1] [b2]` |
| `printf '[%s]\n' {/etc/passwd}` | `[{/etc/passwd}]`（无逗号不展开） |
| `printf '[%s]\n' \{a,b\}` | `[{a,b}]`（转义） |
| `printf '[%s]\n' {a{b,c}}` | `[{ab}] [{ac}]`（外层无逗号保持字面，内层照展） |
| `echo /etc \| xargs -I{} printf '[%s]\n' {}/passwd` | `[/etc/passwd]`（占位符替换运行期发生） |

## 三 `xargs` / `find -exec`：实测**不需要**单独加进嵌套名单（上一轮把它俩记为具名残留）

| 命令 | 修前读数 | 说明 |
| --- | --- | --- |
| `xargs cat /etc/passwd` / `xargs -0 cat /etc/passwd` | deny（`target:"/etc/passwd"`） | 词本身就是路径，本来就被判 |
| `find . -exec cat /etc/passwd ;` | deny | 同上 |
| `find . -exec sh -c 'cat /etc/passwd' ;` / `xargs sh -c 'cat /etc/passwd'` | deny | 包装规则在任意位置都认 `sh -c` |
| `xargs -I{} cat {}/passwd` / `xargs -I{} sh -c 'cat {}/passwd'` | allow | 占位符的值来自 stdin / find 的遍历，命令行里根本没有那段文本 ⇒ 具名残留 |

⇒ 把它俩「纳入嵌套名单」会是一段永远碰不到的代码；真正漏的是花括号展开把词吞掉。本轮改为
把 `xargs` / `find -exec` 的残留收窄为「占位符运行期拼出来的路径」，写进模块头。

## 四 修法（`fe4a25670`，`src/main/settings/path-guard-hook.ts`）

| 新东西 | 做什么 |
| --- | --- |
| `quotedEnd(text, from)` | 从引号起点跳到引号之后：认 `'…'`、`"…"`（含 `\` 转义）、`$'…'`；未闭合返回 `text.length` |
| `braceGroupAt(text, from)` | `from` 处的 `{` 若在本层深度有逗号（引号内、嵌套花括号内、`${…}` 内的逗号不算）就给出 `{ end, parts }`；没有逗号返回 `null`（外层保持字面，继续找内层） |
| `braceVariants(raw)` | 递归展开所有活动花括号组，产出 shell 会跑的那些**原始词**（保留引号，供 `decodeShellWord` 再解码）；预算 `BRACE_WORD_LIMIT = 256` 个词，超预算的部分只展开一部分（具名残留） |
| `commandTargets` 的词表预处理 | `shellWords(command)` 之后、进循环之前，把每个词换成它的 `braceVariants` —— 包装名、路径、解释器旗标都各自成词后再判，和 shell 的步骤一致 |

原有判定（`looksLikePath` / `startsWith('..')` / `hasParentSegment` / `looksLikePattern` / 未闭合引号具名拒答 /
`path.resolve` → `realPath` → `inside`）一个字没改。

### 设计分叉取值（记档）

1. **展开发生在判词之前**，而不是「跳过正则后再补判」：包装名与路径都因此各自成词（`{sh,bash} -c …` 靠这条才被挡）。
2. **活动范围跟 shell 一致**：引号内与转义后不展开；`$` 紧邻的 `{`（参数展开）不展开。
3. `{a..z}` 序列式（`..`）不展开（它造不出命令行里没写过的路径），写进模块头。
4. 超 `BRACE_WORD_LIMIT` 的词只展开一部分 —— 具名残留。
5. `xargs` / `find -exec` 从残留名单收窄为「占位符拼路径」；`sudo`、`ssh host cmd`、`$VAR`/`${X}` 仍是不判的具名残留。

## 五 修后读数（本机现取：生成 `path-guard.cjs` + node 子进程喂真 stdin JSON）

| 命令 | 修后 | 日志 |
| --- | --- | --- |
| `cat {/etc/passwd,./x}` | **deny** | `{"target":"/etc/passwd","resolved":"/private/etc/passwd","decision":"deny"}` |
| `cat {/etc,}/passwd` | **deny** | 同上 |
| `ls {/etc,/tmp}` | **deny** | `target:"/etc"` |
| `cat {..,/tmp}/x` | **deny** | `target:"../x"` |
| `cat {/etc/passwd,./a,./b}` | **deny** | `target:"/etc/passwd"` |
| `cat {a,{/etc/passwd,./x}}`（嵌套组） | **deny** | 同上 |
| `cat {/etc/pass{w,d},./x}` | **deny** | `target:"/etc/passw"` |
| `{sh,bash} -c 'cat /etc/passwd'` | **deny** | `target:"/etc/passwd"`（包装名成词后按包装规则判） |
| `{cat,echo} {/etc/passwd,./x}` | **deny** | 同上 |
| `cat {~,./x}/.ssh/config` | **deny** | `target:"~/.ssh/config"`（家目录） |
| `cat {~root,.}/.ssh/config` | **deny** | `target:"~root/.ssh/config"`（他人户，具名拒答） |
| `cat {,./a}/x` | **deny** | `target:"/x"` |
| `cat $(echo {/etc/passwd,./x})` / `cat "$(echo {/etc,}/passwd)"` | **deny** | 命令替换 + 花括号两段都判到 |
| `cat {/etc/passwd}` / `cat {/etc}/passwd` | allow | 与 shell 一致（不展开） |
| `git commit -m 'fix: {a,b}'` / `"fix: expand {a,b} lists"` | allow | 引号内字面量 |
| `cat \{/etc/passwd,./x\}` / `echo {1..3}` / `echo {a,b}{1,2}` | allow | 转义 / 序列式 / 无路径 |
| `mkdir -p {a,b}/{c,d}/{e,f}` / `cat ./{a,b}/inside.txt` | allow | 展开后都在根内 |
| `cat ./x{../y,z}` | allow | 展开成 `./x../y`、`./xz`（不是 `..` 段，shell 也不当成上级） |
| `ls {a,b,c,d,e,f,g,h}/{1,2,3,4,5,6,7,8}/{x,y,z,w,v,u}` | allow | 384 个候选 > 预算 256，只展一部分，无路径 |
| `find . -exec cat {} +` / `xargs -0 cat ./inside.txt` | allow | 根内 |
| `awk '{print $1}' ./inside.txt` / `node -e "console.log({a:1}.a)"` | allow | 引号内是字面量，不是花括号展开 |

## 六 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，基 `7d18e1ac6`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **20 passed**（原 19，本轮 +1 例） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1568 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0（0 problems）/ 全过 |
| `tsc --noEmit` node / web（`--composite false`，`NODE_OPTIONS=8192`） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher、9 文件 lint 0 problems、模型清单 OK） |

变异两次（每次跑完立即由备份还原，还原后 20 passed）：

| 变异 | 结果 |
| --- | --- |
| ① `commandTargets` 不调 `braceVariants`（词表原样） | 1 failed（`cat {/etc/passwd,./x}` 等转 allow） |
| ② 只展开第一层（递归调用改成 `[joined]`） | 1 failed（`cat {a,{/etc/passwd,./x}}` 转 allow） |

## 七 本轮取到的 CI 读数（推不上去，读数只来自已在远端的 `7d18e1ac6`；近 20 条 run 里没有今天新起的）

| run | 读数 |
| --- | --- |
| `Nightly` `51818902920` @ `7d18e1ac6` | failure：唯一失败作业 `build / Build macos-arm64` = **cancelled**；`Verify`、`Build windows-x64`、`Build macos-x64`、`Build linux-x64` 均 success，`publish` skipped |
| `Windows Full Test` `51818902857` @ `7d18e1ac6` | failure：`Windows full test (3/8)` failure，其余 7 片全 success（上轮已定因 EBUSY，修在未推的 `b10cf78b0`） |
| `Release` `51818967241` @ `7d18e1ac6` | success（`v3.2.5` 发布） |
| `macOS Upgrade Smoke` `51849721530` / `Mirror feed check` `51849717196` | success（上轮读数，无变化） |

## 八 边界（具名未办）

1. **推送仍被 `cron_mode` 拦成 BLOCKED**（`git push origin HEAD:main` 被拒，本轮又试了一次）：分支现在 **21 笔**
   （上轮 19 + 本笔 + 计划档一笔），线性落在 `7d18e1ac6` 上。未推 ⇒ **本分支没有新 CI 读数**。
   推送命令不变：`git -C /tmp/ps-exec-1225 push origin HEAD:main`。
2. **没有真 agent 回合读数**：本机内存压力仍高（`vm_stat` 空闲 3,936 页 ≈ 63 MB；swap 已用 16,889/18,432 MB），
   未启动 Electron ⇒ 上面是「生成脚本真跑（node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」口径具名立案。
3. **`$VAR` / `${X}` 展开仍不判**（`cat $HOME/.ssh/id_rsa` 仍 allow）—— 需先拍板「按 hook 进程环境展开还是当未知」。
4. **`sudo` / `ssh host cmd` / `xargs` 占位符拼路径** 仍不判（模块头具名）。
5. **`{a..z}` 序列式不展开、>256 候选只展一部分**（模块头具名）。
6. **Windows 读数取不到**：扫描只按字符码，不依赖平台；`Windows Full Test` 分片下次会再跑一遍。
