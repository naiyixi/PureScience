# 2026-12-31 S4：英文残留 + 机翻/开发者腔文案清零 + CI 静态守卫

## 1. 计划列出的 7 项（已全部修复）

| 位置 | 修前 | 修后 |
| --- | --- | --- |
| `components/ThemeControls.tsx` | `THEME_OPTIONS` 硬编码 `System / Light / Dark` 与三段描述，中文窗口照出英文 | 改走字典：`settings.system`（沿用）+ 新 `settings.themeLight/themeDark/themeSystemDesc/themeLightDesc/themeDarkDesc`；单测 `ThemeControls.render.test.tsx` 在 `zh` 下断言 aria-label 与文本为「系统 / 浅色 / 深色」 |
| `components/DataRootWarning.tsx` | 14 行硬编码英文句 | `settings.dataRootWarning` |
| 命令行 PATH 提示（`src/main/cli-install/launcher.ts`） | `Add /Users/…/.local/bin to your PATH to use "purescience".`（main 拼好的英文，渲染端原样打印） | `CliLauncherStatus` 增加 `pathHintKind`（`added｜add｜add-profile`）与 `binDir`；渲染端按语言出句 `settings.cliPathAdded / cliPathAdd / cliPathAddProfile`（`{dir}` 占位）；单测断言 `pathHintKind:'add'` 时中文输出、且不泄漏英文原文 |
| `zh.ts` `settings.routineTicks` | `'次运行'`，拼出 `次运行: 3 (3 ✕)` | 改占位句 `已运行 {runs} 次`，新 `settings.routineTicksMissed` = `已运行 {runs} 次（错过 {missed} 次）`；RoutinePanel 用 `t(key, {runs, missed})` |
| `zh.ts` `settings.endpointsEmptyHint` / `settings.endpointsDesc` | 暴露内部工具名 `endpoint_register`；正文夹杂 `start 保持锁定` | `点击上方「新建」添加一个，或在对话中让助手帮你配置。`；`…首次注册的脚本需要你批准，批准前不会启动服务。` |
| `zh.ts` `settings.themeHint` | `Dock 图标跟随已解析的主题。` | `Dock 图标会随浅色或深色模式自动切换。` |
| 外观页 `settings.appearanceDesc` / `settings.languageDescription` | `你的选择会在此设备上被记住。` / `未翻译的字符串会回退为英文。` | 两处均删去该句（EN 同步删） |
| 许可页 `settings.licensingDesc` / `settings.useIntentDesc` | `声明你使用受限许可技能的目的。` / `限制非商业用途的技能在商业模式下加载前需要确认。` | `设置技能许可使用范围。` / `仅限非商业用途的技能在商业模式下加载前会提示确认。` |

以上 8 个改值键 + 10 个新增键已同步到全部 9 个字典（`prettier --check src/renderer/src/i18n/*.ts` 通过；`npx vitest run src/renderer/src/i18n` 63 passed）。

## 2. 新守卫发现的问题比计划大：66 处硬编码英文（30 个文件）

`scripts/check-ui-copy-guard.mjs`（用 TypeScript 解析器遍历 `JsxText`，而非正则；正则会命中注释与代码——实测 316 条干扰）首跑报 **66 处**

```
✗ UI copy guard: 66 finding(s) — route copy through t() / fix zh.ts:
  src/renderer/src/components/DataRootMissingDialog.tsx:91  can't be found. It may have been deleted, or it's on a drive …
  src/renderer/src/pages/onboarding/LocationStep.tsx:183  . PureScience will restart to set this up.
  src/renderer/src/pages/settings/SpecialistEditor.tsx:1075  Skills start empty and must be added. …
  …（30 个文件）
```

