# main 推送上的 a11y 读数，以及设置面那条 Escape 竞态（2026-12-01）

- 代码：`origin/main = 99c9073ec`（隔离工作树 `/tmp/ps-r229`，主检出 138 个会话在制路径一个字节没动）
- 机器：Apple M2 / macOS 27.0.1 / Node v22.22.3 / Electron 43（**未打包** dev 产物，`npm run build:e2e` 后取数）
- 起因：`docs/plan-2026-10-03-next-queue-and-round-convention.md` §二百二十七 §五 ③ ——
  `e2e/accessibility.spec.ts` 这条 lane 只在 PR Gate 跑，main 直推的两条车道读不到它。
- 结论：① 这条 lane 现在也跑在 main 的 macos-arm64 构建里，并且是硬门；
  ② 接进去之前先把挡着它的那条 flake 定因修掉——它不是测试问题，是设置面在「确认框刚出现」的窗口里
  会把整块设置面一起关掉。

## 一 先量：那条 flake 的失败率与形状

在**未改动的 `origin/main`** 上，同一份构建：

| 命令 | 读数 |
| --- | --- |
| `npx playwright test e2e/accessibility.spec.ts`（整份） | **8 passed / 1 failed (2.1m)**，红的是 `:578 alert dialogs hand focus back to their opener as well` |
| `npx playwright test e2e/accessibility.spec.ts -g "alert dialogs hand focus" --repeat-each=5` | **3 failed / 2 passed (1.8m)** |

失败点逐字（`:613`，第二次 Escape 之后）：

```
Error: expect(locator).toBeVisible() failed
Locator: getByRole('dialog', { name: 'Settings' })
Expected: visible
Error: element(s) not found
```

即：确认框（`role="alertdialog"`）自己关掉的同时，**设置面也一起没了**。这正是该用例注释里写的那个
「两层回应同一次 Escape」，此前被当成 flake（`2026-12-01-dark-theme-aa.md` §五 1），本轮把它量成了现象。

### 一·甲 仪器化后的定因（临时诊断，未提交）

在 `SettingsPage` 的 `onEscapeKeyDown` 与 `StoragePanel` 的 `AlertDialog.Content` 上各加一行日志，另在
`window` 捕获阶段挂一个记录器，三次一组的复现跑：

```
绿色轮次：[app] [dbg] alert escape trusted=true ...          ← 只有确认框处理了 Escape
红色轮次：[app] [dbg] settings escape trusted=true target=BUTTON layers=2
          [dbg] after: layers = ["closed","open"]            ← 设置面被它自己的监听器关掉，确认框仍在
```

两条同时出现，说明红色轮次里 **Settings 的 Radix Escape 监听器还挂着**（它只在「自己是最上层」时挂），
而确认框的监听器**还没挂上**：

- Radix 的 `DismissableLayer` 在 **effect** 里按 `isHighestLayer` 挂/摘 `document` 上的 Escape 监听器
  （`node_modules/@radix-ui/react-dismissable-layer/dist/index.mjs:105-112`），而层的 DOM 在 **commit** 阶段
  就已经在屏幕上了。两者之间的差，就是这段竞态窗口。
- 这个窗口在本机是**几百毫秒**而不是几个 tick：设置面打开时会跑环境检查，应用自己的日志里同一时刻有
  `[settings-environment-check] environment check step slow step: 'detect-claude' durationMs: 313`。
- Settings 原来的处理器只在「焦点不在上层」时才 `preventDefault`；焦点落在确认框的 Cancel 上（常态）时
  它直接 `return`，Radix 随后按默认把**设置面**关掉 —— 数据面上等于「取消确认 = 关掉设置」。
  上层此时监听器还没挂，没人接住这次 Escape，于是确认框也被卸载路径带走。

## 二 修法（`src/renderer/src/pages/settings/SettingsPage.tsx`）

判据只有一条：**一次 Escape 只关最上面那一层，下面那层不许被牵连**。

1. 有层在上时**无条件** `preventDefault()`：设置面不再因为「焦点在上层里」而被自己的处理器放行关掉。
2. 转发区分真键与转发键：`event.isTrusted === false` 的是本处理器自己派发的第二次事件（此时说明上层监听器
   仍未挂），直接丢弃。
3. 转发**跨帧重试**（`requestAnimationFrame`，最多 30 帧）而不是只发一次：前几帧正是上层监听器还没挂上的
   那段窗口，监听器一挂上，转发事件就会正常关掉它。
4. 上层若是 popper（`[role=listbox]` / `[role=menu]` 打开中），让 popper 自己处理，不插手 —— 否则会关错层。

