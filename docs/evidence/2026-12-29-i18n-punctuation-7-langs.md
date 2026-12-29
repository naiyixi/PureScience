# 另外 7 个语种词典标点收口（`·` / `—`）+ zh 残留（2026-12-29）

起点：`2da1cb6f3`。承接 `docs/evidence/2026-12-28-ui-deai-p0-typography-radius-badge-punctuation.md`「未做」第 2 条：P0 只清了 `en.ts` / `zh.ts`，`de/es/fr/ja/ko/ru/zh-Hant` 未动；同时用 AST 复核发现 zh 仍有 5 处 `—`、4 处 `·` 残留（P0 的行级替换漏掉了多行 key/值换行的条目，如 `roCrate.profiles.*`）。本轮一并清掉。

## 做法

用 TypeScript AST 遍历 8 份词典（原 P0 行级正则漏改了「key 换行、值在下一行」的条目），只改**字符串字面量值**、不动属性名与注释；规则按语言的标点习惯分档（与 en/zh 的口径对齐：把 `—` 拆成逗号/冒号、`·` 拆成逗号/顿号，删掉行首缀标点）：

| 形态 | de / es / fr / ru / ko | ja | zh-Hant / zh |
|---|---|---|---|
| `' —— '`（带空格双破折号） | `': '` | `'：'` | `'：'` |
| `'——'`（无空格） | `': '` | `'：'` | `'：'` |
| `' — '`（句内） | `', '` | `'、'` | `'，'` |
| `' —'`（句尾/连接下一键） | `':'` | `'：'` | `'：'` |
| 行首 `'— '` / `'— '` 片段 | 去掉前缀 | 去掉前缀 | 去掉前缀 |
| 其余句内 `'— '` | `', '` | `'、'` | `'，'` |
| `' · '` / `'· '` / 无空格 `'·'` | `', '` / 去掉 / `', '` | `'、'` | `'，'` |

人工复核修正 3 处机器替换的边角：`ko settings.cliOpenUrlHint` 行首 `' — '` 应直接去前缀（不能变成逗号，对照 en 同位）；`ru` 两处变成 `,,` 的重复逗号；`translation-quality.test.ts` 保留英文白名单把 `'uvx — Python (uv)'` 更新为 `'uvx, Python (uv)'`，并登记 ko 的数值刻度示例 `'0.01, 0.1, 1, 10'`（与 en 拼写相同，非漏翻）。

## 量

| 词典 | 改写值数 | 改后值内 `—` | 改后值内 `·` |
|---|---|---|---|
| de | 250 | 0 | 0 |
| es | 164 | 0 | 0 |
| fr | 260 | 0 | 0 |
| ja | 198 | 0 | 0 |
| ko | 226 | 0 | 0 |
| ru | 312 | 0 | 0 |
| zh-Hant | 236 | 0 | 0 |
| zh | 9 | 0 | 0 |
| en（复核） | 0 | 0 | 0 |

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/renderer/src/i18n` | 6 files / **63 passed**（9 语种齐译、保留英文白名单） |
| `npx vitest run src/renderer` | 438 files / **4721 passed / 1 skipped** |
| `npx eslint`（8 词典 + 翻译门禁测试） | 0 problems |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e` | `BUILD_RC=0` |
| `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:web` | `RC=0` |
| 真窗口一次性探针（7 语种 × Settings 23 面板，1280×800，Electron 真机） | 18/23 面板全 0 命中；命中仅在 Runtimes（`就緒 · 3.14.9` 等组件拼接 ` · `）、Connectors/Skills/Specialists（硬编码中文描述里的 `——`）、Model（provider 显示名 `e2e-model· …`）——均属 P0 明示「不动的硬编码组件字面量」而非词典；日志 `docs/evidence/bench-logs/localized-punctuation-probe-2026-12-29.txt`（其中 3 处运行时名已按品牌门禁改写为中性 `OpenSci`，其余不动） |

## 边界

- 只动词典值；组件内硬编码的 ` · ` / `——`（Runtimes 状态行、连接器/技能/专才描述、模型显示名等）按 P0 既有决定保留，本轮未改。
- 部分非 CJK 译文里仍有全角括号包占位符（如 de `Duplikat erkannt（{n}）`），不属于 `·`/`—` 条目，未在本轮扩面。
- 标点替换是机械规则 + 人工抽检；语义未逐句重译（原文语义未变，仅分隔符与从句连接符变化）。
- 真窗口探针为一次性 script（已删），未做成常驻门禁：命中项含上一条列出的硬编码字面量，做成零容忍门禁会误红。
