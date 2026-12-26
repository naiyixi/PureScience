# 路径守卫：双引号里的命令替换整块被当成一个词跳过 —— `cat "$(echo /etc/passwd)"`、反引号写法都是裸 allow

日期：2026-12-26（CST） · 基线 `7d18e1ac6`（`v3.2.5`） · 模块 `src/main/settings/path-guard-hook.ts` · 提交 `c4bbceae4`

## 一 缺陷（探针实跑：生成 `path-guard.cjs` + node 子进程喂真 stdin JSON）

上一轮把切词改成懂引号之后，**引号里的东西是一整个词**。命令替换在双引号里同样是活动的（单引号里才是字面量），
但守卫只判这个词解码后的整体，`$(…)` / 反引号里的文本从来没被当成一条命令行读过：

| 命令 | shell 会做什么 | 修前 | 日志 |
| --- | --- | --- | --- |
| `cat "$(echo /etc/passwd)"` | 读 `/etc/passwd` | **allow** | `{"tool":"Bash","decision":"allow"}`（无路径） |
| `cat "$(cat /etc/passwd)"` | 读 `/etc/passwd` | **allow** | 同上 |
| ``cat "`echo /etc/passwd`"``（反引号） | 读 `/etc/passwd` | **allow** | 同上 |
| `echo "$(ls /etc)"` | 列 `/etc` | **allow** | 同上 |

对照：同一句话**不加引号**（`cat $(echo /etc/passwd)`）修前就被拒 —— 因为 `(` `)` 是标点分隔符，
`/etc/passwd` 作为单独一片被看见了。也就是说挡住的只有「碰巧没被引号包住」的那一半。

## 二 设计分叉与本轮取值（记档）

「命令替换的文本算什么」是一条要拍板的线（上一轮把它写成具名残留）：

1. **文本是另一条命令行**，按同一套规则再判（`commandTargets(inner, level + 1)`），深度沿用 `MAX_WRAPPER_DEPTH = 3`。
2. **活动范围跟 shell 一致**：不加引号与双引号里都判；**单引号里不判**（`'$(echo …)'` 是字面量，`git commit -m 'fix: $(printf ok)'`
   这类必须仍然放行）。`$'…'` 与 `\$` 转义按字面量跳过。
3. **`$((…))` 是算术不是命令**，按括号配对整段跳过（`echo $((1+2))` 仍 allow）。
4. **具名残留（本轮仍不判）**：`$VAR` / `${X}` 展开（展开它就要信 hook 进程的环境，而这正是 shell 看不到的那份）、
   进程替换 `<(...)`、以及解释器在运行期拼出来的路径。写进模块头。

## 三 修法（`src/main/settings/path-guard-hook.ts`）

| 新东西 | 做什么 |
| --- | --- |
| `scanSubstitution(text, from, closer)` | 从 `$(` 之后或反引号之后扫到配对的 `)` / 反引号：认嵌套括号、双引号、单引号、`$'…'`、反斜杠转义；未闭合返回 `inner: null` |
| `commandSubstitutions(raw)` | 在一个词的原文里找出所有**活动**的命令替换文本：单引号内与转义后跳过；`$((` 按配对括号跳过不算命令 |
| `commandTargets` 里的递归入口 | 非正则、非 URL、深度未到上限时，对每个 `$(…)` / 反引号文本 `commandTargets(inner, level + 1)` |

原有判定（`looksLikePath` / `startsWith('..')` / `hasParentSegment` / 未闭合引号具名拒答 / `path.resolve` → `realPath` →
`inside`）一个字没改。

## 四 修后读数（本机现取：esbuild 打包生成器 + node 子进程喂真 stdin JSON）