## 三 修后读数（同一台机、同一棵树、同一份构建）

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `-g "alert dialogs hand focus" --repeat-each=8` | —（`--repeat-each=5` 时 3 failed / 2 passed） | **8 passed (1.0m)** |
| 整份 `e2e/accessibility.spec.ts` | 8 passed / 1 failed (2.1m) | **9 passed (1.5m)** |
| 诊断 harness（每次 3 轮「开→取消→开→Escape」） | 第 1 或第 3 轮 `settings=false` | **6/6 轮 `settings=true warn=false focus="Change location"`** |

修后仍然逐轮断言的东西没有变：确认框关掉、`Change location` 拿回焦点、设置面还在。

## 四 车道：a11y 接进 main（`.github/workflows/build.yml`）

| 项 | 内容 |
| --- | --- |
| 步骤 | `Run desktop accessibility checks`（`id: a11y`），`matrix.name == 'macos-arm64'`、`!inputs.skip_verify`、`packaged_app` 成功时才跑 |
| 跑什么 | `npm run test:e2e:accessibility`，`PURESCIENCE_E2E_EXECUTABLE` = 打包产物 —— 和 P0、视觉回归同一条「一份渲染包、一个门」的口径 |
| 诚实读数 | `continue-on-error` 会把 step outcome 抹平成 success，所以退出码写进 `$RUNNER_TEMP/accessibility-exit-code`，由 `Enforce platform certification` 的 `check a11y "$A11Y_OUTCOME"` 判定（与 P0 同一形状） |
| 取证 | 失败时上传 `test-results/` 与 `playwright-report/`（`accessibility-failure-<platform>`，7 天） |
| 超时 | 20 分钟（本机整份 1.5 分钟；CI 打包态留余量） |

**为什么不写进 `RELEASE-CERTIFICATION.json`**：那是发版契约里的闭集 schema（`checks.electronP0 /
visualRegression / packageSmoke / authenticode`），`notarize-mac.yml` 的「Refresh macOS certification
evidence」会按参数重写同一份记录；为一个只在 macos-arm64 出现的 lane 扩 schema，要同时改写入器、聚合器、
签名刷新三处，收益是把「红/绿」多存一份。本轮的选择是**让 job 直接红**（`Enforce` 失败 ⇒ build 作业失败 ⇒
`publish` 不跑），并把这句理由写在这里，不假装记录里已经有它。

单测层同步钉住：`scripts/windows-release-workflows.test.ts` 加了三处断言（步骤存在、读打包产物、写退出码、
`Enforce` 里 `check a11y`），`scripts/**` 全量 **23 files / 281 passed**。

## 五 边界与具名未办

1. **本档读数是未打包产物**；CI 是 `macos-26` 上打的包，第一次 Nightly 的真实读数要等本笔推送后的 run，
   本档不预设它是绿。
2. **这条竞态只在「设置面 + 其上的确认框」这一对上有处理器兜住**。别的对话框里再叠一层（工作区里的
   删除确认等）仍走 Radix 默认：同样的窗口里两层可能一起关。要一次解决得把「谁在最上层」做成应用级的层栈，
   属架构分叉，本轮不做 —— 具名留在这里。
3. **这条 lane 只覆盖 DOM 层**：图表面板是内核捕获的位图，DOM 采样器判不到（#80 仍未测量）。
4. 修的是「窗口内按 Escape」的行为，不是 Radix 本身；Radix 升级后这段逻辑要重看（依赖的是
   `data-state`/`isTrusted`/`requestAnimationFrame` 三件事，都已写进注释）。
5. 本机 `scripts/windows-release-workflows.test.ts` 的 prettier 告警（`:196`）在 HEAD 上同样存在，
   不是本轮引入，未顺手改。
6. **CI 里 `retries: 1`（`playwright.config.ts:12`），这条车道也不例外**：重试通过的轮次仍然算绿。
   本档量到的是一分钟 3/5 失败的那种竞态，它在 CI 上的形状是「间歇红」而不是「稳定红」。把这条车道
   收紧成 `--retries=0` 是下一件可做的事，但应先拿到首份打包态读数再定，不在落地这一笔里同时改两件。

## 六 复跑命令

```bash
npm run build:e2e
npx playwright test e2e/accessibility.spec.ts --reporter=line                      # 整份 9 条
npx playwright test e2e/accessibility.spec.ts -g "alert dialogs hand focus" \
  --repeat-each=8 --reporter=line                                                  # 竞态那条，8 连
npx vitest run scripts/windows-release-workflows.test.ts scripts/ci                # 车道契约 23 files
```
