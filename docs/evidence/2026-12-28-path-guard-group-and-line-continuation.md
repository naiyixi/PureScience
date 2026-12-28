# 2026-12-28 子 shell / 花括号组里的读者与跨行管道（反斜杠续行）：真机都打印 `##`，守卫两路全漏（path-guard）

## 一 读数（本机现取，python 3.9.6 / node 22.22.3 / macOS 27.0.1 arm64）

日志三份：`/tmp/ps-exec-1234/real.log`（19 条）、`real2.log`（20 条）、`real3.log`（14 条对照），逐条用
`bash -c` 真跑、cwd 是全新临时目录，判据是 stdout 首行有没有 `##`（/etc/passwd 首行）。

上一节 §五百零六 §七② 自己写下的下一格：**进程替换 `<(...)` 与跨行管道**，同一族顺手量了「管道段外面
再包一层」（子 shell / 花括号组）与「heredoc 自己的命令被包一层」。修前 **12 条**真机打印 `##`、守卫写的是裸 allow：

| # | 命令（首行） | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| L3 | `cat <<'EOF' \| \` + 换行 + `python3` | allow | 打印 `##` |
| L3c | `cat <<'EOF' \| \` + 换行 + `grep -v zzz \| \` + 换行 + `python3` | allow | 打印 `##` |
| L3f | `cat <<'EOF' \| \` + 换行 + `node` | allow | 打印 `##` |
| G1 | `cat <<'EOF' \| ( python3 )` | allow | 打印 `##` |
| G2 | `cat <<'EOF' \| { python3; }` | allow | 打印 `##` |
| G3 | `cat <<'EOF' \| (python3 -)` | allow | 打印 `##` |
| G4 | `cat <<'EOF' \| { python3; }`（同 G2，第二份用例） | allow | 打印 `##` |
| W1 | `( python3 ) <<'EOF'` | allow | 打印 `##` |
| W2 | `{ python3; } <<'EOF'` | allow | 打印 `##` |
| W3 | `{ python3 -; } <<'EOF'` | allow | 打印 `##` |
| W4 | `( python3 - ) <<'EOF'` | allow | 打印 `##` |
| C1 | `cat <<'EOF' \| ( python3 - <<'INNER' )` | allow | 无输出（退出 0；语法上里层 heredoc 没跑）—— 修后按 deny（保守） |

**同族里真机量了但不成立的形**（不能写成缺陷）：`cat <<'EOF' |` **换行（不带反斜杠）`python3` 那三种**
（L1/L2/L4/L5/L6）真机是 bash `syntax error: unexpected end of file`，一个字都没执行 —— 守卫放行不丢东西，
本轮不改它们，也不当成读数。对照：带反斜杠续行的四条（L3/L3c/L3f、L3e `| tee f \` + 换行 + `| python3`）都真的跑起来了。

**进程替换**（下一格，本轮只量）：`cat <(head -1 /etc/passwd)`（S1）、`bash <(cat <<'EOF' …)`（S3）修前就 deny；
`python3 <(echo 'import os; os.system("head -1 /etc/passwd")')`（S2）、`python3 <(cat <<'EOF' … EOF)`（S4）、
`cat <<'EOF' > >(python3)`（S5）、`python3 < <(echo …)`（S6）四条真机打印 `##` 而守卫 allow ⇒ 具名残留。

**复合命令**：`cat <<'EOF' | if true; then python3; fi`（K1）与 `… then python3 -; fi`（K2）真机打印 `##`，
守卫 allow ⇒ 具名残留（要在 `;` 分隔的命令里找读者，与本轮不是同一处）。

## 二 定因（四处，都在「正文归谁吃」这条判据上）

1. **词表在 `( ` / `{` 处断**：`shellWords` 把 `(`、`)` 当断词符，`{`/`}` 不是词里认得的字符 ⇒ 段
   ` ( python3 ) ` 的第 0 个词根本不是 `python3`（`commandWordIndex` 认不出解释器）⇒ `stdinTargets` 返回 null
   （读成「这一段不接正文」），接着就没有下一段可看。
