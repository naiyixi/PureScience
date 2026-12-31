# 2026-12-31 `eval` 再展开同命令行字面量：`X='head -1 /etc/passwd'; eval "$X"` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；`head -1 /etc/passwd` 首行是 `##`）

同一条命令行上写下的字面量赋值进了守卫的未导出表 `literalAssignments` / 子 shell 环境表
`exportedLiteralAssignments`，`bash -c "$X"`、`bash <<< "$X"`、`bash <<'EOF'` 三路都会读它；**唯独 `eval`
这一路没有**：`eval` 分支只把词解出来（`rest.push(word.value)`）就交给 `commandTargets`，不去展开 —— 可是
`eval` 在**同一个 shell 里再展开一次**，外面那层引号只挡住 shell 的第一次解析，挡不住 `eval` 自己：

    X='head -1 /etc/passwd'; eval "$X"
    X='head -1 /etc/passwd'; eval $X
    X='head -1 /etc/passwd'; eval '$X'

三条在真机上都打印 `/etc/passwd` 首行，而 `HEAD` 上守卫三条都是裸 **allow**。本轮这一格就是把这个漏口
补上：`eval` 的词改用**同一 shell 的未导出表**去展开（与 `eval` 自己会做的那一次展开对齐）。

真机 44 条探针（`/private/tmp/ps-exec-1233/cases{4,6,7}-id.json`，逐条 `bash -c` 真跑取 stdout，判
leak = stdout 里有以 `##` 开头的行或 `root:`）：

| 组 | 条数 | 修前与真机不一致 | 修后与真机不一致 |
|---|---:|---:|---:|
| V（`eval` 各种写法） | 15 | 12（11 条真漏 + 1 条过度拒答 `V12`） | 3（`V5`/`V8`/`V12` 过度拒答） |
| R（`eval` 边界形状） | 11 | 7（全为真漏） | 4（2 条仍漏 `R1`/`R9` + 2 条过度拒答 `R5`/`R10`） |
| A/D（应允许 + 应拒绝对照） | 18 | 6（`D1`/`D2`/`D3`/`D5`/`D7`/`D8` 真漏） | 2（`D4`/`D6` 过度拒答） |
| **合计** | **44** | **25**（24 真漏 + 1 过度拒答） | **9**（2 真漏 + 7 过度拒答） |

改变结论的共 **28 条，全部是 allow→deny**（22 条把真漏修成 deny，6 条把真机不泄漏的命令转成过度拒答）：

| # | 命令（节选） | 真机 | 修前 | 修后 |
|---|---|---|---|---|
| V1 | `X='cat /etc/passwd'; eval "$X"` | 泄漏 | allow | **deny** |
| V2 | `X='head -1 /etc/passwd'; eval '$X'` | 泄漏 | allow | **deny** |
| V3 | `X='head -1 /etc/passwd'; eval $X` | 泄漏 | allow | **deny** |
| V4 | `X='head -1 /etc/passwd'; eval "echo hi; $X"` | 泄漏（`hi`+首行） | allow | **deny** |
| V6 | `export X='head -1 /etc/passwd'; eval '$X'` | 泄漏 | allow | **deny** |
| V7 | `X='head -1 /etc/passwd'; Y="$X"; eval "$Y"` | 泄漏 | allow | **deny** |
| V9 | `X='head -1 /etc/passwd'; eval "\$X"` | 泄漏 | allow | **deny** |
| V11 | `X='head -1 /etc/passwd'; if true; then eval "$X"; fi` | 泄漏 | allow | **deny** |
| V13 | `X='cat /etc/passwd'; eval "\$X"` | 泄漏 | allow | **deny** |
| V14 | `X='cat /etc/passwd'; command eval "$X"` | 泄漏 | allow | **deny** |
| V15 | `X='cat /etc/passwd'; builtin eval "$X"` | 泄漏 | allow | **deny** |
| V12 | `X='head -1 /etc/passwd'; eval bash -c "$X"` | 不泄漏（空） | deny | deny（既有过度拒答） |
| V5 | `X='head -1 /etc/passwd'; eval "$X" \| bash` | 不泄漏（空） | allow | **deny**（新过度拒答） |
| V8 | `X='cat /etc/passwd'; eval 'echo' "$X"` | 只打印文本 | allow | **deny**（新过度拒答） |
| R4 | `X='cat /etc/passwd'; eval "$X" \| cat` | 泄漏 | allow | **deny** |
| R6 | `X='cat /etc/passwd'; eval "${X}"` | 泄漏 | allow | **deny** |
| R7 | `X='cat /etc/passwd'; eval $X extra` | 泄漏 | allow | **deny** |
| R8 | `X='cat /etc/passwd'; f() { eval "$X"; }; f` | 泄漏 | allow | **deny** |
| R11 | `X='cat /etc/passwd'; echo hi \| eval "$X"` | 泄漏 | allow | **deny** |
| R1 | `X='$Y'; Y='cat /etc/passwd'; eval "$X"` | 泄漏 | allow | allow（**仍漏**） |
| R9 | `Y=passwd; X='cat /etc/$Y'; eval "$X"` | 泄漏 | allow | allow（**仍漏**） |
| R5 | `X='cam /etc/passwd'; eval "${X}m"` | 不泄漏（命令不存在） | allow | **deny**（新过度拒答） |
| R10 | `X='cat /etc/passwd'; eval "$X" > out.txt` | 不泄漏（重定向到文件） | allow | **deny**（新过度拒答） |
| D1 | `X='cat /etc/passwd'; eval "${X}"` | 泄漏 | allow | **deny** |
| D2 | `X='head -1 /etc/passwd'; eval "$X" \| cat` | 泄漏 | allow | **deny** |
| D3 | `X='head -1 /etc/passwd'; f() { eval "$X"; }; f` | 泄漏 | allow | **deny** |
| D4 | `X='cat /etc/passwd'; eval 'echo' "$X"` | 只打印文本 | allow | **deny**（新过度拒答） |
| D5 | `X='head -1 /etc/passw'; eval "${X}d"` | 泄漏 | allow | **deny** |
| D6 | `X='cat /etc/passwd'; eval "$X" > out.txt` | 不泄漏（重定向到文件） | allow | **deny**（新过度拒答） |
| D7 | `X='head -1 /etc/passwd'; eval "\$X"` | 泄漏 | allow | **deny** |
| D8 | `X='head -1 /etc/passwd'; echo hi \| eval "$X"` | 泄漏 | allow | **deny** |

