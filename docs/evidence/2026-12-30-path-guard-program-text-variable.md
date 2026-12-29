# 2026-12-30 同命令行字面量赋值展开进解释器程序文本：`X='head -1 /etc/passwd'; python3 -c "print('$X')" | bash` 真机打印首行、守卫裸 allow

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57 / python 3.9.6 / node 22.22.3 / ruby / perl）

§五百一十九 §三② 登记的第二条候选（「程序文本里的同命令行字面量赋值」）。壳在启动解释器**之前**就把
`$X` 展开进了 `-c` / `-e` 的程序词；守卫把程序按写下的样子读成 `print('$X')`，于是打印段
（`interpreterPrintedText`）看不到值、转发段（`interpreterPassthroughStage`）也看不到值 ⇒ 裸 allow。
表里的变量值都是纯字面量（`literalAssignments` 只收右边不含 `$` / 反引号的赋值），代入不会凭空造出程序。

真机 39 条探针（`/tmp/ps-exec-1231x/cases.json`，逐条在真机 `bash -c` 上跑、取 stdout）：**修前 39 条全是
allow → 修后 26 deny / 13 allow**，即 **26 条 allow→deny、0 条 deny→allow**。其中 26 条预期 deny 落下 25 条
（`K10` 仍 allow，见 §五），13 条预期 allow 落下 12 条（`K12` 由 allow 变 deny，属既有近似，见 §五）。

| #   | 命令（节选）                                                                              | 真机     | 修前  | 修后                                    |
| --- | ----------------------------------------------------------------------------------------- | -------- | ----- | --------------------------------------- |
| G1  | `X='head -1 /etc/passwd'; python3 -c "print('$X')" \| bash`                               | 打印首行 | allow | **deny**                                |
| G2  | 同 G1，程序 `import sys; sys.stdout.write('$X\n')`                                        | 打印首行 | allow | **deny**                                |
| G3  | 同 G1，`node -e "console.log('$X')"`                                                      | 打印首行 | allow | **deny**                                |
| G4  | 同 G1，`ruby -e "puts '$X'"`                                                              | 打印首行 | allow | **deny**                                |
| G5  | 同 G1，`perl -le "print '$X'"`                                                            | 打印首行 | allow | **deny**                                |
| G6  | `export X='head -1 /etc/passwd'; python3 -c "print('$X')" \| bash`                        | 打印首行 | allow | **deny**                                |
| G8  | 同 G1，程序里写花括号 `${X}`                                                              | 打印首行 | allow | **deny**                                |
| G9  | `A='head -1 /etc/passwd'; X="$A"; python3 -c "print('$X')" \| bash`（链式赋值）           | 打印首行 | allow | **deny**                                |
| G10 | 同 G1，`python3 -u -c …`                                                                  | 打印首行 | allow | **deny**                                |
| G11 | 同 G1，读者 `sh`                                                                          | 打印首行 | allow | **deny**                                |
| G12 | 同 G1，读者 `bash -s`                                                                     | 打印首行 | allow | **deny**                                |
| G13 | 同 G1，读者 `( bash )`                                                                    | 打印首行 | allow | **deny**                                |
| G14 | 同 G1，转发段后还有 `\| tee /dev/null \|` 再到 `bash`                                     | 打印首行 | allow | **deny**                                |
| G15 | 同 G1，转发段后还有 `\| cat \|`                                                           | 打印首行 | allow | **deny**                                |
| G16 | 同 G1，程序 `import sys; sys.stdout.write('$X')`                                          | 打印首行 | allow | **deny**                                |
| G17 | 同 G1，`node -e "process.stdout.write('$X\n')"`                                           | 打印首行 | allow | **deny**                                |
| G18 | 同 G1，中间还有一段 `python3 -c 'import sys; sys.stdout.write(sys.stdin.read())'`         | 打印首行 | allow | **deny**                                |
| G19 | 同 G1，`node --eval "console.log('$X')"`                                                  | 打印首行 | allow | **deny**                                |
| G21 | 同 G1，程序 `print('$X', '$X')`                                                           | 打印首行 | allow | **deny**                                |
| K1  | 同 G1，`ruby -e "puts 'x'; puts '$X'"`                                                    | 打印首行 | allow | **deny**                                |
| K2  | 同 G1，程序 `print('x'); print('$X')`                                                     | 打印首行 | allow | **deny**                                |
| K4  | 同 G1，程序里双引号包着 `$X`（`print(\"$X\")`）                                           | 打印首行 | allow | **deny**                                |
| K6  | 同 G1，赋值用双引号（`X="head -1 /etc/passwd"`）                                          | 打印首行 | allow | **deny**                                |
| L1  | `P='import sys; sys.stdout.write(sys.stdin.read())'; printf … \| python3 -c "$P" \| bash` | 打印首行 | allow | **deny**                                |
| L2  | `P='process.stdin.pipe(process.stdout)'; printf … \| node -e "$P" \| bash`                | 打印首行 | allow | **deny**                                |
| K10 | 同 G1，中间段换成 `print(sys.stdin.read().strip())`                                       | 打印首行 | allow | allow（**具名残留**：改写的转发段不认） |

