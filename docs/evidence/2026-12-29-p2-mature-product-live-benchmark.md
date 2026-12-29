# P2 对标成熟产品 live 对照：项目列表 / 设置 / 确认弹窗（2026-12-29）

起点：`70755838b`。承接 `docs/evidence/2026-12-28-ui-deai-p1-p2.md`「P2 · 对标成熟产品」一栏的“未做 live 对照”，本轮用真窗口（Electron 1280×800，fake agent）、macOS 原生（System Events AX 树）、成熟 Web 端（真实浏览器 getBoundingClientRect / getComputedStyle）三条参照，对 3 条流程取量并逐条记差。**本轮只取证，不改源码**；结论按下表落成待办，是否实施由下一项决定。

## 采集方法

| 参照 | 手段 | 落盘 |
|---|---|---|
| 我方 | 临时 Playwright 探针（`e2e/zz-live-audit2.spec.ts`，取证后删除）在 1280×800 真窗口读 DOM 尺寸/字号/焦点；截图 | `docs/evidence/bench-logs/2026-12-29-bench-ours-{home,settings-extra,confirm}.json`；`assets/2026-12-29-bench-ours-{home,home-empty,settings,confirm}.png` |
| macOS 原生 | `osascript -l JavaScript` 走 System Events 导 AX 树（窗口位置/尺寸、行高、列宽、控件尺寸）；`display dialog` 出 NSAlert 量窗口/图标/按钮 | `bench-logs/2026-12-29-bench-native-{finder,settings}-ax.txt`；`assets/2026-12-29-bench-native-finder-list.png` |
| 成熟 Web 端 | chromium 真页：Grafana Play 仪表盘列表（页面内过滤列表形态）、Excalidraw 首选项弹出层与「清除画布」确认框（弹窗形态） | `assets/2026-12-29-bench-web-excalidraw-confirm.png`（其余为 DOM 读数，见正文） |

## 读数

### 1) 项目列表（Home）

| 量 | 我方 | Finder 列表视图（原生） | Grafana Play 仪表盘列表（Web） |
|---|---|---|---|
| 主区 | 1280×768（含头部工具条） | 窗口 1010×680 | 1280×800 视口 |
| 侧栏 | 无独立侧栏 | 137 宽（AXOutline 137×684，行高 32，分组头 19） | 左导航 320 宽 |
| 搜索入口 | 头部按钮 `Search sessions and artifacts… ⌘K` 288×36，**开全局搜索面板**（非列表内过滤） | 右上搜索按钮，全窗口搜索 | **页面内搜索输入** 886×28，`Search for dashboards and folders`，即时过滤列表 |
| 过滤/排序控件 | 无 | 列头即排序按钮（名称/修改日期/大小/种类，各自 28 高，可切换升降序） | tags / owner / starred 复选 + Sort 选择器 |
| 列表行 | 428×43，内容 `Alpha study · 0 sessions · now`（三块信息） | 20 行高（行距 20，文本 18 高），4 列（476/161/97/121） | 1206×36，名称 14px |
| 列标题/标题 | `Projects` H2 15px（h 20） | 列头 28 高 | `Dashboards` h1 24px |
| 空态 | `No projects yet. Create one to get started.` + `Recent sessions` 引导 | 状态栏 `3 items, 9.31 GB available` | —（有数据） |
| 工具栏 | 头部工具条 52 高（新建/搜索/主题） | AXToolbar 1010×52 | 顶栏存在 |
| 截图 | `assets/2026-12-29-bench-ours-home.png`、`…-ours-home-empty.png` | `assets/2026-12-29-bench-native-finder-list.png` | 未另存（DOM 读数） |

差异判读：
- 我方**缺列表内过滤/排序**（两个参照都有：Grafana 是页面内搜索 + 复选过滤 + 排序选择器；Finder 是列头排序 + 全窗口搜索）。头部 ⌘K 按钮只解决“全库搜索”，不解决“这一页里筛”。
- 行高 43 高于两个参照（Grafana 36 / Finder 20），但每行承载三段信息（名称/会话数/时间）＋整行可点，属信息密度选择，**不判为缺陷**。
- 信息层级（H2 15px）低于 Grafana（h1 24px）与原生大标题；属既有设计语言，不单列任务。

