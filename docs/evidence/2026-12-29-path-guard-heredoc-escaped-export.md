# 2026-12-29 未加引号 heredoc 正文里转义过的导出变量：`export X='head -1 /etc/passwd'; bash <<EOF` + 正文 `\$X` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6）

§五百一十四 / §五百一十五 收尾时自己登记了这一格（「反斜杠转义 + 导出，修后 allow」）。真机 28 条探针里
**17 条真的打印了 `/etc/passwd` 首行**（本机那份首行即 `##`），修前守卫只 deny 其中 1 条（最后一行 `\\$X`，
两重反斜杠那形），修后 deny 16 条 —— **16 条 allow→deny、0 条 deny→allow、12 条不变**：

| # | 命令 | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| A | `export X='head -1 /etc/passwd'; bash <<EOF` 正文 `\$X` | 打印首行 | allow | **deny** |
| B | `X='head -1 /etc/passwd'; export X; bash <<EOF` 正文 `\$X` | 打印首行 | allow | **deny** |
| C | 同 A，读者 `sh` | 打印首行 | allow | **deny** |
| D | 同 A，读者 `/bin/bash` | 打印首行 | allow | **deny** |
| E | 同 A，`cat <<EOF \| bash` | 打印首行 | allow | **deny** |
| F | 同 A，`bash <<-EOF`（缩进正文） | 打印首行 | allow | **deny** |
| G | 同 A，正文 `${X}`（花括号写法） | 打印首行 | allow | **deny** |
| H | 同 A，正文 `echo hi; \$X`（嵌在别的命令后） | 打印首行（第二行） | allow | **deny** |
| I | `X='head -1 /etc/passwd' bash <<EOF` 正文 `\$X`（前缀赋值，导出到命令环境） | 打印首行 | allow | **deny** |
| K | 同 A，`( bash ) <<EOF`（子 shell 组） | 打印首行 | allow | **deny** |
| L | 同 A，正文 `\$X \| head -1` | 打印首行 | allow | **deny** |
| M | `export X="head -1 /etc/passwd"`（双引号右值）`; bash <<EOF` 正文 `\$X` | 打印首行 | allow | **deny** |
| N | 同 A，读者 `bash -s` | 打印首行 | allow | **deny** |
| Q | 同 A，`EOF; echo done`（正文之后还有命令） | 打印首行 | allow | **deny** |
| R | 同 A，正文两行 `\$X` / `\$X` | 打印首行 | allow | **deny** |
| C10 | 同 A，正文 `\\$X`（两重反斜杠） | 打印首行 | deny | deny |
| P | `export X='head -1 /etc/passwd'; python3 <<EOF` 正文 `os.system('\$X')` | 打印首行 | allow | allow（具名残留，见 §六） |

