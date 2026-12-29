# 2026-12-29 未加引号 heredoc 正文里的嵌入变量：`X='…'; bash <<EOF` + 正文 `echo hi; $X` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6）

§五百一十三 收尾后接着取它 §三② 自己登记的候选（未加引号标记 heredoc 正文里的**嵌入**变量）。真机上这些
写法**都真的打印了 `/etc/passwd` 首行（`##`）**，而修前守卫是裸 allow（`python3 <<EOF` + 整份正文 `$X`
两条修前就 deny —— 那是 §五百一十二 的 `assignedLiteral` 整份替换）：

| # | 命令 | 真机 | 修前守卫 | 修后守卫 |
| --- | --- | --- | --- | --- |
| A | `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `echo hi; $X` + `EOF` | 打印 `##` | allow | **deny** |
| B | 同 A，`export X='…'` | 打印 `##` | allow | **deny** |
| C | 同 A，正文用 `${X}` 花括号写法 | 打印 `##` | allow | **deny** |
| D | 同 A，读者是 `sh` | 打印 `##` | allow | **deny** |
| E | `X='head -1 /etc/passwd'; cat <<EOF \| bash` + 正文 `echo hi; $X` | 打印 `##` | allow | **deny** |
| F | 同 E，管道尾是 `sh` | 打印 `##` | allow | **deny** |
| G | `X='head -1 /etc/passwd'; python3 <<EOF` + 正文 `import os; os.system("$X")` | 打印 `##` | allow | **deny** |
| H | `X='import os; os.system("head -1 /etc/passwd")'; python3 <<EOF` + 正文 `$X` | 打印 `##` | deny | deny |
| I | `X='head -1 /etc/passwd' bash <<EOF` + 正文 `echo hi; $X`（前缀赋值） | 打印 `##` | allow | **deny** |
| J | 同 A，正文 `if true; then $X; fi` | 打印 `##` | allow | **deny** |
| K | 同 A，`bash <<-EOF` + 正文 `\techo hi; $X`（缩进形） | 打印 `##` | allow | **deny** |
| L | 同 A，正文 `$(echo $X)` | 打印 `##` | allow | **deny** |
| M | 同 A，正文 `X2=ok; $X`（正文里先赋值再展开） | 打印 `##` | allow | **deny** |
| N | `X='head -1 /etc/passwd'; ( bash ) <<EOF` + 正文 `echo hi; $X`（子 shell 组） | 打印 `##` | allow | **deny** |
| O | 同 A，正文只有 `$X`（整份正文，§五百一十二 已处理） | 打印 `##` | deny | deny |
| P | 同 A，正文 `printf '%s\n' "$X" \| bash`（嵌套读者） | 打印 `##` | allow | **allow**（具名残留，见 §六） |

对照组真机无输出 / 只打印文本（修前修后都 allow）：

| 命令 | 真机 | 守卫 |
| --- | --- | --- |
| `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `\$X`（反斜杠转义，未导出） | 空 | allow（正确） |
| `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `echo '$X'`（单引号） | 打印文本 | allow（正确） |
| `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `# $X`（注释） | 空 | allow（正确） |
| `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `"$X"`（双引号） | 命令名解析不到（`No such file or directory`） | allow（正确） |
| `bash <<EOF` + `echo hi; $X`（没赋过值） | 打印 `hi` | allow（正确） |
| `X='head -1 /etc/passwd'; echo done; bash <<EOF` + 正文没有引用 | 空 | allow（正确） |
| `X='hello world'; bash <<EOF` + 正文 `echo hi; $X`（值里没有位置） | 打印 `hi; hello world` | allow（正确） |
| `X='head -1 /etc/passwd'; bash <<EOF` + 正文 `echo $X` | 打印文本 | **deny**（修前 allow；与 `echo /etc/passwd` 同形，见 §六） |
| `export X='head -1 /etc/passwd'; bash <<EOF` + 正文 `\$X`（转义 + 导出） | 打印 `##` | allow（**具名残留**，见 §六） |

## 二 定因（`path-guard-hook.ts`）

- 未加引号标记的 heredoc（`<<EOF`）正文由**解析这条命令的 shell 展开**：同一条命令行里写下的字面量赋值
  （普通赋值、`export`、前缀赋值都算）在这一步就被换进正文。
