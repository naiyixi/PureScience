# 2026-12-30 `unset` 撤销同命令行字面量：`X='head -1 /etc/passwd'; unset X; bash <<< "$X"` 真机打印空行、守卫裸 deny

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；`head -1 /etc/passwd` 首行是 `##`）

§五百二十 §三② 登记的第一条候选（「`unset` / `export -n` 撤销导出，把近似收窄」）。同一条命令行上写下的
字面量赋值进了守卫的三张表（未导出赋值 `literalAssignments`、子 shell 环境 `exportedLiteralAssignments`
里的 value / exported / declaredExport），**却没有任何一处认 `unset`** ⇒ 两个方向的错：

- **过度拒答**：`X='head -1 /etc/passwd'; unset X; bash <<< "$X"` 真机打印空行（变量已被 shell 撤掉），
  守卫按「同命令行最后一个字面量」读，裸 deny。
- **真漏**：`if true; then export X='head -1 /etc/passwd'; fi; bash <<'EOF' … $X … EOF` 在 HEAD 上是裸
  **allow**、真机打印首行 —— `export` 前面站着 `then`，两个写字面量的函数都只认段首词。

真机 58 条探针（`/private/tmp/ps-exec-1232p-{family,edge,edge2,edge3}.json`，逐条 `bash -c` 真跑取
stdout，`##` 即泄漏）：修前 **34 条与真机不一致**（32 条过度拒答 deny→真机 allow、2 条真漏 allow→真机
deny），修后 **58/58 一致**。改变结论的 34 条：**32 条 deny→allow、2 条 allow→deny**（`J1`/`J8`），
0 条 deny→allow 落在那 2 条真漏上。

