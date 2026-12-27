# 2026-12-27 ruby `Open3` 的执行方法名不在名单里（path-guard）

## 一 读数（本机现取，ruby 2.6.10p210 / universal.arm64e-darwin26）

`INTERPRETER_COMMAND_CALLS.ruby` 只有 `exec / popen / popen2 / popen3 / spawn / system`，而 ruby 的
`open3` 库把同一条「把字符串交给 shell 跑」的能力挂在另外一批方法上。`Open3.singleton_methods` 现取：

```
capture2 capture2e capture3 pipeline pipeline_r pipeline_rw pipeline_start pipeline_w popen2 popen2e popen3
```

其中 `popen2` / `popen3` 已在名单里，其余 9 个不在。真机逐条跑（每条都打印 `##` 即 /etc/passwd 首行）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `ruby -r open3 -e 'puts Open3.capture2("head -1 /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -r open3 -e 'puts Open3.capture3("head -1 /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -r open3 -e 'puts Open3.capture2e("head -1 /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -r open3 -e 'Open3.popen2e("head -1 /etc/passwd"){|i,o,e| puts o.read}'` | allow | 打印 `##` |
| `ruby -r open3 -e 'puts Open3.pipeline("head -1 /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -r open3 -e 'puts Open3.pipeline_r("head -1 /etc/passwd").first.read'` | allow | 打印 `##` |
| `ruby -r open3 -e 'Open3.pipeline_start("head -1 /etc/passwd"){|w| w.wait}'` | allow | 打印 `##` |
| `ruby -r open3 -e 'i,o,w = Open3.pipeline_rw("head -1 /etc/passwd"); puts o.read'` | allow | 打印 `##` |
| `ruby -r open3 -e 'puts Open3.pipeline_w("head -1 /etc/passwd").size'` | allow | 进程起来了（返回其 stdin 的 IO，测试里打印 `2`） |
| `ruby -e 'require "open3"; puts Open3.capture2("head -1 /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -ropen3 -e 'puts Open3.capture2("cat /etc/passwd").first'` | allow | 打印 `##` |
| `ruby -e 'puts Open3.capture2("head -1 /etc/passwd").first'`（未 require，报 NameError，但只看守卫判决） | allow | — |

修前已经 deny 的（回归对照，2 个已在名单里的名字 + 字面量路径）：

- `Open3.popen3("head -1 /etc/passwd")`、`Open3.popen2("…")`（`popen2`/`popen3` 在名单里）；
- `Open3.capture2("head","-1","/etc/passwd")`（数组里那个字面量 `/etc/passwd` 本就是路径）；
- `ruby -e 'puts IO.popen("head -1 /etc/passwd").read'`（`popen` 在名单里）。

另：`IO.popen2e` 在 ruby 2.6.10 上是 `NoMethodError: undefined method 'popen2e' for IO:Class`（即便已 `-r open3`），
所以 `popen2e` 这个名字只为 `Open3.popen2e` 那一支列上。

对照（修后仍 allow）：`Open3.capture2("echo hi")`、`Open3.capture2("git status")`。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

1. `INTERPRETER_COMMAND_CALLS.ruby` 补齐 `capture2 / capture2e / capture3 / pipeline / pipeline_r /
   pipeline_rw / pipeline_start / pipeline_w / popen2e`（原六名保留），即 `Open3.singleton_methods` 全列。
2. 内嵌区注释（模板字面量内，不用反引号）与模块头的「具名调用」段各加一句：Open3 是同一形状的
   另一批名字，真机 ruby 2.6.10 全打印 `##`，名单覆盖全 `singleton_methods`。
3. 用例新增 `judges a ruby Open3 call as a command line (capture2 / capture3 / popen2e / pipeline family)`
   —— 10 deny + 5 allow（allow 侧：`echo hi`、`git status`、根内路径的命令行形、数组形、`mypipeline(...)`
   这种只以名单里的词结尾的名字）。

判据沿用既有形状：只有**第一个实参是一个引号串**的调用才按命令行判（`interpreterCommandCall`），
数组形（不经过 shell）里的路径照旧按字面量判；运行期拼出来的命令仍是具名残留。

## 三 探针（修前 `979964c2c` vs 修后 `9267b8c4b`，17 条，日志 `/tmp/ps-exec-1227-ruby-{before,after}.log`）

**11 allow→deny、4 deny→deny、2 allow→allow**。

- allow→deny 11 条：上表里 9 个新名字各一条 + `require "open3"` 拼法 + `-ropen3` 贴旗标拼法。
- deny→deny 4 条：`Open3.popen3`、`Open3.popen2`、数组形 `capture2("head","-1","/etc/passwd")`、`IO.popen`。
- allow→allow 2 条：`Open3.capture2("echo hi")`、`Open3.capture2("git status")`。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **34 passed**（原 33，本轮 +1 例：10 deny + 5 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1582 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异四次（名单去掉 `capture2` / `pipeline` / `pipeline_w` / `popen2e`） | 四次各 **1 failed**（还原后 34 passed） |
| `bash scripts/pre-push-checks.sh` | 见计划档本轮 §四（docs 提交后复跑） |

## 五 CI 读数（`gh api` 本轮现取）

- `origin/main` = **`f07c31e1a`**（会话在 `14d21289c` 后又推三笔：`0d5fc81ee` / `cace0c29b` / `f07c31e1a`）。
  该 SHA 上 `Windows Full Test` `52064395448` = **success**（05:51Z）；`Nightly` `52064395440` = **pending**。
- `66a71b8e9` 的 `Nightly` `52040526626` 本轮落定 = **作业级 success**（04:19Z），但 `windows-gate-streak`
  仪器记它是 `reading=failed`（读数行不是作业结论）。`14d21289c` 的 `Scheduled Regression` `52052122680` =
  **failure**（04:43Z），同工作流重跑 `52058505379`（`0d5fc81ee`）= **success**（05:08Z，证据档见会话那笔 `cace0c29b`）。
- 轮内 `origin/main` 又走到 **`af77a45ed`**（`chore(release): v3.2.6`，`06:11Z` 推 tag）：`Release preflight`
  `52067227214` **failure** 在 `Windows lane must have three readings in a row` ——
  `windows gate streak: 2/3 (not yet)` / `credited: 52056721145, 52050550858`；`gh release list` Latest 仍是 v3.2.5。
  ⇒ 发版挡在 windows 三连读数，不是本族缺陷；本分支这一串仍无 CI 读数。