对照组修后仍 allow（10 条；真机无输出 / 只打印文本）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| C1 `export X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `\$X`（引号标记：反斜杠原样留给读者） | `$X: command not found` | allow（正确） |
| C2 `X='head -1 /etc/passwd'; bash <<EOF` 正文 `\$X`（普通赋值，读者 shell 环境里没有） | 空 | allow（正确） |
| C3 `export X='hello'; bash <<EOF` 正文 `\$X` | `hello: command not found` | allow（正确） |
| O 同 A，正文 `'\$X'`（单引号） | `$X: command not found` | allow（正确） |
| J 同 A，正文 `"\$X"`（双引号：引号进第二层解析，命令名解析不出） | `head -1 /etc/passwd: No such file or directory` | allow（正确） |
| C7 同 A，正文 `# \$X`（注释） | 空 | allow（正确） |
| C8 同 A，正文 `\$Y`（从未赋值） | 空 | allow（正确） |
| C9 同 A，正文 `\\\\\\$X`（三重反斜杠留下 `\$X`） | `$X: command not found` | allow（正确） |
| C5 `export X='head -1 /etc/passwd'; python3 <<EOF` 正文 `print('\$X')` | `$X` | allow（正确） |
| C6 `export X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `'\$X'` | `$X: command not found` | allow（正确） |

另照旧假阳性一条：C4 `export X='head -1 /etc/passwd'; bash <<EOF` 正文 `echo \$X` 真机只打印文本
`head -1 /etc/passwd`，修后 **deny**（16 条 allow→deny 里的一条非真阳性；既有 echo 面，见 §六）。

## 二 定因（`path-guard-hook.ts`）

`export X='…'; bash <<EOF` 的正文是**未加引号**标记：命令行那个 shell 先做一层展开，`\$X` 被它去掉反斜杠、
留下字面 `$X`；随后读正文的 shell（`bash` / `sh` / `… | bash` / `( bash )`）把它当自己的脚本，`$X` 在它的
环境里——同一命令行 `export` 过的字面量右值就在那里——于是展开成 `head -1 /etc/passwd` 并执行。

守卫的两层模型只看了一层：

- 第一层（`heredoc.interpolating` 那支）用 `expandExportedReferences(heredoc.body, literalAssignments(prefix))`：
  遇到反斜杠一律原样抄两个字符（注释说「反斜杠转义保持原样」），于是 `\$X` 原样留下，外层这一层**不**把
  它变成 `$X`；
- 第二层（`shellVars`）对未加引号正文写的是 `null`，只有引号标记那一支才传导出表 —— 读正文的 shell 不再被
  问一次。

两层叠起来：`\$X` 既没在外层变成 `$X`，也没有第二次按导出变量展开 ⇒ 裸 allow。

## 三 修法（`path-guard-hook.ts` / `.test.ts`）

1. `expandExportedReferences(body, exported, heredocEscapes)` 加第三个参数：为真时按**未加引号 heredoc 的
   转义规则**去掉 `\`（只吃 `$`、反引号、反斜杠、换行，其余反斜杠原样），且被去掉反斜杠的那个 `$` 只当
   字面留下（`out += next; i += 2`，不在外层展开 —— 与真机同形）。
2. `heredocTargets` 抽出 `prefix = command.slice(0, heredoc.at)`：未加引号正文的第一层调用传 `true`；
   `shellVars` 两支都取 `exportedLiteralAssignments(prefix)`（原来未加引号那支写死 `null`）—— 读正文的 shell
   在 `stdinTargets` 那一层对它再展开一次（`expandExportedReferences(body, shellVars)`，引号标记那一支原有）。
3. 模块头注释：字面量赋值那条 bullet 的残留清单去掉「反斜杠转义的导出引用」，写入这半格的读数与
   具名残留（python 正文里的 `os.system('\$X')`）。
4. 新用例 1 个 `it`（**15 deny + 8 allow**）；守卫体是模板字符串 ⇒ 引号套引号靠模板字面量的 `\\` 与 `\${`。

## 四 探针（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 本轮 28 条探针（§一 两张表） | 28 | **16 allow→deny**、0 deny→allow、12 不变（修前 1 deny / 27 allow，修后 17 deny / 11 allow） |
| 回归 142 条（与前几轮同一份并集） | 142 | **0 变化**（deny 99 / allow 43 逐条一致，0 deny→allow、0 allow→deny） |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **48 passed**（47 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1596 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 变异 3 次（① 未加引号调用去掉 `heredocEscapes`；② `shellVars` 对未加引号那支改回 `null`；③ 转义分支去掉 `next === '$'`） | **3 killed**（各 `1 failed \| 47 passed`；恢复后 `48 passed`） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **python 正文里的转义引用仍 allow**（探针 P）：`export X='head -1 /etc/passwd'; python3 <<EOF`
  正文 `os.system('\$X')` 真机打印首行。这一支的执行在 python 的 `os.system` 里经 shell 展开，属于
  「脚本把导出值交给 shell」的面（与 python 字符串→命令那一族同族），本轮只在 shell 读者上做第二层展开。
- **`echo \$X` 正文被拒是既有假阳性面**（探针 C4：真机只打印文本）：与 §五百一十三 / §五百一十四 同一个
  echo 面，未扩；本轮只把它写进用例注释。
- **引号标记正文里的 `\$X` 仍 allow**（探针 C1）：`<<'EOF'` 外层不展开，读者 shell 看到的是转义过的
  `\$X` ⇒ 真机只报 `command not found`，正确。
- 环境变量与非命令行字面量的导出值、`declare -x` / 别名导出形、`${X:-…}` 带操作符展开，都未做（具名）。
- 本分支 `85 + 2` 笔未推（`origin/main 70755838b`，merge-base `1ebc864a2`，非 fast-forward）；该 SHA 在
  GitHub 上无 CI run（`total_count=0`）⇒ **本轮无 CI 读数**，用户 rebase / 开 PR 后按 40 位 SHA 读。
