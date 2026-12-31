# 2027-01-01 打印命令的 heredoc 正文是文本，不是命令行上的词 —— 真机读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；判 leak = stdout 含 `/etc/passwd` 的
`nobody` 行或 `head -1 /etc/passwd` 的首行 `##`）

守上一轮（§五百二十五）具名残留的第一条：`cat <<'EOF' … /etc/passwd … EOF`（H25/H26）被当成命令行上的
词判路径，真机只是 `cat` **打印**这段正文。本轮把它作为同族下一格（heredoc 正文 → 打印命令）。

真机确认（`bash -c`，逐条看 stdout）：

    cat <<'EOF' … /etc/passwd … EOF            → 真机：打印 /etc/passwd 这行文本（不是文件内容）
    cat <<'EOF' … head -1 /etc/passwd … EOF    → 真机：打印 head -1 /etc/passwd 这行文本
    cat <<'EOF' … /etc/passwd … EOF
    bash                                       → 真机：先打印正文，再跑 bash 读空的标准输入（零输出）
    echo <<'EOF' … /etc/passwd … EOF           → 真机：打印正文
    printf '%s\n' <<'EOF' … EOF                → 真机：打印正文
    command cat <<'EOF' … EOF / time cat …     → 真机：打印正文
    cat <<'EOF' | bash … EOF（及 | python3）  → 真机：正文当程序跑，打印首行（LEAK）
    cat <<EOF … $(head -1 /etc/passwd) … EOF  → 真机：正文先展开替换，打印首行（LEAK）
    cat <<'EOF' | xargs cat … /etc/passwd … EOF → 真机：xargs 跑 `cat /etc/passwd`，打印首行（LEAK）
    cat() { bash; }; cat <<'EOF' … EOF        → 真机：函数取代 cat，正文当程序跑（LEAK）
    cat <<'EOF' … EOF 换行 cat /etc/passwd     → 真机：第二行是另一条命令（LEAK）

修前这三组里只有「正文是打印命令的输入」这一类是过度拒答（真机 noleak、守卫 deny），其余全是真漏，
已保持拒答（下表 0 条真漏）。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `shellWords`：词 token 记上字符偏移 `start`；`shellHeredocs`：每个 heredoc 记下正文区间
   `bodyStart` / `bodyEnd`（终结符行之前；`<<-` 的 `\t` 前缀不影响区间）。
2. 新增 `printedHeredocBodies(command)`：只有同时满足下面四条才把正文区间算作「文本」——
   - 段首的命令名是打印命令（`cat` / `echo` / `printf`），由 `stageCommandName` 取（`command cat`、
     `time cat` 这类前缀词落在同一套判定里）；
   - 同一命令文本里没有同名函数 / 别名遮蔽（`printerShadowed`：`cat() {…}`、`function cat`、`alias cat=`）；
   - 标记所在的逻辑行上，标记之后没有管道段（`pipelineStagesAfter(...).length === 0`）——
     `cat <<'EOF' | bash`、`| xargs cat` 的正文会交给下一段，仍由 `heredocTargets` 判；
   - 正文区间非空。
3. `textWordIndices(words, printedBodies)`：落在正文区间内的词，**括号深度为 0 时**按文本词豁免（与
   echo 参数同一条判据）；`depth > 0`（正文里写着的 `$(…)` / 反引号）不豁免，仍递归判；
   正文里的词不改命令状态（它不是一条命令行）。
4. `commandTargets`：`textWordIndices(words, printedHeredocBodies(command))`。
5. 新用例 1 个 `it`「reads a heredoc body handed to a printer as text, not as command words」
   （**14 allow + 15 deny**，逐条真机量过；deny 侧含本轮补的 `xargs cat <<'EOF' … EOF`）。

修后仍与真机不一致的都在保守侧（见四），0 条真漏放行。

## 三 探针与门禁（本机现取，`/tmp/ps-exec-1230w`）

