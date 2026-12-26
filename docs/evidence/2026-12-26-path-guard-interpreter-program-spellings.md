# 路径守卫：解释器的程序文本换个拼法就没被判 —— `python3 -c"…"`、`perl -e'…'`、`node --eval`、`node -p` 修前都是裸 allow

日期：2026-12-26（CST，第三轮） · 基线 `c04cf8e51` · 模块 `src/main/settings/path-guard-hook.ts` · 提交 `3992d5780`

## 一 缺陷（探针实跑：esbuild 打包生成 `path-guard.cjs` + node 子进程喂真 stdin JSON）

守卫读解释器程序文本只有一种写法：`-c` / `-e` 单独成词、程序文本是下一个词。程序文本贴在旗标后面、
夹在选项簇里、或走 node 的长选项时没有一处命中，于是那段程序从未被判 —— 而解释器真的跑了它，
`open('/etc/passwd')` 真的读了文件。

真机执行实测（同一台机器，2026-12-26）：

| 写法 | 真机结果 |
| --- | --- |
| `python3 -c"print('PY_OK')"` | 打印 `PY_OK`（exit 0） |
| `python3 -ic"print('PYIC_OK')"` / `python3 -uc"print('PYUC_OK')"` | 都打印（选项簇 + 贴着的程序） |
| `perl -e'print "PERL_OK\n"'` / `perl -E'print "PERLE_OK\n"'` | 都打印 |
| `perl -ne'print if /PERL_NE/'`（stdin 喂 `PERL_NE`） | 打印 `PERL_NE` |
| `ruby -e'puts File.read("/etc/hosts").lines.first'` | 打印 `##` |
| `node --eval "console.log('EVAL_OK')"` / `node --eval="…"` | 打印 `EVAL_OK` |
| `node -p "…"` / `node --print "…"` / `node -pe "…"` | 打印（v22.22.3） |
| `bun -e "…"` / `bun -e"…"` | 都打印（1.3.14）→ 具名残留 |
| `bash -c'echo X'` / `sh -c'…'` / `zsh -c'…'` / `dash -c'…'` / `ksh -c'…'` / `bash -lc'…'` | **shell 拒绝**（`invalid option`）⇒ 不是洞，不判 |
| `node -e"console.log('NODE_OK')"` | **node 拒绝**（`bad option: -econsole.log…`）⇒ 不是洞，不判 |

守卫修前读数（探针 `allow` = 日志里 `{"tool":"Bash","decision":"allow"}`，无路径）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `python3 -c"print(open('/etc/passwd').read())"` | **allow** | deny（`/private/etc/passwd`） |
| `python -c"print(open('/etc/passwd').read())"` | **allow** | deny |
| `python3 -uc"print(open('/etc/passwd').read())"` | **allow** | deny |
| `perl -e'print open("/etc/passwd")'` / `perl -E'…'` | **allow** | deny |
| `ruby -e'puts File.read("/etc/passwd")'` | **allow** | deny |
| `node --eval "require('fs').readFileSync('/etc/passwd')"` | **allow** | deny |
| `node --eval="require('fs').readFileSync('/etc/passwd')"` | **allow** | deny |
| `node --print "…('/etc/passwd'…)"` / `node -p "…"` / `node -pe "…"` | **allow** | deny |

修前修后都保持 allow 的对照：

| 命令 | 为什么仍 allow |
| --- | --- |
| `python3 -c"print('hello world')"` / `python3 -c"import sys; print(sys.version)"` | 程序里的字面量不是位置 |
| `python3 -m py_compile ./inside.py` | `-m` 不是程序旗标 |
| `perl -MEncode -e 'print 1'` | `-MEncode` 里的 `E` 不当程序旗标读出问题（`ncode` 无引号字面量），后面的 `-e` 照旧判 |
| `node -p '1+1'` | 字面量不是位置 |
| `python3 -c"print(open('./inside.txt').read())"` / `node --eval "…('./inside.txt')"` / `node -p "…('./inside.txt'…)"` | 字面量在根内 |
| `node -e"console.log('ok')"` / `node -e"…('/etc/passwd'…)"` | node 自己不认这个拼法（`bad option`），什么都没打开 |
| `bash -c'cat /etc/passwd'` / `sh -c'…'` / `bash -lc'…'` / `bash -c"…"` / `bash -c$'…'` | shell 拒这个拼法（`invalid option`），什么都没打开 |