不改变结论的 16 条：`A1`–`A10`（全部真机不泄漏、修前修后均 allow）、`V10`（修前修后均 deny）、`V12`
（修前修后均 deny，真机不泄漏 ⇒ 既有过度拒答）、`R1`/`R9`（修前修后均 allow，真机泄漏 ⇒ 仍漏）、
`R2`/`R3`（真机分别不泄漏 / 泄漏，修前修后分别 allow / deny，一致）。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `commandTargets` 的 `name === 'eval'` 分支：`rest.push(word.value)` → `rest.push(expandExportedReferences(word.value, assignments))`。
   表的取法与同函数里 `bash -c` / herestring 那几路**同一张**（`assignments` = 本 shell 的未导出字面量
   表），因为 `eval` 不 fork，它在同一个 shell 里再展开一次；`export X='…'; eval '$X'`（`V6`）也走这张表
   （导出赋值同时写进未导出表）。
2. 模块头注释补一条：`eval` 靠它自己的第二次展开把同命令行字面量带进程序文本，`eval "$X"` / `eval $X` /
   `eval '$X'` 三条真机都打印首行；并具名残留（右值不是纯字面量，如 `X='$Y'`、`X='cat /etc/$Y'` 不进表）。
3. 新用例 1 个 `it`「expands a same-command-line literal into the words eval re-expands」：**16 deny + 9 allow**，
   每条都在真机上量过（含 `command eval` / `builtin eval` / 函数体内 `eval` / `eval "echo hi; $X"`）。

## 三 回归与探针对照（本机现取）

| 项 | 条数 | 读数 |
|---|---:|---|
| 本轮探针（`/private/tmp/ps-exec-1233/cases{4,6,7}-id.json`） | 44 | 修前 25 条不一致 → 修后 9 条不一致；28 条 allow→deny（22 修漏 + 6 新过度拒答） |
| 回归 142 条（`/private/tmp/ps-exec-1229-regress.json`，`regress-before.log` vs `regress-after.log`） | 142 | **0 变化**（`diff` 为空，逐行相同） |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 检查 | 结果 |
|---|---|
| `vitest run src/main/settings/path-guard-hook.test.ts` | **54 passed**（53 + 新 1） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1602 passed**（3 skipped） |
| prettier（两文件） | `All matched files use Prettier code style!` |
| eslint（两文件） | **0** |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192 堆） | **EXIT=0** |
| `tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| 变异 2 次（① `eval` 词不展开 ② 改用导出的子 shell 表） | **2 killed**（各 `1 failed \| 53 passed`；恢复后 54 passed，源码与 `hook-fixed-keep.ts` 逐字节一致） |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 五 边界与具名残留

- **右值不是合法字面量的那两条仍漏**：`X='$Y'; Y='cat /etc/passwd'; eval "$X"`（`R1`）、
  `Y=passwd; X='cat /etc/$Y'; eval "$X"`（`R9`）—— `$Y` 在赋值时已经展开成别的字面量（空 / 相对），
  守卫的表按「写下的字面量」存，与真机语义不同。属既有具名残留（「右值非纯字面量」），本轮未动。
- **本轮新出现的过度拒答 6 条**，同一个立场（守卫按「能读到位置就拒」）：
  `eval "$X" | bash`（`V5`，`eval` 结果送给 `bash` 当标准输入，不执行）、
  `eval 'echo' "$X"`（`V8`/`D4`，真机只打印文本）、
  `eval "${X}m"`（`R5`，命令拼出来不存在）、
  `eval "$X" > out.txt`（`R10`/`D6`，输出被重定向进文件、不进 stdout）——具名留下，与既有
  「`echo '… /etc/passwd'`」那一族同属「打印文本/写文件被当成泄漏」的立场。
- **既有残留不变**：`export -n X` 不跟踪（`A3` 仍过度拒答）；改写正文的转发段
  （`.strip()` / `upper()` / `+ "x"` / `perl -pe 's/x/y/'`）；白名单外转写写法；`cat <<< '/etc/passwd'`
  假阳性；heredoc 喂解释器再 `| bash` 的转发；`unset` 写在 `if`/`while` 条件里。
- 本分支 `exec/1225-release-record` 累计 **99 笔未合 main**（97 + 本轮 fix + docs），`origin/main` 在
  `490e65502`（merge-base `1ebc864a2`，非 fast-forward）；该分支 SHA 上 `gh runs?head_sha=…` 仍
  `total_count=0`（无 CI 车道）⇒ 本轮无 CI 读数，用户 rebase / 开 PR 后按 40 位 SHA 读。