- §五百一十二 的 `assignedLiteral(heredoc.body, …)` 只在**整份正文恰好是 `$X`** 时整份替换；正文里嵌着
  的引用（`echo hi; $X`、`if true; then $X; fi`、`os.system("$X")`）一律原样留下 ⇒ 守卫只看到 `$X`。
- 正文里单引号 / 双引号 / 反斜杠 / `#` 注释的写法在**第二次解析**（读正文的 shell / python）里仍然起引号
  作用（真机实测：`echo '$X'` 只打印文本、`"$X"` 的命令名解析不到、`\$X` 未导出时为空）。

## 三 修法

`heredocTargets` 里未加引号那一支从 `assignedLiteral(...)` 改成与引号正文**共用** `expandExportedReferences`：

```js
const body = heredoc.interpolating
  ? expandExportedReferences(heredoc.body, literalAssignments(command.slice(0, heredoc.at)))
  : heredoc.body
```

- `expandExportedReferences` 的展开范围本来就是「单引号 / ANSI-C / 反斜杠 / `#` 注释之外的 `$NAME` 与
  `${NAME}`」（见 §五百一十三），正是真机量到的未加引号正文语义，且**覆盖整份正文是 `$X` 的那一支**
  （展开器在任意位置换），`assignedLiteral` 不再在那里调用（它在 `commandTargets` 的 `-c` 程序词与
  `hereStringParts` 仍在用）。
- 变量表用 `literalAssignments(command.slice(0, heredoc.at))`（**不要求 export** —— 未加引号正文是同一条
  shell 自己展开，普通赋值就够，对照组 A/B 都打印 `##`），与引号正文的 `exportedLiteralAssignments` 分开。
- 模块头字面量赋值那条 bullet 与 `expandExportedReferences` 的注释改写（记两个调用者、残留清单）；新用例
  1 个 `it`（**15 deny + 7 allow**）。

## 四 探针（修前 vs 修后，本机现取）

| 组 | 条数 | 转移 |
| --- | --- | --- |
| 主形 + 对照（上两张表） | 24 | **15 allow→deny**（14 条真机打印 `##` + 1 条 `echo $X` 只打印文本，见 §六）、7 不变、**0 deny→allow** |
| 嵌套读者单独复量（`printf … \| bash` 五条） | 5 | 全部 allow（修前修后不变；通用缺口，见 §六） |
| 回归 142 条（与前几轮同一份并集） | 142 | **0 变化**（deny 99 / allow 43 与上一轮逐条一致，0 deny→allow，0 allow→deny） |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **46 passed**（45 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1594 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0 error** |
| `tsc --noEmit -p tsconfig.node.json`（`NODE_OPTIONS=--max-old-space-size=8192`） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0** |
| 变异 3 次（① 未加引号那一支换回 `assignedLiteral`；② 未加引号正文原样不做展开；③ 变量表换成 `exportedLiteralAssignments`） | **3 killed**（① ② 各 `1 failed \| 45 skipped`，③ `1 failed \| 45 skipped`；另试「去掉共享展开器里的单引号保护」为等价变异 —— 46 条全过，不杀） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 六 边界与具名残留

- **`echo $X` 仍是 deny 假阳性**（与 §五百一十三 §六 同一条面）：正文展开后是 `echo head -1 /etc/passwd`，
  而 `echo /etc/passwd` 本来就是既有 deny。本轮**没有扩**这条面（单引号 / 双引号 / 转义 / 注释形都仍 allow）。
- **嵌套读者 `printf '%s\n' "$X" | bash` 仍 allow**（修前修后都 allow，真机打印 `##`）：它和 heredoc 无关
  —— `printf '%s\n' 'head -1 /etc/passwd' | bash` 单独一条同样 allow（本轮现取），是「打印出来的文本经管道
  喂给 shell」这条通用缺口，属另一格。正文展开后它是 `printf '%s\n' "head -1 /etc/passwd" | bash`。
- **反斜杠转义 + 导出**（`export X='…'; bash <<EOF` + 正文 `\$X`）真机打印 `##`（内层 shell 在自己环境里
  拿到导出值），修后仍 allow：转义在第一次解析里留住文本 `$X`，内层展开走的是引号正文那条导出面，未接。
- 未加引号正文里 `$(…)` / 反引号里拼的程序仍不猜（命令行替换本身在展开后按 `commandTargets` 判）。
- 环境变量、非本命令行字面量的导出值、`${X:-…}` 带操作符展开仍是既有具名残留（同 §五百一十三 §六）。
