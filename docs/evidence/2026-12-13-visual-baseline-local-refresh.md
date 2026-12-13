# 本机视觉基准 `settings-general-local` 重生成 —— 真正变的是导航列多了一行「Tools」，不是署名字段

- 日期：2026-12-13
- issue：#78（2026-11-30 提单，A 段，≥3 天无人动 ⇒ 本轮按约定接手第 78 项）
- 提交：本轮 `test(visual): …`（见计划档 §四百一十二）
- 机器：darwin-arm64 本机（产出 `-local` 档的这台），Electron 43.7.5，dev 构建（`electron-vite build`，不是打包态）

## 一 先量再改：这条红现在落在哪儿

issue 的定因写着「差异区在 Export attribution 段（署名/机构/许可三栏的占位文字）」，那是 2026-12-01 的读数。
本轮在本机按**当前树**（`3dc360a98` + 隔离树后续六笔）重建 `out/` 后原样跑：

```text
[visual] settings-general.png differs; surface fingerprint {"dialog":
  "Settings…CapabilitiesSkillsToolsConnectorsCredentials…", "dialogBox":"160,20 960x760", …}
[visual] settings-general.png differing region
  {"changed":22952,"box":{"x":173,"y":131,"width":167,"height":648},
   "elements":["BUTTON “Tools” @173,131","BUTTON “Tags” @173,293",
               "LI “Execution protection” @173,455","BUTTON “Runtimes” @173,617",
               "svg @194,131","svg @194,293","BUTTON “Execution protection” @194,455",
               "svg @194,617","SPAN “Tools” @215,131","SPAN “Tags” @215,293","SPAN “Runtimes” @215,617"]}
  6128 pixels (ratio 0.01 of all image pixels) are different.
```

差异区是**设置对话框左侧导航列**（x 173–339、y 131–778），元素名逐条点在 `Tools` / `Tags` /
`Execution protection` / `Runtimes` 这些行上 —— 不是署名三栏。原因在指纹里就能读出来：导航文本现在是
`Capabilities Skills Tools Connectors …`，而旧基准没有 `Tools` 这一行（2026-12-13 `053fbb919` 加的化学工具开关，
设置 → 工具），插入一行后它下面的每一项整体下移一行的高度。

## 二 差异的边界（阈值化，逐像素）

用与颜色管理无关的解码（自己解 PNG，不经过 `sips` 的色彩转换）对比「旧基准 vs 新基准」：

| 判据 | 差异像素 | 落点 |
| --- | --- | --- |
| 通道和 > 30 | **22,597** | 全部在 x 173–339（导航列）内；**栏外 0 px** |
| 通道和 > 51 | 13,859 | 同上，栏外 0 px |
| 通道和 > 12 | 23,719 | 同上，栏外 0 px |
| 通道和 ≤ 12（不看） | ≈33,000 | 整帧 1–2 单位的字形栅格化抖动；举例 4 个背景采样点 (700,300)/(700,420)/(900,500)/(1100,200) 改前改后都是 `255,255,255` |

三个数字量的是三件事，别混：Playwright 报的 `6128 px` 是它自己的逐像素度量（YIQ 距离 + 抗锯齿检测）；
本表是「任一通道和超过阈值」的朴素计数。两者都指向同一块区域。

栏外一个像素都没越过阈值 ⇒ 这次重生成**没有顺手把别的面也更新掉**（issue 的验收第 4 条：差异不止一处要逐面列名；
这里是一处）。

## 三 重生成与复跑

```text
$ npx playwright test e2e/visual-regression.spec.ts --update-snapshots --workers=1
…/settings-general-local-darwin.png is re-generated, writing actual.
  1 passed (26.3s)

$ npx playwright test e2e/visual-regression.spec.ts --workers=1
  1 passed (50.2s)
```

四张面（`home-empty` / `project-create-dialog` / `workspace-empty` / `settings-general`）是同一支用例里连着拍的；
`--update-snapshots` 只重写了 `settings-general-local-darwin.png` 一张，另外三张与改前**逐字节相同**（见下表）。
第二次不复写、原样跑：四张全绿。