### 2) 设置

| 量 | 我方 | System Settings（原生） | Excalidraw 首选项（Web 弹出层） |
|---|---|---|---|
| 容器 | 模态对话框 960×736（x=160） | 窗口 740×833 | 二级面板 257×411（含左栏菜单 210×650） |
| 左侧导航 | 224 宽，23 项，**行高 28** | **232 宽**，行高 **32**（分组头 19） | 行高 32，标签 14px |
| 导航搜索 | 191×32 输入框，`Search settings…` | 212×28 搜索框 | 无（菜单项少） |
| 过滤实测 | 输入 `Runtimes` → 23 → **2** 可见项；清空回 23 | —（未触发） | — |
| 内容面板 | 686×1971（可滚） | 内容区 508 宽 | 411 高 |
| 面板标题 | 面板名在 56px 头部条内，**14px** semibold（h2）；内容区没有页面级标题；小节标题 `Active model` 17px/600，h 24 | 标题区 468×147：`通用` **26px** + 说明 15px | 有面板标题（`首选项`） |
| 设置行 | 行内控件高度约 32–36 | 468×48 | 32 |
| 保存语义 | 即时生效 | 即时生效 | 即时生效，无 Save/OK |
| 关闭行为 | Esc 关闭，焦点回 `Model settings` 触发按钮 | — | Esc 关闭菜单 |
| 截图 | `assets/2026-12-29-bench-ours-settings.png` | 未另存（AX 读数） | 未另存（DOM 读数） |

差异判读：
- **导航行高 28 < 原生 32**（也比 Excalidraw 32 矮）——命中密度可读性上偏低，属可量化差异 → 任务 **P2-BENCH-2**（导航项行高 28→32，需复跑 `typography-min-and-overflow` 门禁与 settings 面板 23 项全表）。
- **面板名只在 56px 头部条里以 14px 出现，内容区没有页面级标题**（首轮读数只量了面板节点，漏掉头部 h2，已按实机截图订正）——对照 System Settings 有 26px 标题+说明，导航宽 224 ≈ 原生 232 ✔、搜索过滤 ✔（读数 23→2→23）、Esc 还焦点 ✔ → 任务 **P2-BENCH-3**（内容区顶部加当前面板标题与一句说明；文案进 9 语种）。
- 形态差（对话框 vs 原生窗口/Web 弹出层）记 parity，不改。

### 3) 确认弹窗

| 量 | 我方（敏感路径 AlertDialog） | NSAlert（原生 `display dialog`） | Excalidraw 确认框（Web） |
|---|---|---|---|
| 面板 | **420×190**，圆角 **16px** | 窗口 **420×132** | 550×233，圆角 12px |
| 图标 | 无 | 左侧警示图标 66×66 | 无 |
| 标题 | `Open a sensitive location?` 18px/600 | 标题栏文本 18 | `清除画布` 20px/700（h 41） |
| 正文 | `".ssh" may contain credentials or secrets. Open this folder anyway?` 14px | 正文 302×18 | `这将会清除整个画布。您是否要继续?` 14px |
| 按钮 | `Cancel` 75×36 白底+1px rgba(60,60,67,.16)；`Open anyway` 119×36 主蓝 rgb(63,92,240) | 82×26（Cancel 左、默认 右） | 79×48（取消白描边 / 确定红底 rgb(219,105,101)） |
| 初始焦点 | **Cancel** | 默认右键（非取消） | — |
| 遮罩 | 有（alertdialog） | 系统模态 | rgba(12,12,14,.35) |
| Esc | 关闭且不导航 | 取消 | 关闭 |
| 截图 | `assets/2026-12-29-bench-ours-confirm.png` | —（文本读数） | `assets/2026-12-29-bench-web-excalidraw-confirm.png` |

