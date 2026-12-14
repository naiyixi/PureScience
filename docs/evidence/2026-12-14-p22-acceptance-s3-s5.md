# P22 全链路验收（本机段）S3–S5：真实课题 → 导出签名包 → 干净环境第三方校验 → 独立复算

接 `docs/evidence/2026-12-13-p22-acceptance-local.md`（S1 安装 + S2 断网等效首启）。
本轮全部在**打包版 v3.2.0**（镜像 zip 解包，签名&公证与 S1 同一份二进制）里跑，
数据根隔离在 `/tmp/ps-p22/storage`（`PURESCIENCE_E2E_STORAGE_ROOT`），用户 `/Applications/PureScience.app` 未动。

## S3 真实课题：真模型 + 应用自管的笔记本运行时

- 项目 `P22 验收：真实课题`（id `cmxn5rt8e0000jqgtaaxfhm97`），会话 `8d2bbb16-…`，界面显示模型 `deepseek-v4-pro`。
- 运行时不是本机预装的：应用在 `notebook_execute` 时报
  `DEFAULT_RUNTIME_NOT_READY`，随后自己从镜像下载
  `https://purescience.work/download/runtime/osx-arm64-manifest.json`（200）与
  `osx-arm64-python-3.12.tar.zst`（200），`environment.json` 记 `runtimeSource: managed` / `runtimeVersion: 3.12.14`。
- 任务：按 `sex` 分组做 Kaplan-Meier、存 `km.png`、报中位生存与 log-rank p。整轮 **15m44s**。
- 应用内读数（会话正文）：

| 项 | 读数 |
| --- | --- |
| 数据 | `lung.csv` 229 行（228 条 + 表头）；死亡 165 / 删失 63 |
| 分组 | Male n=138、Female n=90 |
| 中位生存 | Male 270 天、Female 426 天 |
| log-rank | 统计量 10.3267，p=0.001311 |
| 产出工件 | `km.png` **72,801 B**、`km_plot.py` **1,659 B**（都落了 Artifact） |
| 工具调用（包内 toolSummary，12 行） | notebook_execute ×5、Bash ×2、write_artifact_file ×2、figure_review ×1、inspect_packages ×1、manage_packages ×1 |

两处**我这一侧的问题 / 产品边界**，都写在这里不自圆：

1. 我第一次把 `lung.csv` 放进了另一个工作区目录（`51c5fcce-…`），而本轮会话的工作区是
   `2d1da877-…`。模型没被提示弄混，自己 `find` 找到了，并在回答里明确说了「任务中提到的 lung.csv
   不在当前工作区」。代价是它生成的 `km_plot.py` 里 **CSV 路径写成了绝对路径**
   （`/tmp/ps-p22/storage/PureScience/workspaces/51c5fcce-…/lung.csv`）—— 换台机器这个脚本就复现不了。
   这属于「真实课题里模型写的代码」的可移植性，不是应用缺陷，但会直接影响下一步的复现。
2. 会话工作区在点「新建会话」之后才出现，与我在向导/项目页看到的工作区不是同一个；界面没有提示。

## S4 导出签名包 → 干净环境跑零依赖校验脚本

```
api.sessions.exportPackage({ mode: 'full', destinationPath: '/tmp/ps-p22/p22-real.science' })
→ ok: true, bytes: 83532, notes: ["reproduction-outputs-unavailable"]
→ previewPackage: accepted, counts { messages 10, citations 0, reviewFindings 1, verificationRecords 0, files 2 }
```

第三方侧：只拷 `scripts/verify-session-package.mjs`（20,954 B）+ 那个 `.science`，在仓库外、`env -i`
（只留 PATH/HOME，无任何项目环境变量、无 node_modules）里跑：

```
$ cd /tmp/ps-p22/verify && env -i HOME=$PWD PATH=/usr/bin:/bin /opt/homebrew/bin/node \
    verify-session-package.mjs p22-real.science --json
ok: true
checks: 8 项全 intact（conversation.json / environment.json / evidence/*.json ×3 / files/km_plot.py / files/km.png）
failing: []      unlisted: []
signature: { status: "valid", signer: { name: "totota" }, keyId: "9c8070ccb66afd60e681514e9bbc68da" }
toolSummary: { state: "read", rows: 12, unnamed: 0, perTool: 见上表 }
```

## S5 独立复算（不是在同一环境里再跑一遍）

把包里的 `files/km_plot.py` 解出来，在我自己的另一个解释器里跑（`~/.purescience/runtime/envs/default-python`，
不是应用那个 managed runtime）：

```
median male=270.000 female=426.000 p=0.00131116
```

三个数字与应用内读数、与模型自报**逐 位 相 等**。

图**没有**逐字节相同，原因已查明并记录，不算通过也不算回归：

```
recompute km.png 71957 B  sha256 5c66347014be7c8556b110d1f07202f5e3878d2981b1705ac22de5fd8bf21fbe
应用内  km.png 72801 B  sha256 60c272a2114da3835d8e571107bb264893df0e659b248489a6970701d6e12eac
```
`UserWarning: Glyph 38388 (\N{CJK UNIFIED IDEOGRAPH-95F4}) missing from font(s) DejaVu Sans`
—— 外部环境没有 CJK 字体，中文轴标签/标题的图元缺失。数值结论不受影响；要逐字节复现图，
得把字体也纳入环境清单（这是 P11/复现环境清单的一条真实缺口）。

## 结论与没做的

- S1 ✅、S2 ✅、S3 ✅（有读数，含两条自陈问题）、S4 ✅、S5 数值 ✅ / 图 ⚠️（字体缺口）。
- 还没做：「一键还原（R1）」在界面上的那一下，以及把整轮过程录成录像（P22 判据里写的「全程日志/录像归档」）。
- 打包版的这台机器上，`/tmp/ps-p22` 是验收沙箱，收尾删掉即可。
