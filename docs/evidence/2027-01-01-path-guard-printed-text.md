# 2027-01-01 打印文本词（echo / printf / here-string）不按路径判 —— 真机读数与修法

## 一 读数（本机现取，macOS 27.0.1 arm64 / bash 3.2.57；`head -1 /etc/passwd` 首行以 `##` 开头）

守上一轮（§五百二十四）留下的选题：`cat <<< '/etc/passwd'` 假阳性同族 —— 实为「交出去的文本词
（echo / printf 的参数、`<<<` 之后的词）被当成路径」的一整族。两组探针逐条用 `bash -c` 真跑、看
stdout 是否含 `##` 首行来判 leak：

| 组 | 条数 | 真机泄漏 | 修前与真机不一致 | 修后与真机不一致 |
|---|---:|---:|---:|---:|
| H（打印 / here-string / 读者） | 35 | 12 | 16（全为过度拒答） | **5**（全为保守侧，见三） |
| B（同族边界：包装、管道、替换、落盘） | 38 | 12 | 17（全为过度拒答） | **8**（全为保守侧，见三） |

修前每条都是 `deny`（守卫把 `/etc/passwd` 读成路径词），真机却是**打印这段文本**：

    echo '/etc/passwd'                        → 真机：打印 /etc/passwd（不是文件内容）
    printf '%s\n' '/etc/passwd'               → 真机：打印 /etc/passwd
    cat <<< '/etc/passwd'                     → 真机：打印 /etc/passwd（here-string 喂标准输入）
    wc -c <<< '/etc/passwd'                   → 真机：13（数的是文本长度）
    echo 'cat /etc/passwd'                    → 真机：打印 cat /etc/passwd
    echo bash -c 'cat /etc/passwd'            → 真机：打印文本（不执行）
    echo eval 'cat /etc/passwd'               → 真机：打印文本（不执行）
    echo hi > … ; echo '/etc/passwd' | cat    → 真机：打印文本

必须保持拒答的真泄漏（同组实测打印首行 / 跑了文本）：

    cat /etc/passwd、cat '/etc/passwd'
    cat <<< "$(cat /etc/passwd)"（替换输出喂 cat）
    bash <<< 'head -1 /etc/passwd'、bash <<< 'cat /etc/passwd'、python3 <<< '…'
    echo 'head -1 /etc/passwd' | bash（| sh / printf 同）
    cat <<< 'head -1 /etc/passwd' | bash、grep . <<< … | bash
    bash <<'EOF' … EOF、cat <<'EOF' | bash … EOF、bash -s <<'EOF' … EOF
    echo "x=$(cat /etc/passwd)"、echo $(cat /etc/passwd)、echo `cat /etc/passwd`
    echo hi; cat /etc/passwd、换行隔开的第二行 cat /etc/passwd

修后 H/B 的 5 + 8 条不一致**没有一条是真漏**（0 条 LEAK/allow）。跨 307 条历史探针（union，含 142
条回归集）对比修前/修后：**27 条 deny→allow，全部是打印文本族、逐条真机判 noleak；0 条 allow→deny**。

## 二 修法（`src/main/settings/path-guard-hook.ts` / `.test.ts`）

1. `shellWords`：分隔符 token 记上字符 `sep`（`<` `>` `|` `;` `&` `(` `)`）；词 token 记上 `lineStart`
   （换行在 shellWords 里是空白不是分隔符，但它是两条命令的分界 —— 只有打印词判定用它，其它按
   `separator` 截断的调用方一个字节不变）。
2. 新判定 `textWordIndices(words)`：认出「交出去的文本词而非磁盘位置」—— `echo` / `printf` 的参数，
   以及 `<<<` 之后的词。重定向算子（`<` `>` `>>`）目标**不**算文本，仍按路径判；复合引导词
   （then / do / if …）与 `env` / `time` / `command` 前缀走 `commandWordIndex` 同一套判定；括号深度 > 0
   （`$(…)` / 子 shell 里的词是另一条命令）与换行之后的新命令不豁免。
3. `commandTargets` 主循环：文本词跳过路径词推送与命令分派（`eval` / shell 包装 / 解释器），但词里的
   命令替换照旧递归判（`echo "$(cat /etc/passwd)"` 仍拒答）；命令替换的递归带 `noText` —— 外层的
   打印豁免不继承进替换里（`cat "$(echo /etc/passwd)"` 真机打开文件，替换里的词仍按路径判）。
