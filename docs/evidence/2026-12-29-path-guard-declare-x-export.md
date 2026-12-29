# 2026-12-29 declare -x / typeset -x 导出形：`declare -x X='head -1 /etc/passwd'; bash <<'EOF'` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6）

§五百一十六 收尾时自己登记了这一格（「`declare -x` / 别名导出形」）。真机 13 条探针**全部真的打印了
`/etc/passwd` 首行**（本机那份首行即 `##`），修前守卫只 deny 其中 3 条（`bash <<< "$X"`、`bash -c "$X"`、
未加引号正文 `$X`——它们走的是别的路径），修后 deny 13 条 —— 24 条探针（去重后）合计 **11 条 allow→deny、0 条
deny→allow、13 条不变**（13 条 deny 表里 11 条修前 allow、2 条修前已 deny；9 条对照 + 1 条 python 残留不变）：

| # | 命令 | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| D1 | `declare -x X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X` | 打印首行 | allow | **deny** |
| D2 | 同 D1，读者 `sh` | 打印首行 | allow | **deny** |
| D3 | 同 D1，`bash <<< "$X"` | 打印首行 | deny | deny |
| D4 | 同 D1，`bash -c "$X"` | 打印首行 | deny | deny |
| D5 | 同 D1，`( bash ) <<'EOF'`（子 shell 组） | 打印首行 | allow | **deny** |
| D6 | 同 D1，`cat <<'EOF' \| bash`（管道） | 打印首行 | allow | **deny** |
| D7 | `typeset -x X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X` | 打印首行 | allow | **deny** |
| D8 | `declare -rx X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X` | 打印首行 | allow | **deny** |
| D9 | `declare -x -r X='head -1 /etc/passwd'; bash <<'EOF'`（分开两个 flag 词） | 打印首行 | allow | **deny** |
| D10 | `declare -x X='head -1 /etc/passwd' Y='echo hi'; bash <<'EOF'`（一个 declare 里两个名字） | 打印首行 | allow | **deny** |
| D11 | `X='head -1 /etc/passwd'; declare -x X; bash <<'EOF'`（先赋值、再 declare 导出） | 打印首行 | allow | **deny** |
| D12 | `declare -x X; X='head -1 /etc/passwd'; bash <<'EOF'`（先 declare 导出、再赋值） | 打印首行 | allow | **deny** |
| D13 | 同 D1，未加引号正文 `\$X`（外层 shell 去掉反斜杠留下 `$X`） | 打印首行 | allow | **deny** |