| 命令 | 修后 | 日志 |
| --- | --- | --- |
| `cat "$(echo /etc/passwd)"` | **deny** | `{"target":"/etc/passwd","resolved":"/private/etc/passwd","decision":"deny"}` |
| `cat "$(cat /etc/passwd)"` | **deny** | 同上 |
| ``cat "`echo /etc/passwd`"`` | **deny** | 同上 |
| `echo "$(ls /etc)"` | **deny** | `target:"/etc"` |
| `cat "$(echo "$(cat /etc/passwd)")"`（嵌套两层） | **deny** | `target:"/etc/passwd"` |
| `cat "$(echo "$(echo "$(echo /etc/passwd)")")"`（三层） | **deny** | 同上一行 |
| `cat "$(xargs cat /etc/passwd)"` | **deny** | 同上 |
| `echo "$(cd /tmp && ls)"` | **deny** | `/tmp` 在根外（保守，与不引号写法一致） |
| `cat '$(echo /etc/passwd)'`（单引号字面量） | allow | 与 shell 一致 |
| `git commit -m 'fix: $(printf ok)'` | allow | |
| `echo $((1+2))` | allow | 算术 |
| `echo "$(date)"` / `echo "today is $(date +%Y-%m-%d)"` | allow | |
| `git commit -m "fix: run $(basename ./x)"` | allow | |
| `cat "$(echo ./inside.txt)"` / ``cat "`echo ./inside.txt`"`` | allow | 根内 |
| `cd "$(git rev-parse --show-toplevel)"` / `echo "$(pwd)"` | allow | |
| `echo "a \$(echo /etc/passwd) b"`（转义） | allow | 不活动 |
| `awk 'BEGIN{print "$(cat /etc/passwd)"}' protein.pdb` | allow | 单引号字面量 |
| 对照组：`cat /etc/passwd` / `xargs cat /etc/passwd` / `ls -la /etc` | deny | 与修前一致 |

## 五 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，基 `7d18e1ac6`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **19 passed**（原 18，本轮 +1 例） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1567 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | 0 problems / 全过 |
| `tsc --noEmit` node / web（`--composite false`，`NODE_OPTIONS=8192`） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher、9 文件 lint 0 problems） |

变异两次（每次跑完立即还原，还原后 19 passed）：

| 变异 | 结果 |
| --- | --- |
| ① 关掉 `commandSubstitutions` 递归入口 | 1 failed |
| ② 不认单引号（把单引号当普通字符） | 1 failed |

## 六 本轮取到的新 CI 读数（推不上去，读数只来自已在远端的 `7d18e1ac6`）

| run | 作业 | 判决 |
| --- | --- | --- |
| `macOS Upgrade Smoke` `51849721530` @ `7d18e1ac6` | `Upgrade macOS app in place (arm64)` `160315789649` / `(x64)` `160315789650` | **success**；两半都 `macOS upgrade reading: passed from=3.2.4 to=3.2.5 relaunched="3.2.5" data=userData:kept storage:kept feed=offers 3.2.5` |
| 同上（arm64 半场） | 下载 300,252,470 字节 / **1,563 s ≈ 187 KB/s**，作业 32 分钟（22:04:56→22:37:20Z） | 是上一轮「90 分钟天花板」那个最慢实测之外的第二个样本 |
| `Scheduled Regression` `51772350256` @ `739795360` | `Vitest stability (retry budget 1)` `160052487761` | **failure**，日志逐字 `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`（10:59:47Z），此前 `Test Files 1612 passed | 39 skipped`、`Tests 20084 passed | 253 skipped`；`Worker forks emitted error` |
| `Mirror feed check` `51849717196` @ `7d18e1ac6` | — | success（12-25 21:20Z） |

第二行是 4096 堆那笔（`1de225d9e`，**仍未推**）的又一例证：整棵树用例全过，红的是 worker 进程堆上限。
`git merge-base --is-ancestor 1de225d9e 739795360` 为否 ⇒ 那次跑到的是没有该修复的树。

## 七 边界（具名未办）

1. **推送仍被 `cron_mode` 拦成 BLOCKED**（`git push origin HEAD:main` 被拒；`--dry-run` 未再试）。分支现在 **19 笔**
   （上轮 17 + 本笔 + 计划档一笔），线性落在 `7d18e1ac6` 上。未推 ⇒ **没有新 CI 读数**。
2. **没有真 agent 回合读数**：本机内存压力仍高（`vm_stat` 空闲 5,995 页 ≈ 98 MB；swap 已用 16,828/17,408 MB），
   未启动 Electron ⇒ 上面是「生成脚本真跑（node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」口径具名立案。
3. **`$VAR` / `${X}` 展开仍不判**（`cat $HOME/.ssh/id_rsa` 仍 allow）—— 上一轮起就是具名残留，本轮没动；
   要动需要先拍板「用 hook 进程的环境还是当作未知」。
4. **Windows 读数取不到**：扫描只按字符码，不依赖平台，`Windows Full Test` 分片下次会再跑一遍。