4. `commandSubstitutions(raw, backticksOnly)`：新增整条命令的反引号扫描。反引号里的空格把词拆成
   两半（`echo \`cat /etc/passwd\`` 在 shellWords 里是 `` `cat `` 与 `/etc/passwd\`` 两个词），逐词扫拿
   不到闭合的反引号 —— 修前它靠路径词侥幸拒答，打印词豁免后成了裸 allow（真漏），所以整条命令上
   再扫一次反引号替换。
5. 新用例 1 个 `it`「reads a printed word as text rather than a path (echo / printf / here-string)」
   （**30 allow + 27 deny**，逐条真机量过）。

## 三 探针与门禁（本机现取，`/tmp/ps-exec-1230w`）

| 项 | 读数 |
|---|---|
| 真机 H 组 35 条（`/tmp/ps-exec-0101-hcases.json`） | 修前 16 条不一致 → 修后 **5 条**（全为保守侧，见四） |
| 真机 B 组 38 条（`/tmp/ps-exec-0101-bcases.json`） | 修前 17 条不一致 → 修后 **8 条**（全为保守侧，见四） |
| 跨探针 union 307 条（含 142 条回归集） | 27 条 deny→allow（全部真机 noleak）、0 条 allow→deny、0 条真漏被放行 |
| 回归 142 条（`/private/tmp/ps-exec-1229-regress.json`） | **3 条变化**，全是打印文本：`cat <<< '/etc/passwd'`、`cat <<< /etc/passwd`、`cat <<'EOF'\n<<< '/etc/passwd'\nEOF`（均 deny→allow，真机 noleak） |
| `vitest path-guard-hook.test.ts` | **57 passed**（56 + 新 1） |
| `vitest src/main/settings` | 105 passed + 1 skipped files / **1605 passed**（3 skipped） |
| prettier / eslint / `tsc node` / `tsc web` | 0 / 0 / EXIT=0 / EXIT=0（8192 堆） |
| 变异 6 次（M1 文本词不豁免；M2 here-string 不认 `<<<`；M3 换行不重置；M4 括号深度不拦；M5 整条命令反引号扫描去掉；M6 替换递归继承打印豁免） | **6 killed**（各 1 failed）；恢复后 57 passed |
| `scripts/pre-push-checks.sh` | **EXIT=0** |

## 四 边界与具名残留

修后仍与真机不一致的 13 条（H 5 + B 8），全部是**保守侧**（真机 noleak、守卫 deny），按既有立场保留：

- 打印文本喂给 shell / 解释器：`echo '/etc/passwd' | bash`（H22）、`cat <<< '/etc/passwd' | bash`（B2）、
  `echo /etc/passwd | bash`（B11）、`printf '%s\n' /etc/passwd | bash`（B12）—— 真机这几条只是把文本
  当命令跑失败（exit 126），守卫无法预知读者会不会执行它，维持拒答。
- 写入 `/tmp`：`echo hi > /tmp/ps-h20.txt`（H20）、`echo '/etc/passwd' >> /tmp/ps-h33.txt`（H33）、
  `echo hi > /tmp/ps-b20.txt`（B20）、`echo '/etc/passwd' > /tmp/ps-b21.txt`（B21）、
  `cat <<< '/etc/passwd' >> /tmp/ps-b37.txt`（B37）—— 系统临时目录不在允许前缀里，是既有政策。
- 路径政策：`echo '/etc/passwd'; ls /etc/passwd`（B27，`ls` 是路径词）、`wc -l < /etc/passwd`（B36，
  重定向读文件按路径判）。

具名残留（本轮没做）：

- `cat <<'EOF' … /etc/passwd … EOF`（H25/H26）与 `echo <<'EOF' … EOF`：heredoc 正文被当成普通词判路径，
  cat 只是**打印**正文却是 deny。同族但改法在 heredoc 正文的词扫描上，风险更大，留作下一格。
- 命令替换里的打印词不豁免：`echo hi $(echo /etc/passwd)` 仍是 deny（真机只打印文本）—— 保守侧。
- `echo /etc/passwd | bash` 一类读者判定的边界不变；`cat <<<` 喂解释器（`python3 <<< '…'`）仍按程序读。