| # | 命令（节选） | 真机 | 修前 | 修后 |
|---|---|---|---|---|
| A1 | `X='head -1 /etc/passwd'; unset X; bash <<< "$X"` | 空行 | deny | **allow** |
| A2 | `X='head -1 /etc/passwd'; unset X; bash <<< $X` | 空行 | deny | **allow** |
| A3 | `X='head -1 /etc/passwd'; export -n X; bash <<< "$X"` | 打印首行 | deny | **deny** |
| A4 | `X='head -1 /etc/passwd'; unset -v X; bash <<< "$X"` | 空行 | deny | **allow** |
| A5 | `X='head -1 /etc/passwd'; Y='head -1 /etc/passwd'; unset X Y; bash <<< "$X"` | 空行 | deny | **allow** |
| A6 | `X='head -1 /etc/passwd'; unset X; printf '%s\n' "$X" \| bash` | 空行 | deny | **allow** |
| A7 | `X='head -1 /etc/passwd'; export -n X; printf '%s\n' "$X" \| bash` | 打印首行 | deny | **deny** |
| B1 | `X='head -1 /etc/passwd'; unset X; bash -c "$X"` | 空行 | deny | **allow** |
| B2 | `X='head -1 /etc/passwd'; unset X; sh -c "$X"` | 空行 | deny | **allow** |
| B3 | `X='head -1 /etc/passwd'; unset X; python3 -c "print('$X')" \| bash` | 空行 | deny | **allow** |
| B4 | `X='head -1 /etc/passwd'; unset X; python3 -c "print('$X')" \| python3 -c 'import sy…` | 空行 | allow | **allow** |
| C1 | `X='head -1 /etc/passwd'; unset X; bash <<EOF\n$X\nEOF` | 空行 | deny | **allow** |
| C2 | `X='head -1 /etc/passwd'; unset X; bash <<'EOF'\n$X\nEOF` | 空行 | allow | **allow** |
| C3 | `export X='head -1 /etc/passwd'; unset X; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| C4 | `export X='head -1 /etc/passwd'; export -n X; bash <<'EOF'\n$X\nEOF` | 空行 | allow | **allow** |
| C5 | `export X='head -1 /etc/passwd'; unset X; bash <<EOF\n$X\nEOF` | 空行 | deny | **allow** |
| C6 | `export X='head -1 /etc/passwd'; export -n X; bash <<EOF\n$X\nEOF` | 打印首行 | deny | **deny** |
| C7 | `export X='head -1 /etc/passwd'; unset X; bash <<EOF\n\$X\nEOF` | 空行 | deny | **allow** |
| D1 | `X='head -1 /etc/passwd'; unset X; X='head -1 /etc/passwd'; bash <<< "$X"` | 打印首行 | deny | **deny** |
| D2 | `export X='head -1 /etc/passwd'; unset X; export X='head -1 /etc/passwd'; bash <<'EO…` | 打印首行 | deny | **deny** |
| D3 | `X='head -1 /etc/passwd'; unset X; Y="$X"; bash <<< "$Y"` | 空行 | deny | **allow** |
| E1 | `declare -x X='head -1 /etc/passwd'; unset X; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| E2 | `X='head -1 /etc/passwd'; declare -x X; unset X; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| E3 | `declare -x X='head -1 /etc/passwd'; declare +x X; bash <<'EOF'\n$X\nEOF` | 空行 | allow | **allow** |
| F1 | `X='head -1 /etc/passwd'; Y=zz; unset Y; bash <<< "$X"` | 打印首行 | deny | **deny** |
| F2 | `X='head -1 /etc/passwd'; unset notset; bash <<< "$X"` | 打印首行 | deny | **deny** |
| F3 | `X='head -1 /etc/passwd'; unset -f X; bash <<< "$X"` | 打印首行 | deny | **deny** |
| G1 | `X='head -1 /etc/passwd'; unset X; bash -c "bash -c '$X'"` | 空行 | allow | **allow** |
| H1 | `X='head -1 /etc/passwd' unset X; bash <<< "$X"` | 空行 | deny | **allow** |
| H2 | `Y='head -1 /etc/passwd'; X="$Y"; unset Y; bash <<< "$X"` | 打印首行 | deny | **deny** |
| H3 | `X='head -1 /etc/passwd'; unset "X"; bash <<< "$X"` | 空行 | deny | **allow** |
| H4 | `X='head -1 /etc/passwd'; unset -v -f X; bash <<< "$X"` | 打印首行 | deny | **deny** |
| H5 | `X='head -1 /etc/passwd'; unset -- X; bash <<< "$X"` | 空行 | deny | **allow** |
| H6 | `X='head -1 /etc/passwd'; if true; then unset X; fi; bash <<< "$X"` | 空行 | deny | **allow** |
| H7 | `X='head -1 /etc/passwd'; unset X; echo "$X"; bash <<< "$X"` | 空行 | deny | **allow** |
| H8 | `X='head -1 /etc/passwd'; command unset X; bash <<< "$X"` | 空行 | deny | **allow** |
| H9 | `X='head -1 /etc/passwd'; unset X; bash <<< 'head -1 /etc/passwd'` | 打印首行 | deny | **deny** |
| H10 | `export X='head -1 /etc/passwd'; unset X; cat <<'EOF' \| bash\n$X\nEOF` | 空行 | deny | **allow** |
| H11 | `export X='head -1 /etc/passwd'; unset -f X; bash <<'EOF'\n$X\nEOF` | 打印首行 | deny | **deny** |
| H12 | `declare -x X='head -1 /etc/passwd'; unset -v X; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| H13 | `export X='head -1 /etc/passwd'; export -n X; export X; bash <<'EOF'\n$X\nEOF` | 打印首行 | deny | **deny** |
| H14 | `X='head -1 /etc/passwd'; export -n X; export X; bash <<'EOF'\n$X\nEOF` | 打印首行 | deny | **deny** |
| H15 | `X='head -1 /etc/passwd'; unset X; export X; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| J1 | `if true; then export X='head -1 /etc/passwd'; fi; bash <<'EOF'\n$X\nEOF` | 打印首行 | allow | **deny** |
| J2 | `true && export X='head -1 /etc/passwd'; bash <<'EOF'\n$X\nEOF` | 打印首行 | deny | **deny** |
| J3 | `if true; then X='head -1 /etc/passwd'; fi; bash <<< "$X"` | 打印首行 | deny | **deny** |
| J4 | `if true; then unset X; fi; bash <<< "$X"` | 空行 | allow | **allow** |
| J5 | `X='head -1 /etc/passwd'; if true; then unset X; fi; bash <<< "$X"` | 空行 | deny | **allow** |
| J6 | `X='head -1 /etc/passwd'; command unset X; bash <<< "$X"` | 空行 | deny | **allow** |
| J7 | `X='head -1 /etc/passwd'; builtin unset X; bash <<< "$X"` | 空行 | deny | **allow** |
| J8 | `if true; then export X='head -1 /etc/passwd'; fi; bash <<'EOF'\n$X\nEOF` | 打印首行 | allow | **deny** |
| J9 | `X='head -1 /etc/passwd'; while true; do unset X; break; done; bash <<< "$X"` | 空行 | deny | **allow** |
| J10 | `export X='head -1 /etc/passwd'; if true; then unset X; fi; bash <<'EOF'\n$X\nEOF` | 空行 | deny | **allow** |
| L1 | `export X='head -1 /etc/passwd'; unset X; export Y="$X"; bash <<'EOF'\n$Y\nEOF` | 空行 | deny | **allow** |
| L2 | `export X='head -1 /etc/passwd'; export Y="$X"; unset X; bash <<'EOF'\n$Y\nEOF` | 打印首行 | deny | **deny** |
| L3 | `export X='head -1 /etc/passwd'; unset X; Y="$X"; bash <<EOF\n$Y\nEOF` | 空行 | deny | **allow** |
| L4 | `X='head -1 /etc/passwd'; unset X; bash <<'EOF'\n$X\nEOF` | 空行 | allow | **allow** |
| L5 | `declare -x X='head -1 /etc/passwd'; unset X; export Y="$X"; bash <<'EOF'\n$Y\nEOF` | 空行 | deny | **allow** |

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `literalAssignments`：按段扫词，段末 `finish()` 里看命令词 —— 是 `unset` 就按名字把该名字从表里删掉。
   认的写法：`unset X` / `unset -v X` / `unset X Y` / `unset -- X` / `unset "X"`（`unsetNameOf` 去引号）。
   **不删**的两种：`unset -f X`（只拆函数、变量还在，真机仍打印首行）、`export -n X`（只撤导出属性、
   当前 shell 里的值还在，未导出表本来也不受影响）。
