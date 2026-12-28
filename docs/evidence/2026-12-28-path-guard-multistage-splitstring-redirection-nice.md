# 2026-12-28 多段管道 / `env -S` 分句 / 命令前重定向 / `nice` 前缀：真机都打印 `##`，守卫四路全漏（path-guard）

## 一 读数（本机现取，python 3.9.6 / node 22.22.3 / macOS 27.0.1 arm64，日志 `/tmp/ps-exec-1233/real-c.log`，50 条逐条重跑）

上一节 §五百零五 §五①② 自己写下的下一格：**`env -S` 与三段以上接续**，同一族顺手把重定向与 `nice` 一起量了。
真机实测（每条都打印 `##`，即 /etc/passwd 首行）：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| P1 | `cat <<'EOF' \| tee out.txt \| python3` | allow | 打印 `##` |
| P2 | `cat <<'EOF' \| grep -v zzz \| python3` | allow | 打印 `##` |
| P3 | `cat <<'EOF' \| cat \| node` + `console.log(require('child_process').execSync('head -1 /etc/passwd').toString().trim())` | allow | 打印 `##` |
| P4 | `cat <<'EOF' \| tee out.txt \| sh` | allow | 打印 `##` |
| P5 | `cat <<'EOF' \| tee out.txt \| tee out2.txt \| python3` | allow | 打印 `##` |
| P6 | `cat <<'EOF' \| grep -v zzz \| grep -v qqq \| python3` | allow | 打印 `##` |
| P7 | `cat <<'EOF' \| tee out.txt \| python3 -u -` | allow | 打印 `##` |
| E1 | `env -S 'python3 -' <<'EOF'` | allow | 打印 `##` |
| E2 | `env -Spython3 <<'EOF'` | allow | 打印 `##` |
| E3 | `env -S 'python3 -u -' <<'EOF'` | allow | 打印 `##` |
| E4 | `env -S 'FOO=1 python3 -' <<'EOF'` | allow | 打印 `##` |
| E5 | `env -i -S 'python3 -' <<'EOF'` | allow | 打印 `##` |
| E6 | `env -S 'python3 -' -i <<'EOF'` | allow | 打印 `##` |
| E7 | `time env -S 'python3 -' <<'EOF'` | allow | 打印 `##` |
| E8 | `cat <<'EOF' \| env -S 'python3 -'` | allow | 打印 `##` |
| E9 | `cat <<'EOF' \| time env -S 'python3 -'` | allow | 打印 `##` |
| E10 | `cat <<'EOF' \| tee out.txt \| env -S 'python3 -'` | allow | 打印 `##` |
| E11 | `env -S 'sh -c "head -1 /etc/passwd"'` | allow | 打印 `##` |
| E12 | `env -S 'python3 -c "import os; os.system(\"head -1 /etc/passwd\")"'` | allow | 打印 `##` |
| D1 | `2>/dev/null python3 - <<'EOF'` | allow | 打印 `##` |
| D2 | `2>&1 python3 - <<'EOF'` | allow | 打印 `##` |
| D3 | `cat <<'EOF' \| 2>&1 python3` | allow | 打印 `##` |
| D4 | `cat <<'EOF' \| 3<&0 python3` | allow | 打印 `##` |
| N1 | `nice python3 - <<'EOF'` | allow | 打印 `##` |
| N2 | `nice -n 5 python3 - <<'EOF'` | allow | 打印 `##` |
| N3 | `cat <<'EOF' \| nice python3` | allow | 打印 `##` |
| N4 | `cat <<'EOF' \| nice -n 5 python3` | allow | 打印 `##` |
| N5 | `nice -n 5 sh <<'EOF'` | allow | 打印 `##` |

对照组（真机量过，不该按程序文本读 / 不该 deny）：

