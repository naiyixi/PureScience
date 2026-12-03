# 能力台账的「复跑」栏今天跑了一遍：3 条照抄就报错，4 条会把零命中读成有实现

> 日期：2026-12-03 17:1x–17:5x。对象：`docs/capability-ledger.json` 的 34 格 / 42 条 `repro`。
> 结论先说：台账的**判定**没有塌（34 格重算后仍是 15 ✅ / 9 ⚠️ / 10 ❌，唯一变化是 N1 的台账补齐），
> 塌的是**证据的可执行性** —— 读者照抄其中 3 条命令会拿到非零退出码，另 4 条会把「某个词出现过」读成「这个能力实现了」。

## 1. 为什么查这一栏

12-03 上一轮交付台账时写明了一条边界：「守卫只校验证据存在 + 两侧一致，不校验证据里的数字」。
那意味着 `repro` 这一栏从落地起就没有人执行过 —— 它靠「看起来像命令」通过。这一轮把 42 条逐条跑一遍
（`node scripts/ci/capability-ledger-repros.mjs`，本机 macOS arm64，仓库 `4337a5062` 的隔离树）。

## 2. 修复前的读数（逐条现取，非推断）

| # | 格 | 原命令 | 实际结果 | 性质 |
| --- | --- | --- | --- | --- |
| 1 | N3 | `gh run view 46997444576 --log \| grep -E 'passed\|flaky'` | **exit 1、零输出**（该 run 的 `--log` 在本机只回 262 行，全是 `publish` 段） | 照抄即报错 |
| 2 | N15 | `node scripts/verify-session-package.mjs --help` | **exit 2**（校验器把 `--help` 当用法错误，打印 usage 后退出 2） | 照抄即报错 |
| 3 | N34 | `gh release view v3.1.1 --json isLatest,assets` | **exit 1**：`Unknown JSON field: "isLatest"`（`gh` 没有这个字段） | 照抄即报错 |
| 4 | N12 | `node scripts/verify-session-package.mjs <package>; echo "exit=$?"` | 占位符 `<package>` 不是可执行输入 | 不可执行 |
| 5 | N7 | `grep -c "usage\|stream_options" …openai-provider.ts` | **exit 1**（零命中时 `grep -c` 就是非零） | 报错与读数同形 |
| 6 | N14 | `git log --oneline -1 -- src/main/session-package/import-evidence.ts` | 指向 `408a4107d feat(references): 数据集 DOI…` —— 只是历史上碰过这个文件的一笔，与「一页纸导出」无关 | 会误导 |
| 7 | N20 | `grep -rIl 'DESeq' …` / `'survival analysis'` | 命中 4 个文件：`mcp-server.ts` 的包名帮助串、`chinese-terms.ts`、`sci-bench-v1.test.ts`、`task-checkpoint-store.test.ts` —— **实现零命中**，但输出看起来像命中 | 会误导 |
| 8 | N30 | `grep -rIl 'airgap\|intranet' …` | `intranet` 命中两个测试里的示例主机名（`https://intranet/thing`） | 会误导 |

第 7、8 条是同一形状：**搜索词命中的是「说到」而不是「做到」**。它们的格子判 ⚠️/❌ 是对的，
但命令本身会让复核者得出相反结论。

N1 另有一处**数字错**：原 gap 写「42 条（33 里程碑 + 9 backlog），另 31 条历史 issue 未并入（全仓 70 条）」
—— 42 + 31 = 73 ≠ 70。现取 `gh issue list --state all`：**70 条**，其中带里程碑 39、无里程碑 31；
未入册的是 **28 条**（#11–#24 十四条 + #67–#72 六条 W0 收尾 + #73–#80 八条），那 9 条 backlog 本来就在表里，
被重复计了一次。附录补齐后 70 条逐条在册。

## 3. 改法

1. `repro` 从字符串数组变成 `{cmd, kind, expect?}`：
   `offline`（本机可跑，不联网不开窗）/ `gh`（要登录的 gh）/ `network`（要镜像应答）/ `window`（Playwright 驱动打包应用）/
   `manual`（会自我递归或需要仓库带不动的输入）。`expect` 是必须匹配的输出（正则），用于「这一格的意义就是一个数字」的场合。