其中三类坏型：
1. **整句硬编码**（如 `SpecialistsPanel` 删除确认、`SessionReviewerPanel` 过期提示、`SessionPlanSurfaces` 四条提示）。
2. **「i18n 键名 + 硬编码英文尾巴」拼接**：`onboarding.dataWillBeStoredIn`（`Your data will be stored in ` + 英文尾句）、`onboarding.keychainUnavailable`、`onboarding.signInBrowserClaude`、`settings.specialistCapabilitiesHint`、`settings.agentNoNativeAutoMode` —— 中文窗口渲染成「你的数据将存储在 /x. PureScience will restart…」。已把每句合并成**一条带 `{path}`/`{name}` 占位符的完整键**（改 EN/ZH，其余 7 语由并行翻译替换）。
3. **键值已是完整句、JSX 又追了英文尾巴**（重复渲染）：`settings.useAllMainAgentSkills`、`settings.builtinSkillsSelectedDefault`、`settings.onlyCheckedSkillsBundled` —— 只删 JSX 尾巴，不动字典。

清理结果：**66 → 0**，仅余 `ws.planAutoContinue` 里的 `update_step_status`（是写给 agent 的指令里必须点名的真实工具名，已加入守卫的 `ZH_ALLOWED_TOOL_NAMES` 白名单，附注释说明为何不改文案）。

改动面：`components/`（DataRootMissingDialog、LegacyDataMoveDialog、AgentMarkdown）、`pages/onboarding/`（LocationStep ×3、ProviderStep ×2、OnboardingWizard）、`pages/settings/`（ActiveModelSelect、AgentPanel、ClaudeIsolatedSignInModal、ComputeAddForm ×3、ComputeHostDetail、ComputePanel、ProviderForm ×4、RuntimesPanel、SettingsPage、SkillImportView、SpecialistEditor ×7、SpecialistsPanel ×6、StoragePanel）、`pages/workspace/`（ArtifactProvenancePanel ×5、ComposerAgentControlsMenu、ConversationPanel、EditMessageConfirmDialog、FoldTimelinePanel、PermissionApprovalControls、ReportErrorDialog ×2、SessionNotebookDialog、SessionReviewerPanel、SpecialistDeleteDetail、MoleculePreview、PdfPreview、SessionPlanSurfaces ×4）。

- 新增 52 个键 + 改值 14 个键（`onboarding.dataWillBeStoredIn/keychainUnavailable/signInBrowserClaude`、`settings.specialistCapabilitiesHint/agentNoNativeAutoMode/setupTokenGuide`、`ws.privacyStatement` 补句号等），退役 1 个键 `dataRoot.yourDataFolder`（已从 9 个字典删除）。
- EN 新值与被删英文原文逐字一致（多出的空格按渲染结果对齐），所以多数既有 EN render 断言零改动通过。
- 单复数拆分：`ws.editPromptBranchOne/Many`、`ws.planPhasesIntroOne/Many`。

## 3. 守卫接入与「能抓出注入」实测

`scripts/pre-push-checks.sh` 新增第 8 段（原第 8 段 lint 顺延为第 9 段）：

```
say "界面文案守卫（硬编码英文 JSX / zh 禁用词）"
if node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON scripts/check-ui-copy-guard.mjs …
```

注入实测（2026-12-31 深夜，真机）：

| 注入 | 守卫输出 | 退出 |
| --- | --- | --- |
| 临时文件 `UiCopyGuardProbe.tsx` 含 `<div>This sentence is hardcoded English copy</div>` | `✗ UI copy guard: 1 finding(s)` + `UiCopyGuardProbe.tsx:2  This sentence is hardcoded English copy` | 1 |
| 把 `zh.ts` 的 `settings.themeSystemDesc` 临时改成 `'未翻译的字符串会回退为英文'` | `✗ UI copy guard: 1 finding(s)` + `zh.ts:5133  forbidden phrase "未翻译的字符串"` | 1 |
| 两处还原 | `✓ UI copy guard: 0 hardcoded English JSX sentences, 0 forbidden zh phrases` | 0 |

## 4. 测试与门禁