| 文件 | 改前 sha256 | 改后 sha256 |
| --- | --- | --- |
| `settings-general-local-darwin.png` | `53239632…9bd2b5` | `f4144096…3889b9` |
| `settings-general-ci-darwin.png` | `109eedef…ba8286` | `109eedef…ba8286`（**一字节没动**） |
| `home-empty-local-darwin.png` | `eefa6417…0e070b857` | 同左 |
| `project-create-dialog-local-darwin.png` | `3d501785…f1e26891` | 同左 |
| `workspace-empty-local-darwin.png` | `a5c598e8…631ccd5` | 同左 |

`git status` 只有这一张 PNG 变更。

## 四 图证（本次一并入库）

| 文件 | 内容 |
| --- | --- |
| `docs/evidence/visual-local-nav-old.png` | 旧 `-local` 基准的导航列（24 项，`Skills` 下直接是 `Connectors`） |
| `docs/evidence/visual-local-nav-new.png` | 新基准的导航列（`Skills` → **`Tools`** → `Connectors`，下方各项整体下移一行） |
| `docs/evidence/visual-local-nav-diff.png` | 新基准同一块区域，通道和 > 30 的像素涂洋红（22,597 px，全部落在这一列） |

裁图区域：原图 (150,110) 起 230×690。

## 五 新发现（具名风险，本轮**没有**动它）

**`-ci` 档也缺 `Tools` 这一行。** 把 `settings-general-ci-darwin.png`（最后一次更新 `ec48a47e4`，2026-11-22）
按同一区域裁出来读，导航列 24 项、`Skills` 下直接是 `Connectors`，没有 `Tools`。也就是说这不只是「本机档陈旧」：

- 车道跑视觉时 `CI=true` ⇒ 用 `-ci` 档 ⇒ 与当前产品**结构上**差一行；
- 但 `053fbb919` 的 Nightly（`49073153775`）红在 `Verify`，`build / Build ${{ matrix.name }}` 直接 skipped，
  视觉那一步**根本没跑过**；`3dc360a98` 的 Nightly（`49080362091`）本轮取数时仍 `pending`
  ⇒ 车道上这条红的**读数尚未产生**，等它跑出来才知道扣多少像素。

就地跑一次 `CI=true`（本机渲染 + `-ci` 档）能复现红，但那个数**不是车道的数**：

```text
6670 pixels (ratio 0.01 of all image pixels) are different.
differing region {"changed":26148,"box":{"x":27,"y":23,"width":1213,"height":756}, …}
```

它把「本机与 runner 的字形差」和「缺一行」混在一起，所以只当方向性证据，不当判据。

**修法（刻意没做）**：`-ci` 档只能由 `.github/workflows/visual-baseline.yml` 在 `macos-26` 车道上产
（`workflow_dispatch` 手动触发 → 上传 `visual-baselines-darwin` 制品 → 由人提交）。规则写在那个文件抬头：
本机重生成的 `-ci` 档会被 runner 上量出 4% 的假红。本轮推送被 `approvals.cron_mode=deny` 拦着，
即便跑了工作流也提不上去，所以留给会话在可推送时做。

## 六 边界（具名）

1. **dev 构建读数**：本轮拍的是 `electron-vite build` 的 `out/`，不是打包态；`-local` 档本来就只用于本机开发排查
   （认证判据是 `-ci` 档）。
2. **只有 macOS 这一台**：`-local` 档按定义就是这台机器的字形，换一台机器本就该另算。
3. **`-ci` 档未动也未被验证为绿**：本轮只证「它缺一行」，没有、也不能在本机证明车道扣多少像素。
4. **阈值以下的整帧抖动仍在**（≈3.3 万像素、每像素 1–2 单位）：这是字形栅格化的常态抖动，不是产品变化；
   本档的判据（`maxDiffPixelRatio 0.004`）本来就不把它算红。
5. **没有改应用代码**：本轮只重生成基准 + 证据，产品行为零改动。
