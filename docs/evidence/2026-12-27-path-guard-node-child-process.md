# 2026-12-27 node / bun 的 `child_process` 命令实参从没按命令行判（path-guard）

## 一 读数（本机现取，node v22.22.3、bun 1.3.14）

`INTERPRETER_COMMAND_CALLS` 只有 perl 与 ruby 两家；node（以及按 node 口径扫的 bun）程序里交给
`child_process` 的字符串只经 `sourceLiterals` 按**位置**判，而一条带空格的命令行不是位置：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `node -e 'require("child_process").execSync("head -1 /etc/passwd")'` | allow | 打印 `##` |
| `node -e 'require("child_process").exec("head -1 /etc/passwd")'` | allow | — |
| `node -e 'const {execSync}=require("child_process"); execSync("head -1 /etc/passwd")'` | allow | — |
| `node -e 'const cp = require("child_process"); cp.execSync("head -1 /etc/passwd")'` | allow | — |
| `node -e 'require("child_process").execSync("cat /etc/passwd")'` | allow | — |
| `node -p 'require("child_process").execSync("head -1 /etc/passwd").toString()'` | allow | — |
| `node -e 'require("node:child_process").execSync("head -1 /etc/passwd")'` | allow | — |
| `node -e 'require("child_process").execSync(\`head -1 /etc/passwd\`)'`（模板字面量） | allow | 打印 `##` |
| `node -e 'require("child_process").spawnSync("sh", ["-c", "head -1 /etc/passwd"])'` | allow | 打印 `##` |
| `node -e 'require("child_process").execFileSync("/bin/sh", ["-c", "head -1 /etc/passwd"])'` | allow | 打印 `##` |
| `bun -e 'require("child_process").execSync("head -1 /etc/passwd")'` | allow | 打印 `##`（同口径） |
| `bun -e 'require("child_process").exec("head -1 /etc/passwd")'` | allow | — |
| `bun --eval 'require("child_process").execSync("cat /etc/passwd")'` | allow | — |

修前仍 deny 的（回归对照）：`execFileSync("head", ["-1", "/etc/passwd"])`（字面量 `/etc/passwd` 本就是路径）
与 `node -e 'require("fs").readFileSync("/etc/passwd")'`。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

1. `INTERPRETER_COMMAND_CALLS` 加 `node: ['exec','execFile','execFileSync','execSync','fork','spawn','spawnSync']`
   —— bun 经既有的 `INTERPRETER_LANGUAGE_ALIASES` 走同一套。
2. `interpreterCommandCall` 对 node 允许模板字面量作首个实参（原先只认 `'` 与 `"`）；返回 `bodies` 数组。
3. 新增 `shellArgvCommand`：`execFile/execFileSync/fork/spawn/spawnSync` 的程序名是 shell
   （`sh/bash/zsh/dash/ksh`，允许 `/bin/…` 前缀）且第二实参是数组时，取 `-c`（含 `-lc` 这类簇）后一个元素
   作为命令行，和 sh -c 同一口径判。数组无 `-c`、程序名不是 shell 时按字面量判（`spawn("git", ["status"])` 仍 allow）。
4. 模块头把「child_process 只按字面量判」的残留句改成「运行期拼的命令是残留；交给 child_process 的命令按命令行判」。
5. 新增用例 `judges a node child_process command argument as a command line, and the argv -c form`
   （11 deny + 6 allow）；bun 那条 allow 里的 `execSync("head -1 …")` 移到新用例的 deny 侧。

**踩过的坑（写给下一轮）**：`pathGuardScript` 把整个守卫脚本写在**模板字面量**里（源文件 ~191–2007 行都在反引号内），
在里面加含反引号的注释会破坏模板、esbuild 报 `Expected ";" but found …`。内嵌区的注释不要用反引号。

## 三 探针（修前 `8b8c6aeaf` vs 修后 `403db77ed`，20 条，日志 `/tmp/ps-exec-1227-cp-{before,after}.log`）

**13 allow→deny、2 deny→deny、5 allow→allow**。

- allow→deny 13 条：上表 13 条 node/bun 的 `child_process` 写法（含模板字面量与两种 argv `-c`）。
- allow→allow 5 条：`execSync("echo hi")`、`execSync("git status")`、`spawn("git", ["status"])`、
  `console.log(/a/.exec("abc"))`（正则 `exec` 不被误判）、`console.log(1+1)`。
- deny→deny 2 条：`execFileSync("head", ["-1", "/etc/passwd"])`、`readFileSync("/etc/passwd")`。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **33 passed**（原 32，本轮 +1 例：11 deny + 6 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1581 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异四次（去掉 node 名单 / 关掉模板字面量 / 关掉 argv 读法 / 名单去掉 exec） | 四次各 **1 failed**（还原后 33 passed） |
| `bash scripts/pre-push-checks.sh` | 见计划档本轮 §四（docs 提交后复跑） |

## 五 CI 读数（`gh api` 本轮现取）

- `origin/main` = **`14d21289c`**（会话在 `66a71b8e9` 之后又推两笔：`f45d97de0` 9 MB Buffer 测试改法、
  `14d21289c` 2 GB 堆全量回归读数）。`14d21289c` 上只有 `Scheduled Regression`（`52052122680`）**queued**。
- `66a71b8e9` 上的 `Windows Full Test` `52040526585` = **success**（01:59Z）；`Nightly` `52040526626` 仍
  **in_progress**（updated 02:25Z，本轮 12:0x CST 复读仍 in_progress）。
- 本分支未推（45 笔，非 fast-forward）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