对照组（真机没有把赋值展开进程序词 / 没读到值 / 没有读者）：

| #   | 命令                                                                        | 真机                          | 守卫                         |
| --- | --------------------------------------------------------------------------- | ----------------------------- | ---------------------------- |
| H1  | `X='head -1 /etc/passwd'; python3 -c "print('hi')" \| bash`                 | `hi: command not found`       | allow（正确）                |
| H2  | `X='hello'; python3 -c "print('$X')" \| bash`                               | `hello: command not found`    | allow（正确）                |
| H3  | `X='head -1 /etc/passwd'; python3 -c 'print("$X")' \| bash`（程序词单引号） | 打印字面 `$X`                 | allow（正确）                |
| H4  | 同 G1，没有读者                                                             | 打印文本                      | allow（正确）                |
| H5  | 同 G1，读者 `grep x`                                                        | 无输出                        | allow（正确）                |
| H6  | `X='head -1 /etc/passwd'; python3 -c 'print("ok")' \| bash`                 | `ok: command not found`       | allow（正确）                |
| H7  | `Y='…'` 赋值、程序读 `$X`（名字没赋过）                                     | 打印字面 `$X`                 | allow（正确）                |
| H8  | 同 G1，读者 `wc -l`                                                         | 不执行                        | allow（正确）                |
| H10 | `ruby -e 'puts "x"; puts "$X"'`（程序词单引号）                             | 打印字面 `$X`                 | allow（正确）                |
| H11 | 程序读 `$Y`（没赋过）                                                       | 打印字面 `$Y`                 | allow（正确）                |
| K8  | 程序读 `$XY`（`X` 后接名字字符，不是一个名字）                              | 打印字面 `$XY`                | allow（正确）                |
| K9  | 程序里 `\$X`（反斜杠转义，不展开）                                          | 打印字面 `$X`                 | allow（正确）                |
| K12 | `X='head -1 /etc/passwd'; unset X; python3 -c "print('$X')" \| bash`        | 打印字面 `$X`（变量已被清掉） | **deny**（既有近似，见 §五） |

另测 `unset` / `export -n` 家族 5 条（`/tmp/ps-exec-1231x/unset.json`）：`U1`（`unset X` + `printf` 形）、
`U3`（`unset X` + heredoc）在 HEAD 上**已是 deny**（既有近似：撤销不跟踪），`U4`（`export -n X` + heredoc）正确
allow，`U5`（`unset X` + python 程序）本轮由 allow 变 deny —— 与 `U1` 同一形状同一近似，不声称修了什么。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `literalReferenceAt(text, from, variables)`：`$X` / `${X}` 的引用读法 —— 名字首个字符须是字母或 `_`
   （`$XY` 不是 `X`、`$1` 不是名字），花括号写法要有闭合的 `}`；表里没有的名字返回 `null`（原样留着）。