- `npx vitest run src/renderer/src/components src/renderer/src/pages/settings src/renderer/src/pages/onboarding` → **153 files / 1473 passed / 1 skipped**。
- `npx vitest run src/renderer/src/i18n` → 见下方「收口记录」。
- `npx tsc --noEmit -p tsconfig.web.json --composite false` 干净。
- `npx eslint --no-cache` 改动文件：见收口记录。

## 5. 真窗口中文巡检（新 e2e 用例）

`e2e/certification/s4-zh-copy-sweep.spec.ts`：`completeOnboarding` → `configureFakeAgent` → 切到 `zh`、
刷新 → 打开设置，逐个点 23 个导航项，取 `[data-slot="settings-content-scroll"]` 的 `innerText`，用
「≥4 个连续 ASCII 单词」正则找英文句（产品名/路径/命令行按白名单剔除；技能与连接器两个目录数据面板不计，
其中描述来自技能清单与连接器注册表；`© 2026 ZEROLINK. All rights reserved.` 为法定版权行）。

- **改前**（同一走查）：通用面板命中 `System / Light / Dark`、数据目录警告、CLI PATH 提示；模型面板命中
  `Default / Low / Medium / High / XHigh / Max`（4 处）。
- **首轮修完后**：模型面板仍报 3 处 `Low / Medium / High / XHigh / Max` —— 来源是 `ScenarioModelSelect` 与
  `ComposerModelPicker` 直接渲染 `shared/reasoning-effort.ts` 的英文 label。新增
  `src/renderer/src/pages/settings/effort-labels.ts`（`effortLevelLabel` / `effortPresetLabel`），
  `ReasoningEffortSelect` / `ProviderForm` / `ScenarioModelSelect` / `ComposerModelPicker` 四处改用字典
  （新键 `settings.effortDefault/None/Minimal/Low/Medium/High/XHigh/Max/Ultra`，九语齐）。
- **终轮**：`[s4] panels=23 findings=0 {}` → 1 passed；截图存 `docs/evidence/2026-12-31-s4-zh-general.png`
  （中文界面，仅剩品牌名与版权行）。

## 6. 收口记录（2026-01-01 00:40 CST）

| 门禁 | 结果 |
| --- | --- |
| `npx vitest run src/renderer/src/i18n` | 6 files / **63 passed** |
| `npx vitest run src/renderer/src/components src/renderer/src/pages/settings src/renderer/src/pages/onboarding` | 153 files / **1473 passed / 1 skipped** |
| `npx vitest run src/renderer/src/pages/workspace …`（连同上面一起） | 339 files / **3454 passed / 1 skipped** |
| `npx vitest run src/renderer/src/pages/settings`（加 effort 标签改动后复跑） | 79 files / **819 passed / 1 skipped** |
| `npx vitest run ScenarioModelSelect / ComposerModelPicker / ReasoningEffortSelect` | 2 files / **34 passed** |
| `npx tsc --noEmit -p tsconfig.web.json --composite false` | 0 错误 |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` | 0 错误 |
| `npx eslint --no-cache <本次改动文件>`（含守卫脚本） | 0 errors / 0 warnings |
| `node scripts/check-ui-copy-guard.mjs` | `✓ 0 hardcoded English JSX sentences, 0 forbidden zh phrases` |
| `node scripts/i18n-coverage.mjs` | en/zh 100%；其余语种 99.8%（10/9 个缺键为既有 pending 登记，不是本次引入） |
| `npx playwright test e2e/certification/s4-zh-copy-sweep.spec.ts` | 1 passed（`panels=23 findings=0`） |
| 守卫注入实测 | 2 条注入各自命中并报行号，还原后归零（见 §3） |

**未闭环**：`settings-general-ci-darwin.png` 视觉基线刷新。`Visual baseline (macOS)` 两次 dispatch
（52994353324、52997306640）都在 15 分钟后以 `cancelled`、`steps: []` 结束 —— macos-26 runner 抢不到机器
（已知现象），不是脚本/产品失败。需等 runner 有空再 dispatch 并提交 `visual-baselines-darwin` 产物。