对照组（9 条；真机**没有**打印首行，修后仍 allow；修前也全是 allow）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| C1 `X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X`（普通赋值，没导出） | 空 | allow（正确） |
| C2 `declare X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X`（没有 `-x`） | 空 | allow（正确） |
| C3 `declare +x X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `$X`（`+x` 撤掉导出属性） | 空 | allow（正确） |
| C4 `X='head -1 /etc/passwd'; declare +x X; bash <<'EOF'` 正文 `$X`（撤掉导出属性） | 空 | allow（正确） |
| C5 `declare -x X; bash <<'EOF'` 正文 `$X`（只声明、从没赋值） | 空 | allow（正确） |
| C6 `declare -x X='head -1 /etc/passwd'; bash <<'EOF'` 正文 `'$X'`（单引号） | `$X: command not found` | allow（正确） |
| C7 同 C6，正文 `print('$X')`（不是 shell 语法） | `syntax error near unexpected token` | allow（正确） |
| C8 `declare -x X='hello'; bash <<'EOF'` 正文 `$X`（值里没有位置） | `hello: command not found` | allow（正确） |
| C9 `declare -x X='head -1 /etc/passwd'; echo "$X"`（只打印文本） | 打印文本 | allow（正确） |

另两条核对：`readonly -x X=…` 在 bash 3.2.57 上是 `invalid option`（不导出，未做）；
函数体里的 `f(){ declare -x X='…'; }; f; bash <<'EOF' … $X … EOF` 真机不打印、守卫仍 allow（一并未做）。

## 二 定因（`path-guard-hook.ts` 的 `exportedLiteralAssignments`）

守卫「同一条命令行里写下的字面量赋值」只认三种导出写法：`export X='…'`、`X='…'; export X`、前缀赋值
`X='…' bash`。`declare -x X='…'` / `typeset -x X='…'` 是 bash 的另一种导出写法：真机上它们与 `export`
等价地把变量放进读正文那个 shell 的环境，`declare -x X` 之后再 `X='…'` 也会导出字面量右值。修前
`exportedLiteralAssignments` 的 `finish()` 只看 `words[index] === 'export'`，`declare` / `typeset` 连命令
词都不认 ⇒ 导出表是空的 ⇒ 引号 heredoc 正文里的 `$X` 不被展开 ⇒ 守卫裸 allow。

## 三 修法（`path-guard-hook.ts` / `.test.ts`）

1. `exportedLiteralAssignments` 增 `declaredExport = new Set()`：只给名字打导出属性、值在后面的赋值里出现
   （D12）时，先把名字记在这里，等 `assign()` 见到赋值再写进 `exported`；`assign()` 里
   `if (intoExported || declaredExport.has(match[1])) exported.set(...)`，字面量取不到时把名字从三个表里删掉。
2. `finish()` 增一支 `words[index] === 'declare' || words[index] === 'typeset'`：扫 flag 词，含 `x` 的
   `-…` 记 `marks`、`+…` 记 `clears`（`-rx` / `-xr` / 分开的 `-x -r` 都认）；带 `=` 的名字照旧走
   `assign(raw, marks && !clears)`；裸名字在 `marks` 时若已有字面量值就导出、否则记进 `declaredExport`，
   `clears` 时从两个表里删掉。
3. 字面量赋值那段注释补「declare -x / typeset -x / declare -rx / 后赋值 / 多名字」的读数行。
4. 新用例 1 个 `it`（**13 deny + 9 allow**）。

## 四 探针与回归（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 本轮 24 条（去重后：13 deny 表 + 9 对照 + 1 python 残留） | 24 | **11 allow→deny**、0 deny→allow、13 不变（修前 deny 3 / allow 21，修后 deny 14 / allow 10） |
| 回归 142 条（与前几轮同一份并集 `/tmp/ps-exec-1229-regress.json`） | 142 | **0 变化**（deny 99 / allow 43 逐条一致） |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **49 passed**（48 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1597 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| 变异 3 次（① declare/typeset 分支关掉；② `assign` 不看 `declaredExport`；③ flag 只认 `-x` 精确形） | **3 killed**（各 `1 failed \| 48 passed`；恢复后 `cmp` 一致，49 passed） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **python 正文仍 allow**：`declare -x X='head -1 /etc/passwd'; python3 <<'EOF'` 正文 `os.system('$X')` 真机打印
  首行（§五百一十六 已具名的同一面：脚本把导出值交给 shell），本轮只在 shell 读者上展开，未动。
- **函数体里的 `declare -x` 未做**：`f(){ declare -x X='…'; }; f; bash <<'EOF' … $X … EOF` 真机不打印（函数内
  declare 局部），守卫仍 allow，正确；反过来说守卫也没去判函数体。
- **`declare -x` 在真机上是全局属性**：顶层 `declare -x X` 之后任意后续命令都算导出，守卫只按同一命令行
  扫（与 `export` 同口径，跨命令行不追）；`declare -a` / `declare -A` 数组值、`local -x`、`readonly -x`
  （bash 3.2 不支持）、`${X:-…}` 带操作符展开、环境变量与非命令行字面量，都未做（具名）。
- 本分支 `87 + 2` 笔未推（`origin/main` 已走到 `c13e1e1f3`，merge-base `1ebc864a2`，非 fast-forward；
  `origin/main` 比本分支多 52 笔）。本分支 `exec/1225-release-record` 上无 CI 车道（该 SHA `runs=0`），
  用户 rebase / 开 PR 后按 40 位 SHA 读。