`perl -MEncode -e 'print open("/etc/passwd")'` 修后仍是 deny（旗标扫描不因 `-MEncode` 提前收手）。

## 二 修法（`3992d5780`，`src/main/settings/path-guard-hook.ts`）

| 新东西 | 做什么 |
| --- | --- |
| `INTERPRETER_PROGRAM_FLAGS` | `python/python3: 'c'`、`perl: 'eE'`、`ruby: 'e'`、`node: 'ep'`（原表只有单个字母） |
| `INTERPRETER_GLUED_PROGRAM` | `['python','python3','perl','ruby']`：真机上认「旗标后贴着程序」的只有这几个；`node` 贴着的 `-e` 它自己就拒 |
| `INTERPRETER_LONG_PROGRAM_OPTIONS` | `node: ['eval','print']`（`--eval 文本` 与 `--eval=文本` 两种） |
| `interpreterPrograms(name, words, from)` | 从解释器名之后扫到下一个分隔符：短选项按字母簇扫到程序旗标字母，簇里有剩余字符则是程序文本（仅当该解释器认这种拼法），旗标在词尾则取下一个词；`--` 长选项按 `name[=值]` 取（等号或下一个词） |
| `commandTargets` 里的消费点 | 改成 `for (const program of interpreterPrograms(...))` 逐个跑 `sourceLiterals`，判据仍是原来的 `looksLikePath` / `..` / `hasParentSegment` / `looksLikePattern` / `://` |

模块头新增一条 bullet 记下这一族与「哪些拼法真会运行」的实测边界。原有判定一个字没改。

## 三 后置读数（本机现取，同一探针）

见 §一 的「修后」列；另：探针两个用例表里 11 条修前 allow 的拼法全部转 deny，所有对照（含 shell 拒的
拼法与根内字面量）全部保持 allow。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，已 rebase 到 `c04cf8e51`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **22 passed**（原 21，本轮 +1 例：11 条 deny + 8 条 allow 控制 + 1 条 `-MEncode` 下仍 deny） |
| `vitest run src/main/settings` | 105 + 1 skipped files / **1570 passed**（3 skipped） |
| `eslint --no-cache` 两文件 | EXIT=0 |
| `prettier --check` 两文件 | 全过 |
| `npm run typecheck:node` / `typecheck:web`（`NODE_OPTIONS=8192`） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | 见本轮汇报 |
| 变异两次 | ① `glued = false` ⇒ 1 failed；② 长选项表清空 ⇒ 1 failed（还原后 22 passed） |

## 五 具名残留（下一轮候选）

1. `curl file:///etc/passwd`（与 `file://` 任何本地读）修后仍 allow —— 「URL 是去取的」那条豁免把 `file:` 也算进去了，
   而 `file://` 正是本地打开。修前量到 `curl -s file:///etc/hosts` 真读出了内容（curl 8.7.1）。
2. `printf 'cat /etc/passwd' | sh`（管道喂给 shell，需拍板）。
3. `$VAR` / `${X}` 展开（需拍板：按 hook 进程环境还是当未知）。
4. `awk` / `osascript -e` / `bun -e` 的程序文本不读（`bun -e` 实测两种写法都跑了并读了 `/etc/hosts`；
   `osascript` 的本机执行未测——cron 下安全守卫拦下 osascript 调用）。
5. `ssh host cmd` / `scp host:/path` / `xargs -I{}` 占位符拼路径。
