# 2026-12-29 `sh -c 'python3 -' <<'EOF'`：shell 包装带 -c 时 heredoc 正文被当数据，守卫裸 allow

## 一 读数（本机现取，macOS 27.0.0 arm64 / bash 3.2.57 / python 3.9.6 / node v22.22.3）

§五百零九 收尾后接着量「命令替换里的 heredoc 体／-c 文本里再套 heredoc／跨行进程替换」三组
（`/tmp/ps-exec-1240/cases.py` 17 条、`cases2.py` 14 条、`cases3.py` 7 条；哨兵 = `head -1 /etc/passwd`
打印 `##`）。真机上 **15/17** 与 **13/14** 打印 `##`，而守卫修前只拒了其中大部分，**一条形状整族裸 allow**：

| # | 命令 | 修前守卫 | 真机 |
| --- | --- | --- | --- |
| D1 | `sh -c 'python3 -' <<'EOF' … EOF` | **allow** | 打印 `##` |
| D2 | `bash -c 'python3' <<'EOF' … EOF` | **allow** | 打印 `##` |
| D3 | `sh -c 'node' <<'EOF' … EOF` | **allow** | 打印 `##` |
| D5 | `sh -c 'cat \| python3' <<'EOF' … EOF` | **allow** | 打印 `##` |
| D6 | `sh -lc 'python3 -' <<'EOF' … EOF` | **allow** | 打印 `##` |
| D13 | `sh -c 'python3 -' <<EOF … EOF`（不带引号） | **allow** | 打印 `##` |
| D7 | `sh -c 'python3 -' <<'EOF'\nprint(1)\nEOF` | allow | `1`（无害正文，应保持 allow） |
| D4 | `sh -c 'bash' <<'EOF'` | deny（修前已拒） | 打印 `##` |
| D9 | `sh -c 'sh -s' <<'EOF'` | deny（修前已拒） | 打印 `##` |
| D10 | `sh -c 'python3 -c "…"'`（无 heredoc） | deny | 打印 `##` |
| D11/D12 | `env/time python3 <<'EOF'` | deny（§四百× 已拒） | 打印 `##` |

另两组（17 + 7 条）里除 B5（同一形状 `sh -c 'python3 -' <<'EOF'`）外修前修后不变 —— 命令替换里的
heredoc 体（`python3 <<< "$(cat <<'EOF' … EOF\n)"`、`bash -c "$(cat <<'EOF' … EOF\n)"`、`eval "$(…)"`、
`python3 -c "$(…)"`）与 `-c` 文本里再套 heredoc（`bash -c 'python3 - <<EOF … EOF'`）修前**已经** deny。

## 二 定因（`path-guard-hook.ts` `stdinTargets`）

shell 包装（sh/bash/zsh…）那一支原来是：

```
if (operand || rest.some((value) => /^-[A-Za-z]+$/.test(value) && value.indexOf('c') > 0)) return out
```

两处都把正文判死：

1. `rest` 里有 `-c` ⇒ 直接返回空数组（「是读者但正文是数据」）。可 `-c` 的程序文本本身可以是
   一条从标准输入读程序的命令（`python3 -`、`python3`、`node`、`cat | python3`）—— 那份正文就是它的程序。
2. `operand` 只看「有没有非 `-` 开头的词」，`-c` 后面那个**程序文本**必然不是 `-` 开头 ⇒ 先被判成操作数，
   连 `-c` 分支都进不去。

## 三 修法

`stdinTargets` 的包装分支按 `commandTargets` 同一套扫描找 `-c` 簇里的 `c`（`-c` / `-lc`）：

- 程序词（紧跟 `-c` 的第一个词）从 `operand` 判据里摘出去：剩下的词里还有非 `-` 开头者才算操作数
  （`sh -c 'python3 -' script.sh` 仍按「正文是数据」）；
- `-c` 存在且程序词读得出 ⇒ `stageReaderTargets(programWord.value, body, level + 1)`：
  解释器（`python3` / `node`）按该语言的程序文本判，shell 包装再按命令判，管道（`cat | python3`）
  往下逐段看；返回值非 null 即接住正文；
- 没有 `-c` 时维持原路（`commandTargets(body, level + 1)`）。

新用例 **5 deny + 4 allow**（`sh -c 'python3 -'` / `bash -c 'python3'` / `sh -c 'node'` /
`sh -c 'cat | python3'` / `sh -lc 'python3 -'`；`sh -c 'python3 -'` 无害正文、`sh -c 'echo hi'`、
`sh -c 'python3 script.py'`、`sh -c 'python3 -c "print(1)"'` 仍 allow）。

## 四 探针（修前 vs 修后，`/tmp/ps-exec-1240/`）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| cases（命令替换 heredoc / -c 套 heredoc / 跨行进程替换） | 17 | **1 allow→deny**（B5）、16 deny→deny、0 deny→allow |
| cases2（-c 包装 + heredoc） | 14 | **8 allow→deny**（D1/D2/D3/D5/D6/D8/D13/D14）、5 deny→deny、1 allow→allow（D7 无害正文） |
| cases3（here-string 对照组） | 7 | 6 allow→allow、1 deny→deny（修前修后都不变） |

决策日志 `decisions-d.jsonl` 14 条，`"error"` **0** 条（deny 13 / allow 1）。

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **42 passed** |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1590 passed**（3 skipped） |
| prettier / eslint（两文件） | 0 / 0 |
| `tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json` | **EXIT=0 / EXIT=0** |
| 变异 2 次（去掉 `-c` 程序词的嵌套判读；把程序词放回 `operand`） | **2 killed**（各 `1 failed \| 41 passed`） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **here-string `<<<` 整族没判**（本轮 cases3 量到，尚未修）：`python3 <<< 'import os; os.system("head -1 /etc/passwd")'`
  与 `bash <<< 'head -1 /etc/passwd'` 真机打印 `##` 而守卫 allow；`cat <<< '/etc/passwd'` 只是数据却被
  path 判据 deny（假阳性）。下一单元候选。
- `sh -c 'python3 -' x <<'EOF'`（带位置参数）仍按「有操作数」返回 allow（未量真机）；
  `sh -c 'python3' -` 这类 `-c` 后跟别的旗标形未单独量。
- 命令替换里的 heredoc 体、`-c` 文本里套 heredoc 两组 17+7 条本机真机与守卫读数均一致（修前已拒）。