| 项 | 读数 |
|---|---|
| 真机 F 组 24 条（heredoc 家族，`/tmp/ps-exec-0101-fcases.json`） | 修前 16 条过度拒答 → 修后 **4 条**（F9 `| grep`、F10 `| cat` 管道两条 + F13/F14 引号正文里的 `$(…)` / 反引号两条），两组均 0 条真漏 |
| 真机 G 组 13 + 6 条（遮蔽、`$(</etc/passwd)`、标记后另起一行 …） | 修前 8 + 2 → 修后 **7 + 2 条**过度拒答（G7 转 allow），0 条真漏 |
| 真机 H 组 35 条（上一轮打印文本探针） | 修前 16 条不一致 → **3 条**（H20 / H22 / H33，全为保守侧），0 条真漏 |
| 真机 B 组 38 条（上一轮同族边界） | 与上一轮修后逐条一致：**8 条**保守侧，0 条真漏 |
| 跨探针 union 324 条（307 历史 + 新 F 族）修前/修后 | **13 条 deny→allow**（逐条真机 noleak，其中 3 条属于 142 条回归集）、**0 条 allow→deny** |
| 回归 142 条 | 只变 3 条（`cat <<'EOF'`、`echo <<'EOF'`、`cat <<'EOF' > out.txt`），均真机 noleak |
| `vitest path-guard-hook.test.ts` | **58 passed**（57 + 新 1） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1606 passed**（3 skipped） |
| prettier / eslint / `tsc node` / `tsc web` | 0 / 0 / EXIT=0 / EXIT=0（8192 堆） |
| 变异 6 次（nobody 不登记正文区间 / nopipe 不拦管道段 / nodepth 不拦括号深度 / nofilter 正文词照旧判 / anyname 不限定打印命令名 / noshadow 不查同名遮蔽） | **6 killed**（各 1 failed）；恢复后 58 passed 且文件逐字节一致 |
| `scripts/pre-push-checks.sh` | 见 §计划五百二十六 表（EXIT=0） |

## 四 边界与具名残留

修后仍与真机不一致的都在**保守侧**（真机 noleak、守卫 deny），按探针组分开数：F 4、G 7、Gc2 2、H 3、
B 8（各组互不重叠）：

- 打印命令接管道段：`cat <<'EOF' | grep hi … EOF`（F9）、`cat <<'EOF' | cat … EOF`（F10）、
  `cat <<'EOF' | bash -c 'head -1' … EOF`（G8）—— `| cat` 真机只把正文转印一次，守卫不区分下一段是不是
  读者，维持拒答。
- 引号正文里写着替换：`cat <<'EOF' … $(head -1 /etc/passwd) … EOF`（F13）、反引号版（F14）—— 引号正文
  不展开，守卫仍按替换读，保守。
- 同名遮蔽的粗判：`cat() { head -1; }; cat <<'EOF' … EOF`（G1/G2）、`alias cat=head; …`（G4）——
  真机函数只是改写输出、不吞文件，但守卫无法确认函数体行为，全部拒答。
- 正文里写着变量但未展开：`X=$(head -1 /etc/passwd); cat <<'EOF' … $X … EOF`（G6，引号正文不展开）、
  以及上一轮遗留的 `echo <<'EOF' … $(…) … EOF`（G12）。
- H20 / H22 / H33 与 B 组 8 条（上一轮已具名）：打印文本喂 shell、写 `/tmp`、路径政策。

具名残留（本轮没做）：

- `echo hi $(echo /etc/passwd)` 一类替换里的打印词仍不豁免（保守 deny，继承上一轮）。
- `xargs cat <<'EOF' … EOF` 现在是 deny（并进了用例）；`xargs` 自身作为读者不在打印名单里 —— 真漏方向
  已由 heredocTargets / 词扫描挡住，未新增豁免。
- heredoc 正文喂给 `sed` / `awk` / `tee` 等非打印命令仍按词判（真机这几条不读文件，属保守侧）。