2. **反斜杠续行粘在第一个词上**：`pipelineStagesAfter` 的段切片把 `\`+换行原样留着，`shellWords` 把它当成
   转义 ⇒ 第 0 个词是「换行+python3」这一整个词。
3. **`pipelineStagesAfter` 在组内也断句**：`|` 与 `;` 不看 `( … )` / `{ … }` 的深度 ⇒
   `{ python3; }` 被 `;` 切成 `{ python3`（`}` 丢了），`( tee f | python3 )` 被 `|` 切成两段（碰巧还 deny）。
4. **heredoc 自己的命令被包一层时段是空白**：`shellHeredocs` 的 `segmentStart` 在 `(` `)` 之后重置 ⇒
   `( python3 ) <<'EOF'` 的「自己的段」只剩一个空格，`stdinTargets` 拿到空词表。

## 三 修法（`570ea4c6d`，只改 `path-guard-hook.ts` / `.test.ts`）

| 落点 | 内容 |
| --- | --- |
| `joinLineContinuations(text)`（新） | 引号外与双引号 / `$'…'` 内把 `\`+换行（含 `\r\n`）换成空白；单引号里是字面字符，原样留着 |
| `wrappedGroup(text)`（新） | 整段被一层 `( … )` 或 `{ … }` 包住才算包装：扫深度（跳过引号与转义），第 0 个字符那一层必须收在最后一个字符；返回里面的文本 |
| `stageReaderTargets(text, body, level)`（新） | 先问这一整段（`stdinTargets`），null 再看它自己的管道段（`pipelineStagesAfter`）—— `( tee f | python3 )` 这种「组里还是一条管道」也照原判据逐段看 |
| `trailingGroup(text)`（新） | 行首到标记前那段文本里，最后一个顶层组若正好收在行尾（之后只有空白）就返回它；前后还夹别的词就 null |
| `stdinTargets` | 先把段文本过 `joinLineContinuations`；若是 `wrappedGroup` 就交给 `stageReaderTargets` 判里面的命令 |
| `pipelineStagesAfter` | 源文本先过 `joinLineContinuations`；`(` `{` / `)` `}` 记深度，`|` `;` `&` 只在深度 0 断句（`&` 的 `>&`/`<&` 例外照旧） |
| `shellHeredocs` | 新增 `lineStart`（每条逻辑行起点的下标，含 `readBodies` 之后），跟 `lineEnd` / `segmentStart` 一起进 `found` |
| `heredocTargets` | 自己的段判不出读者时，用 `trailingGroup(command.slice(lineStart, heredoc.at))` 找包住命令的组再判（`( python3 ) <<'EOF'`）；管道段改用 `stageReaderTargets` |

新用例 **14 deny + 14 allow**（该用例块 69 deny / 45 allow → 83 / 59）。

## 四 探针（`995c845d1` 之后的 `c2d83b6e1` vs `570ea4c6d`，39 条，日志 `/tmp/ps-exec-1234/before2.log` vs `after2.log`）

**12 allow→deny / 17 allow→allow / 10 deny→deny / 0 deny→allow**；另加 14 条对照（`/tmp/ps-exec-1234/after3.log`）**全部 allow**。

- allow→deny 的 12 条：上表 L3 / L3c / L3f / G1–G4 / W1–W4 / C1。
- 仍 allow 的 17 条：进程替换 S2 / S4 / S5 / S6、复合命令 K1 / K2、bash 语法错那 6 条（L1/L2/L4/L5/L6/M1）、
  无害对照 W5 / G7 / G8 / G9 / P1。
- 对照 14 条真机都打 `1` / `hi` / `a b`（`print(1)`、`grep hi`、`echo {a,b}`、`print(open('data/notes.txt').read())`
  的 A10 在无 `data/notes.txt` 的临时目录里退出 1，判据是 allow）。

**踩到的一次坑（切记）**：第一版 `pipelineStagesAfter` 的补丁把 `const stages = []` 删掉了 ⇒ 守卫每次抛
`stages is not defined`，而生成脚本的入口是 `try { main() } catch { record({ decision: 'error' }) }` —— 异常**照写 allow**，
探针读出来是一排 `allow`（看着像「修了没生效」）。判据只认决策日志里有没有 `decision":"error"`，不认「allow」这个字。
修后决策日志 `error` 0 条（`/tmp/ps-exec-1234/dbg.out` 那一趟留下的 3 条就是第一版）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，commit `570ea4c6d`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed**（用例条数不变，循环里 69/45 → 83/59） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） |
| `prettier --check` / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 5 次（行接续不接 / 不拆包装 / 组内照旧断句 / 不看行首那一组 / 段里管道不递归） | **5 killed**（每条 1 failed / 41 passed） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（敏感词零命中、新增文件 lint 0 problems） |

坑二：`path-guard-hook.ts` 里的注释是在模板字符串里 —— 写 `\ 换行` 会被 `no-useless-escape` 拦（`\` 要写成 `\\`）。

## 六 边界与具名残留

- 进程替换 `<(...)` / `>(...)` 不读（S2 / S4 / S5 / S6 真机打印 `##` 而 allow）—— 下一格。
- 复合命令 `if …; then …; fi` / `while …; do …; done` 不读（K1 / K2 真机打印 `##` 而 allow）。
- 花括号组里 `;` 分隔的**多条**命令只判第一条：`cat <<'EOF' | { tee f; python3; }` 仍 allow（真机打印的是正文，
  python3 拿到空标准输入，没执行）；`cat <<'EOF' | ( tee f | python3 )` 已 deny。
- 反斜杠续行在**单引号**里不当续行（shell 也不当）⇒ `cat <<'EOF' | 'x\` + 换行 不做特例。
- 上一轮具名残留不变：赋值两次 / 右侧表达式 / 元组 `args=(…)` / 名字绑名字 / 名字交给运算 / 列表拼接、非字面量
  shell 标志、`**kwargs`、f-string 插值、`python3 -m json.tool <<EOF`、`<<<` here-string、无终止符的 heredoc 体、
  heredoc 的 `-` 分支与无终止符分支无独立用例、`$VAR` 展开待拍板。
- 本分支仍推不出去（cron 下 `git push` 被拦）；本轮 commit 只在本地 `exec/1225-release-record`。

## 七 未办 / 下一轮第一步

- ① 本分支 68 笔仍未推（`exec/1225-release-record`，HEAD `570ea4c6d` 之后的 docs 笔）；`origin/main` 已到
  `de9db621d`（PB-2/PB-3/PB-4 那一串），merge-base 仍是 `1ebc864a2` ⇒ 用户 rebase 到 main 后按 40 位 SHA 复读 CI。
- ② 下一格候选：进程替换 `<(...)` / `>(...)`（本机已量：S2/S4/S5/S6 打印 `##`、守卫 allow），或复合命令
  （K1/K2）。先在真机把「`python3 <(echo '…')`、`cat <<'EOF' > >(python3)`、`python3 < <(…)`」这三类的读者
  判据定出来再改。
- ③ 待拍板四项不变：`exec/1223-a11y-chain` 33 笔是否并 main、M2、空闲 python 内核回收策略、`$VAR` 展开。
