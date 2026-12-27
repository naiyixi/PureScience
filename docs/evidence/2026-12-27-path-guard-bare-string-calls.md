# 2026-12-27 perl / ruby 的具名调用不带括号时没按命令行判（path-guard）

## 一 读数（本机现取，perl 5.34.1 / ruby 2.6.10p210 / macOS 27.0.1 arm64）

`interpreterCommandCall` 找的是「名字 → 括号 → 引号串」这个形状：名字之后必须紧跟 `(`，否则
直接 `return null`。而 perl 与 ruby 都允许把那个实参写成名字后面的裸字符串。真机逐条跑（每条都
打印 `##`，即 /etc/passwd 首行）：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `perl -e 'system "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `perl -e 'print readpipe "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `perl -e 'exec "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `ruby -e 'system "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `ruby -e 'exec "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `ruby -e 'spawn "head -1 /etc/passwd"'` | allow | 打印 `##` |
| `ruby -e 'io = IO.popen "head -1 /etc/passwd"; puts io.read'` | allow | 打印 `##` |

修前已经 deny 的（回归对照）：`perl -e 'system("head -1 /etc/passwd")'`（带括号的那一形）、
`ruby -e 'puts \`head -1 /etc/passwd\`'`（反引号那一形）。

修后仍 allow 的（对照，都是查出来的真残留，不在本单元）：

- `perl -e 'print qx "head -1 /etc/passwd"'` —— `qx` 与分隔符之间的空白（`perlCommandOperator`
  不认带空白的 `qx`），实测也打印 `##`；
- `perl -e 'CORE::system("head -1 /etc/passwd")'` —— 带包限定符的名字（`prev === ':'` 那条早退），
  实测打印 `##`；
- `perl -e 'main::system("head -1 /etc/passwd")'` —— 真机是 `Undefined subroutine &main::system`，
  不是命令（只是名字形式上的残留）。

另：`perl -e 'use IPC::Open3; open3(my $in, my $out, my $err, "head -1 /etc/passwd")'` 与
`perl -MIPC::Open2 -e 'open2(my $out, my $in, "head -1 /etc/passwd")'` 修前修后都是 allow（实测都
打印 `##`）—— 这两个名字的第一实参是句柄而不是串，是本轮之后的下一条（见 §五）。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

`interpreterCommandCall`：名字之后那个字符不是 `(` 时，对 perl / ruby 若它是 `'` 或 `"`，就把那
个字面量当作实参交给同一套命令行判定（`bodies` 与带括号那一形走的是同一个消费方
`commandTargets`）；node/bun 不放宽（JS 没有这个写法）。名字边界、`$`/`@`/`%`/`:` 前缀的排除都没动，
所以 `mysystem "…"` 这种只以名单里的词结尾的名字仍不是调用。

模块头的「具名调用」段加一段：这一族实测、修前裸 allow、裸字符串的同名调用按命令行判。

用例新增 `judges a bare-string perl or ruby call as a command line (no parenthesis)`：7 deny +
6 allow（allow 侧：`echo hi`、根内路径、《名字只以名单里的词结尾》、字符串字面量里的那个词）。

## 三 探针（修前 `b90d68ba8` vs 修后 `6d124e579`，16 条，日志 `/tmp/ps-exec-1227-bare-{before,after}.log`）

**7 allow→deny / 1 deny→deny / 8 allow→allow**（合计 16 条）：

- allow→deny 7 条：上表七条各一条。
- deny→deny 1 条：`perl -e 'system("head -1 /etc/passwd")'`（带括号那形）。
- allow→allow 8 条：`qx "…"`、`CORE::system(…)` 两条残留，加 6 条 allow 侧对照。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **35 passed**（原 34，本轮 +1 例：7 deny + 6 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1583 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异两次（去掉 ruby 那一支 / 裸串不再作命令行判） | 两次各 **1 failed**（还原后 35 passed） |
| `bash scripts/pre-push-checks.sh` | 见计划档本轮 §四（docs 提交后复跑） |

## 五 CI 读数（`gh api` 本轮现取；与本分支无关，只作背景）

- `origin/main` 本轮从 `af77a45ed` 走到 **`3a19f7b9f`**：
  `be4ec539e`（`fix(release): v3.2.6 横幅不再写「11 tools」`）+ `3a19f7b9f`（docs 发布记录）。
- **v3.2.6 已经发出去**：`Release` run `52069859922`（`headSha be4ec539e`、`attempt 2`）= **success**，
  12 个作业里 11 个 success + `refresh-checksums` skipped；`gh release list` 的 Latest = **v3.2.6**，
  **17 个资产**。
- `af77a45ed` 的 `Release preflight 52067227214` 那次 failure（windows streak 2/3）已被 `be4ec539e`
  的 attempt 2 走通；同一 SHA 的 `Nightly 52067226965`（`Verify` failure）与
  `Windows Full Test 52067226903`（分片 6/8 failure）都是「11 tools」横幅断言撞红的那一笔，`be4ec539e`
  修掉后不再出现。
- `3a19f7b9f` 上 `runs?head_sha=` **total_count 0**（纯 docs，`paths-ignore` 跳过）。
- 本分支（`exec/1225-release-record`，现 48 笔未推，非 fast-forward，落后 main）⇒ `path-guard-hook.ts`
  这一串仍**无 CI 读数**。
