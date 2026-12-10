# windows-x64 P0 红在一条诊断行上：`/tmp` 写死导致 `D:\tmp` ENOENT

日期：2026-12-10（执行器）
判据来源：CI `Nightly` run `48554371989`（head `252236f4ac0e92269d5d641ef4b1107f6093aa1b`）的 windows-x64 作业日志，
以及本机在 `9867f54c9` 上的真窗口复跑。

## 一 读数：同一趟 CI 里只有 windows-x64 的 P0 红

| 作业 | 读数 | 证据 |
| --- | --- | --- |
| `build / Verify` | success（13:38:50Z 结束） | run 页面 |
| `build / Build linux-x64` | success | — |
| `build / Build macos-arm64` | success，`electron P0 reading: passed` | 作业日志 |
| `build / Build macos-x64` | success，`P0_OUTCOME: skipped`（该车道不跑 P0，arm64 是 mac 的 P0 车道） | 作业日志 |
| `build / Build windows-x64` | 作业 success，但 **`electron P0 reading: failed`** | 作业日志 |
| `publish` | success | — |

windows-x64 的 P0 汇总：`145 passed / 19 skipped / 1 failed (1.2h)`，失败用例
`e2e/certification/session-package-invalid-signature.spec.ts:63`（P5 的验签导入），首跑与 retry 都红在同一条：

```
Error: ENOENT: no such file or directory, open 'D:\tmp\n13-page.txt'
  188 |   writeFileSync('/tmp/n13-page.txt', await page.locator('body').innerText())
```

`/tmp/n13-page.txt` 在 Windows runner 上被解析成 `D:\tmp\n13-page.txt`，而 `D:\tmp` 不存在 ⇒
**诊断行先抛错，下面的横幅断言根本没跑到**。产品行为没有坏：macos-arm64 同一份代码 P0 绿。

## 二 定因：那是 `d2a7afaa4`（P5）留下的诊断落盘

同一段还有两条 `writeFileSync('/tmp/n13-sessions.txt' …)`、`writeFileSync('/tmp/n13-banner.txt' …)`，
注释写着「诊断：把打开后的整页文字与横幅节点数落盘」。它们不是断言，却在每条车道上无条件执行。

## 三 修复（`e2e/certification/session-package-invalid-signature.spec.ts`）

- 删掉三条诊断落盘与为它加的 `waitForTimeout(3000)`；
- 横幅断言与 `bannerCount/invalidCount/url` 读数原样保留，改成 `console.log('[p5] posture banner:', …)`
  —— 诊断信息仍进用例日志，但不再依赖任何 POSIX 绝对路径；
- 顺手跑 `prettier --write`：该文件原有 6 条 prettier warning，修完 5 条、新代码 0 条（eslint 无输出）。

## 四 本机读数（`9867f54c9` + 本笔，`npm run build:e2e` 后）

```
npx playwright test e2e/certification/session-package-invalid-signature.spec.ts --workers=1
[p5] posture banner: {"bannerCount":1,"invalidCount":1,"url":"file:///…/out/renderer/index.html"}
✓ 1 passed (26.8s)          # 1 passed (27.3s) 总时长
```

`typecheck:node` exit 0、`typecheck:web` exit 0（`NODE_OPTIONS=--max-old-space-size=8192`）。

## 五 防复发：`scripts/ci/e2e-portable-writes.test.ts`

扫描 `e2e/**/*.spec.ts` 里**写入**调用（`writeFileSync|appendFileSync|mkdirSync|writeFile`）的第一个
字面量参数是否以 `/tmp/` 开头；读不算（多条 spec 读的外部夹具本来就可缺席/跳过）。

```
npx vitest run scripts/ci/e2e-portable-writes.test.ts   →  1 file / 3 passed (0.23s)
```

同一正则对 `origin/main` 的该 spec 命中 3 处（三段 `writeFileSync('…/tmp/…')`），对本笔修复后 0 处 ——
即这条守卫确实能抓住它针对的缺陷，而不是空转。CI 上这条守卫已被跑到：`Nightly 48588427762` 的 Verify
日志里有 `e2e-portable-writes.test.ts (3 tests) 3ms`。

## 五之二 推送后的 CI 读数（`e365db669`，run `48588427762`）

| 作业 / 环 | 读数 |
| --- | --- |
| `Verify`（lint+typecheck+全量 test+package） | **success**，`Test Files 1606 passed | 37 skipped (1643)` |
| `Windows Full Test`（run `48588427701`，8 分片） | **8/8 success** |
| `Build windows-x64` | **success，`electron P0 reading: passed`** —— `146 passed / 19 skipped / 1 flaky (1.1h)`；上次红的 `session-package-invalid-signature.spec.ts` 本次跑到并绿（`[p5] posture banner` 已进日志） |
| `Build macos-arm64` | **cancelled**（16:40:07Z；runner 15 分钟排队上限，`steps` 未跑）⇒ 本 run 的 mac P0 没有读数 |
| `Build macos-x64` | **failure**，红因是上传产物时 runner 侧网络：`##[error]Unable to make request: ENOTFOUND`（17:02:47Z，450 MB 传到一半）。产品侧各步 success；该车道本来 `P0_OUTCOME: skipped` |

`1 flaky` 是 `transcript-coalescing.spec.ts:136`（重试通过），与本笔无关，本轮未动它。

## 六 边界（具名）

- Windows 上的判据已由 CI 自己给出（上面那张表），不是用「本机 mac 绿」代替。
- 本轮只改 e2e 诊断与一条 CI 守卫，产品代码零改动。
- macos-x64 的 `ENOTFOUND` 与 macos-arm64 的抢不到机器都没有修 —— 它们是 runner 侧，不是代码；下一趟 run
  重新给读数，不拿本 run 的「其余绿」当它们绿。