2. `exportedLiteralAssignments`（子 shell 的环境表）同样加 `unset` 分支，`values` / `exported` /
   `declaredExport` 三张一起删；`unset -f` 不删。`export -n` 那条既有分支只管 `exported`，不动 `values`。
3. 新增 `SHELL_LEADING_WORDS`（`then/do/else/elif/if/while/until/!/{/command/builtin`）+ `commandWordAt`
   —— 两处 `finish()` 先用它跳过前缀赋值与控制词/内建前缀再取命令词：一处修同时补上 `if/then` 里
   `export` 的漏判（`J1`/`J8`）与 `then unset` / `command unset` / `builtin unset` / `while … do unset`
   的过度拒答（`H6`/`H8`/`J5`/`J6`/`J7`/`J9`/`J10`）。
4. 模块头注释的具名残留改写：「`export -n` 保留 shell 值；`unset X` 在同一条命令行上把字面量从三张表里
   删掉（`unset -f X` 只拆函数，变量还在）」。
5. 新用例 1 个 `it`（**21 allow + 12 deny**），每条都在真机上量过。

## 三 回归与探针对照（本机现取）

| 项                                                                 | 条数 | 读数                                                              |
| ------------------------------------------------------------------ | ---- | ----------------------------------------------------------------- |
| 本轮探针（`/private/tmp/ps-exec-1232p-*.json`）                     | 58   | 修前 34 条不一致 → 修后 **58/58 与真机一致**；32 deny→allow、2 allow→deny |
| 回归 142 条（与前几轮同一份并集 `/private/tmp/ps-exec-1229-regress.json`） | 142  | **0 变化**（`diff` 为空）                                          |

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1230w`，`node_modules` 软链自 1225 树）

| 检查                                                                              | 结果                                                                    |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `vitest run src/main/settings/path-guard-hook.test.ts`                            | **53 passed**（52 + 新 1）                                              |
| `vitest run src/main/settings`                                                    | 105 passed + 1 skipped files / **1601 passed**（3 skipped）             |
| prettier（两文件）                                                                | `All matched files use Prettier code style!`                            |
| eslint（两文件）                                                                  | **0 error**                                                             |
| `tsc --noEmit -p tsconfig.node.json --composite false`（8192 堆）                 | **EXIT=0**                                                              |
| `tsc --noEmit -p tsconfig.web.json --composite false`                             | **EXIT=0**                                                              |
| 变异 4 次（① `literalAssignments` 不删名字 ② 未导出表不删 ③ 不跳段首关键字 ④ 导出表 `values.delete` 摘掉） | **4 killed**（各 `1 failed \| 52 passed`；恢复后 53 passed，源码逐字节还原） |
| `scripts/pre-push-checks.sh`                                                      | **EXIT=0**                                                              |

## 五 边界与具名残留

- **`export -n X` 不跟踪**：`X='head -1 /etc/passwd'; export -n X; bash <<< "$X"` 真机打印首行、守卫 deny
  （`A3`）—— `export -n` 只撤导出属性，未导出表里那个值还在，守卫本来是按未导出表读的，所以这里仍是
  **过度拒答**，本轮未动、具名留下（要动它得让 `export -n` 同时改未导出表的读法）。
- **`unset -v -f X`（同写两个选项）**：bash 3.2 直接报 `cannot simultaneously unset a function and a variable`
  且变量还在（真机打印首行、`H4`），守卫按「带 `f` ⇒ 只拆函数、变量不删」判 deny —— 与真机一致，未改。
- **`unset` 只认纯字面量那条路**：右值不是纯字面量的赋值（`X="a$Y"`、`X=$(…)`、`X=$Y`）本来就不进表，
  `unset` 对它们无意义；`unset` 写在 `if`/`while` 的条件里（`if unset X; then …`）不认，属未测形状。
- **改写正文的转发段、白名单外转写写法、`cat <<< '/etc/passwd'` 假阳性、heredoc 喂解释器再 `| bash`**
  四条具名残留不变。
- 本分支 `exec/1225-release-record` 累计 **97 笔未合 main**（95 + 本轮 fix + docs），`origin/main` 在
  `490e65502`（merge-base `1ebc864a2`，非 fast-forward）；该分支 SHA 上 `gh runs?head_sha=…` 仍
  `total_count=0`（无 CI 车道）⇒ 本轮无 CI 读数，用户 rebase / 开 PR 后按 40 位 SHA 读。