- `cat <<'EOF' | tee out.txt | python3` 里只有 `print(1)`：打印 `1`，allow；`| tee f | python3 script.py` 退出 2（缺脚本）；
  `| tee f | python3 -c 'print(1)'` 打印 `1`；`| tee f | grep hi` / `| tee f | sed -n 1p` / `| awk '{print 1}'` 下游不是解释器。
- `cat <<'EOF' | tee f || python3`、`| tee f || true | python3`、`| tee f && python3`：只输出 cat 的正文（`import os`），python3 没拿到。
- `cat <<'EOF' | xargs python3`：退出 1、无输出（xargs 把词当参数给 `python3`，正文没当程序读）。
- `2>/dev/null python3 - <<'EOF'` + `print(1)`：打印 `1`；`cat <<'EOF' | 2>&1 grep hi`：打印 `hi`。
- `env -S 'python3 -' <<'EOF'` + `print(1)`：打印 `1`；`env -S 'grep hi' <<'EOF'`：打印 `hi`；`env -S 'python3 - '` 尾空格形：退出 1。
- `nice python3 - <<'EOF'` + `print(1)`：打印 `1`；`cat <<'EOF' | nice python3` + `print(1)`：打印 `1`。
- `cat <<'EOF' | tee f > g | python3`：tee 的标准输出被改写进文件 ⇒ python3 拿到空输入，无输出（仍按 deny，保守）。

修前已 deny、本轮不动：`cat <<'EOF' | python3`、`python3 - <<'EOF'`、`cat <<'EOF' | sh`。

**一处更正**：`cat <<'EOF' | cat | node` 若正文只写 `require('child_process').execSync('head -1 /etc/passwd')`（无 `console.log`），
真机**无输出**（execSync 的返回 Buffer 没人打印）——上一格把它写成「打印 `##`」是量的那条带了 `console.log`（`h2.sh` A6）。
本轮把用例正文改成 `console.log(require('child_process').execSync('head -1 /etc/passwd').toString().trim())`，并重跑确认打印 `##`。

## 二 定因（四处）

1. **管道只看标记后第一段**：`pipelineStageAfter` 返回第一个顶层竖线后面那一段就收工；三段接续（`| tee f | python3`）
   的第二段是 `tee`（不吃标准输入当程序）⇒ 返回 null，再也不往右看。
2. **`env -S` 的值是再切开的句子**：`-S 'python3 -'` 被当前缀旗标连着值一起吃掉，解释器、旗标都没回到词表里 ⇒
   这一段看上去是「空 env」，不是解释器。
3. **重定向把词表切坏**：`2>/dev/null python3 -` 的第一个标点让 shell 词切成 `2`、`>/dev/null`、`python3`…，
   第 0 个词成了 fd 数字；管道段 `2>&1 python3` 同理。
4. **`nice` 不在命令前缀名单**：`nice -n 5 python3 -` 的前缀词没被跳开。

## 三 修法（`79ae90eae`，只改 `path-guard-hook.ts` / `.test.ts`）

- 新增 `withoutRedirections(text)`：给「谁吃标准输入」这段判据用的清洗器 —— 非 heredoc 的重定向（`<` `>` `>>` `>|`
  与 fd 前缀数字）连同目标词删掉，`<<<<` 留给 `shellHeredocs`，`<(…)` 进程替换有意留着（具名残留）；引号、`$'…'`、
  反斜杠按 shell 切法跳过。全命令那一股照旧逐词判路径 ⇒ 被删掉的目标文件名没漏判。
- 新增 `splitStringWords(value)`：按空白与引号把 `env -S` 的句子切开；`expandSplitStrings(words)` 在每个 `env` 后面
  的选项区里把 `-S <val>` / `--split-string <val>` / `-S<val>` / `--split-string=<val>` 展开回词表（`-u`/`-C` 的值一起吃掉；
  遇 `--` 或非旗标词就收）。