差异判读：
- 宽度 420 与 NSAlert 一致 ✔；按钮次序（取消左、动作右）与原生一致 ✔；**初始焦点落在 Cancel**（比 NSAlert 的默认动作更稳）✔；主按钮为品牌蓝而非危险红，但动作文案具体（`Open anyway`），优于 Excalidraw 的通用“确定” ✔。
- 差异：**无警示图标**（原生有 66×66）；按钮高 36 低于 Web 触控档 48（桌面鼠标场景 36 可接受，macOS 原生仅 26）。原记 parity 备选 → **已做（P2-BENCH-4）**：40×40 琥珀警示徽标 + 动作按钮 40px（`docs/evidence/2026-12-29-p2-bench-4-sensitive-confirm-icon-buttons.md`）。

## 立/不立任务汇总

| 编号 | 流程 | 差异 | 判定 |
|---|---|---|---|
| P2-BENCH-1 | 项目列表 | 无列表内过滤/排序（参照均有） | 立：Home 项目列表加局部过滤 + 排序（或在 ⌘K 之外提供页内过滤）　**已做同轮**：`2026-12-29-p2-bench-1-home-project-filter-sort.md` |
| P2-BENCH-2 | 设置 | 导航行高 28 < 原生/参照 32 | 立：28→32（带门禁复跑）　**已做同轮**：`2026-12-29-p2-bench-2-settings-nav-row-height.md` |
| P2-BENCH-3 | 设置 | 面板标题只在头部条 14px，内容区无页面级标题（6 个面板自带头部卡片） | 立：内容区页面级标题（22px 吸顶）+ 头部条改应用级标题 + 5 个面板去掉重复标题　**已做同轮**：`2026-12-29-p2-bench-3-settings-page-title.md` |
| P2-BENCH-4 | 确认弹窗 | 无警示图标、按钮高 36 | 立：40px 警示徽标 + 动作按钮 36→40（`size="lg"` 档）　**已做同轮**：`2026-12-29-p2-bench-4-sensitive-confirm-icon-buttons.md` |

## 本轮附带

- `e2e/certification/local-file-browser-sensitive-confirm.spec.ts`：补 2 行等待（等地址栏值落定为 home、等 `Directory contents` listbox 可见再输入临时目录），治“挂载期 home 列表尚未返回 → 回车后被回写地址”竞态。改后真窗口连跑 2 次通过（`1 passed (11.2s)`、`1 passed (11.3s)`，日志 `bench-logs/2026-12-29-bench-local-confirm-rerun.txt`）。
- 临时探针 `e2e/zz-live-audit2.spec.ts` 已删，不入库。

## 边界

- Web 端两个参照取的是“无中文界面之外的深链路”单点读数（每参照各 1–2 个面板），不构成全站审计。
- 原生读数受本机语言（简体中文）影响，标签文本为中文；尺寸值与语言无关。
- 我方只测浅色主题 + 英文界面；其余 8 语种由翻译完整性测试覆盖（见 `2026-12-29-i18n-punctuation-7-langs.md`）。
- 三条流程的差异只在**可量化项**上判读（尺寸/字号/行高/控件有无/交互行为），不对视觉风格投票。

## 已落盘证据

| 类型 | 路径 |
|---|---|
| 截图 6 张 | `assets/2026-12-29-bench-ours-{home,home-empty,settings,confirm}.png`、`assets/2026-12-29-bench-native-finder-list.png`、`assets/2026-12-29-bench-web-excalidraw-confirm.png` |
| AX 树 | `bench-logs/2026-12-29-bench-native-finder-ax.txt`、`bench-logs/2026-12-29-bench-native-settings-ax.txt` |
| DOM 读数 | `bench-logs/2026-12-29-bench-ours-home.json`、`…-ours-settings-extra.json`、`…-ours-confirm.json` |
| 强化复跑 | `bench-logs/2026-12-29-bench-local-confirm-rerun.txt` |