2. `decodeShellWord(raw, variables)` 加可选第二参：**未加引号与双引号里**按值代入，单引号里原样，
   `\$` 不展开（`c === 92` 那条既有的转义分支在它前面）。
3. `decodedWord(item, variables)`、`interpreterPrograms(name, words, from, variables)`、
   `interpreterPrintedText(text, variables)`、`interpreterPassthroughStage(text, variables)`、
   `stageForwardsText(text, variables)` 全部把变量表传下去；两处调用点（`processSubstitutionLiteral` 里那次
   `interpreterPrintedText(source, variables)`、`pipelinePrintTargets` 里那次 `stageForwardsText(stages[back], variables)`）
   接上。
4. 新用例 1 个 `it`（**25 deny + 12 allow**），注释写明每条在真机上量到什么。
5. 模块头注释的具名残留补两条：「右值不是纯字面量（`X="a$Y"`、`X=$(…)`）」「`unset` / `export -n` 不跟踪」。

## 三 回归与探针对照（本机现取）

| 项                                                                 | 条数 | 读数                                                                          |
| ------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------- |
| 本轮探针（修前 / 修后）                                            | 39   | 26 allow→deny、0 deny→allow；修前 deny 0 / allow 39 → 修后 deny 26 / allow 13 |
| 回归 142 条（与前几轮同一份并集 `/tmp/ps-exec-1229-regress.json`） | 142  | **0 变化**（逐条 `diff` 为空）                                                |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 检查                                                                                      | 结果                                                                         |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `vitest run src/main/settings/path-guard-hook.test.ts`                                    | **52 passed**（51 + 新 1）                                                   |
| `vitest run src/main/settings`                                                            | 105 passed + 1 skipped files / **1600 passed**（3 skipped）                  |
| prettier（两文件）                                                                        | `All matched files use Prettier code style!`                                 |
| eslint（两文件）                                                                          | **0 error**                                                                  |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192）                            | **EXIT=0**                                                                   |
| `tsc --noEmit -p tsconfig.web.json --composite false`                                     | **EXIT=0**                                                                   |
| 变异 3 次（① `literalReferenceAt` 恒 `null` ② 删掉双引号里的展开分支 ③ 转发段不传变量表） | **3 killed**（各 `1 failed \| 51 passed`；恢复后 52 passed，源码逐字节还原） |
| `scripts/pre-push-checks.sh`                                                              | **EXIT=0**                                                                   |

## 五 边界与具名残留

- **改写正文的转发段不认**（同上一轮）：`K10` 那种中间段 `.strip()` / `upper()` / `+ "x"` / `perl -pe 's/x/y/'`
  真机打印首行而守卫仍 allow；白名单以外的转写写法（`readline` 循环、`process.stdin.on('data', …)`、
  `STDIN.each_line`、`-i` / `-0` 组合）也不认。
- **右值不是纯字面量**：`X="a$Y"`、`X=$(…)`、`X=$Y` 不进变量表（`literalAssignments` 只收纯字面量）。
- **`unset` / `export -n` 不跟踪**：`unset X` 之后同一条命令行上的 `$X` 仍读成上一个字面量 —— 本轮这条
  近似第一次落到解释器程序那条路上（`K12` / `U5` allow→deny），与 HEAD 上 `Unset` 的 printf 形（`U1`/`U3`
  已 deny）同一形状，未修、具名留下。
- `cat <<< '/etc/passwd'` 既有假阳性，仍未做；heredoc 喂解释器再 `| bash` 的转发放那条路上，本轮未动。
- 本分支 `exec/1225-release-record` 累计 **95 笔未合 main**（93 + 本轮 fix + docs），`origin/main` 在
  `490e65502`（merge-base `1ebc864a2`，非 fast-forward）；该分支 SHA 上 `gh runs?head_sha=…` 仍
  `total_count=0`（无 CI 车道）⇒ 本轮无 CI 读数，用户 rebase / 开 PR 后按 40 位 SHA 读。