2. 每条命令按上表重写：N3 改 `--json jobs` 取作业结论；N15 用 `grep -c 'verify-session-package' docs/verifying-a-record.md`；
   N34 拆成镜像脚本 + `gh api …/releases/latest`；N7 补 `|| true`；N14 改为数导出符号；N20/N30 收窄到「实现文件」并明确输出
   `zero implementation` / `zero hits`；N12 换成可执行的自证（`--help 2>&1 | grep -c 'usage:'`）。
3. `scripts/ci/capability-ledger-repros.mjs`（新）：执行全部 `offline` 条目，校验退出码与 `expect`，`--json` 给守卫用。
4. 守卫从 8 例增到 10 例：新增「每条 repro 必须声明 kind、`expect` 必须能编译成正则」「离线那一半必须当场跑通（>20 条被执行）」。
5. `docs/evidence/2026-11-28-issue-ledger.md` 追加 §附录（A/B/C 三张表，70 条全量）：N1 的 gap 因此消失，判 ✅。

## 4. 修复后的读数（本机现取）

```
$ node scripts/ci/capability-ledger-repros.mjs
…
29 offline command(s) run, 0 failed; 13 skipped (kind / platform)
EXIT=0
```

| 项 | 读数 |
| --- | --- |
| 离线命令 | **29/29 通过**；跳过 13 条（`gh` 5 / `window` 5 / `network` 1 / `history` 1 / `manual` 1） |
| 守卫 | `npx vitest run scripts/ci/capability-ledger.test.ts` → **10 passed**（原 8 + 2） |
| 台账合计 | 重算 **15 ✅ / 9 ⚠️ / 10 ❌**，合计 34；markdown §1 与 json 一致 |
| 全仓 issue | 70 条 = 42 在册排期 + 6 条 W0 收尾（附录 A）+ 14 条历史（附录 B）+ 8 条 3.0 后修复（附录 C）；附录行数 `grep -c '^| #[0-9]'` = **70** |

**变异（守卫必须咬住）**：
| 变异 | 结果 |
| --- | --- |
| M1 把 N3 的 `expect` 改成 `^999999$` | **1 failed / 9 passed** |
| M2 把 N1 写回 `partial` + 旧 gap + counts 14/10/10 | **2 failed / 8 passed**（markdown 符号不一致 + §1 数字不一致） |
| M3 把 N12 的命令改成 `grep -c 'usage:' nowhere.txt` | **1 failed / 9 passed** |
| 恢复 | **10 passed** |

## 5. 边界（没有验到的）

1. **`gh` / `network` / `window` / `history` / `manual` 五类不在 CI 里跑**：CI 没有 token、没有镜像保证、没有窗口。
   它们的命令这一轮是本机手跑过的（`gh` 7 条全通、`check-feed-pointer.sh 3.1.1` 三份 manifest 200），
   但下一次是否仍然成立，要下一次有人带着 token/网络跑。
2. **Windows 上离线那半会跳过**（PowerShell/cmd 没有 `find`/`grep`）：守卫里显式按 `process.platform` 跳过，
   所以「Windows 分片 8 全绿」不构成这 29 条命令在 Windows 上跑过的证据。
3. **N1 判 ✅ 的口径**：✅ 指的是「追踪器里的 70 条 issue 全部在册，且每条有状态与关闭日」。历史 28 条的
   **修复**没有重审（附录 B/C 明说「结案依据是 issue 线程」），所以这一格不能读成「每条历史修复都被复核过」。
4. **N3 的 spec 数不是基线当日的数**：`find e2e -name '*.spec.ts' | wc -l` 今天回 **149**，
   基线档记的是 12-04 当日的 146（之后新增了三支）。台账不再钉死数字，只给复跑命令 —— 钉死就会在下一支 spec 落地时撒谎。
5. 本轮没有重跑任何 e2e、没有重读任何车道日志；「证据里的读数今天是否仍然成立」仍不在这一格的验收面内。