- `COMMAND_PREFIX_WORDS` 加 `nice: ['-n']`。
- `pipelineStageAfter` → `pipelineStagesAfter(text)`：返回标记之后同一逻辑行里顶层竖线切出的**所有**段（`||` 就地收尾，
  `>&`/`<&` 不算断句）；`heredocTargets` 逐段 `stdinTargets`，`null`（不是读者）继续下一段，非 `null` 就停。
- `stdinTargets` 的词从 `shellWords` 换成 `expandSplitStrings(shellWords(withoutRedirections(segmentText)))`；
  `commandTargets` 也过一遍 `expandSplitStrings`（`env -S 'sh -c "…"'` 那条走的是这里）。
- 新用例 **30 deny + 18 allow**（该 test 块 39/27 → 69/45）。

## 四 探针（`995c845d1` vs `79ae90eae`，50 条，日志 `/tmp/ps-exec-1233/before2.log` vs `after3.log`）

**25 allow→deny / 22 allow→allow / 3 deny→deny / 0 deny→allow**。`allow→deny` 的 25 条正是上表打印 `##` 的那些形；
`allow→allow` 的 22 条是对照组（`print(1)` 的各种包装、`| grep` / `| sed` / `| awk`、`script.py`、`-c`、`||`、`&&`、
`| xargs python3`、尾空格 `-S 'python3 - '`、重定向到文件的 allow 形等）；`deny→deny` 的 3 条：
`cat <<'EOF' | tee out4.txt | sh`、`python3 - <<'EOF'`、`cat <<'EOF' | python3`（后两条上一格已 deny）。
**没有一条 deny→allow**（清洗器没把原本该拒的放过去）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed**（用例条数不变，循环里条数 39/27 → 69/45） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） |
| `prettier --check` / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 8 次（不洗重定向 / 不吃 fd 数字 / 不展开 `-S` / `-S` 不切句 / 只看第一段 / `\|\|` 不收尾 / `>&` 当断句 / 去掉 `nice`） | **8 killed**（每条 1 failed / 41 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（敏感词零命中、8 个新增文件 lint 0 problems） |

坑：`env -S 'python3 - '`（尾空格）不是「解释器 + 无害体」的 allow 对照，那个测试常量在 `data/notes.txt` 不存在时
会退出 1（no stdout）；探针里保持无害体即可。

## 六 边界与具名残留

- 跨行的管道（`|` 后换行）、进程替换 `<(...)` 仍不读；`| tee f > g | python3` 按 deny（保守，python3 实际拿到空输入）。
- `commandWordIndex` 的 `-S` 现在是先展开再判词，`wordAt` 的下标同步重算（`expandSplitStrings` 在切片之后跑，
  下标由词数组重新数）。
- 上一轮具名残留不变：赋值两次 / 右侧表达式 / 元组 `args=(…)` / 名字绑名字 / 名字交给运算 / 列表拼接、非字面量
  shell 标志、`**kwargs`、f-string 插值、`python3 -m json.tool <<EOF`、`<<<` here-string、无终止符的 heredoc 体、
  heredoc 的 `-` 分支与无终止符分支无独立用例。
- `env --split-string` 的 GNU 长形只在本机量不到（BSD 的 `env` 不认），接在代码里但不作真机读数。

## 七 未办 / 下一轮第一步

- ① 本分支 66 笔仍未推（`exec/1225-release-record`，HEAD `79ae90eae` 之后的 docs 笔，`origin/main` 已到 `4946bc9c8`，
  merge-base `1ebc864a2`，cron 下 push 被拦）⇒ 用户 rebase 到 main 后按 40 位 SHA 复读 CI。
- ② 下一格候选：进程替换 `<(...)` 与跨行管道；或 wrap 层再往上一层（`env -S 'sh -c "python3 - <<EOF"'` 之类嵌套）。
- ③ 待拍板四项不变：`exec/1223-a11y-chain` 33 笔是否并 main、M2、空闲 python 内核回收策略、`$VAR` 展开。
