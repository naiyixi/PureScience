# 能力台账 markdown 的三张表与清单对不上：重复行、错节行、标题计数（2026-12-16）

## 一 缺陷（`origin/main` 上就有，不是本轮引入）

`docs/capability-ledger.json`（机器可读）与 `docs/capability-ledger.md`（人读）本应逐格一致。
本轮进轮时 `origin/main = 8a24066d2`，两份文件对不上的地方：

| 位置 | 实际内容 | 应然（以 `.json` 为准） |
| --- | --- | --- |
| `## 2. 已验收（23）` | 23 行，其中 `N35 ⚠️`、`N36 ⚠️` 是部分；缺 `N7`、`N29` | 23 条 verified，不含 N35/N36，含 N7/N29 |
| `## 3. 部分（10）` | 7 行：N6/N8/N10/N16/N22 + `N7 ✅` + `N13 ✅`（N13 与 §2 重复） | 10 条 partial：N6/N8/N10/N16/N22/N24/N25/N28/N35/N36 |
| `## 4. 未做（4）` | 标题写 4，实际 3 条 ❌ + 混入 `N24 ⚠️`/`N25 ⚠️`/`N28 ⚠️`/`N29 ✅`；另有一行断掉的表格行（`N25` 的「K8s 卡在…」续行被拆出一个以 `\|` 开头的孤立行） | 标题写 3，只有 N30/N31/N32 三条 ❌ |
| §5 第 2 条 | 仍写「N7 的 ⚠️ 是缺真 key 的一次请求」 | N7 在 `.json` 与 §2 都是 ✅（真 DeepSeek 真窗口两轮） |

合计：`.json` 写 `verified 23 / partial 10 / missing 3`，md 的三张表里「每条只出现一次」不成立
（N13 出现两次；N7/N29/N35/N36/N24/N25/N28 七行不在自己那一节）。

## 二 守卫为什么没拦住

`scripts/ci/capability-ledger.test.ts` 的 `(markdown) lists every id with the same status symbol`：

- 用 `Map<id, symbol>` 收行 —— 重复行被后面那行覆盖，N13 在 §3 的重复行永远看不见；
- 只比对符号，不比对**行在哪一节**，所以 verified 行坐在 §3、partial 行坐在 §4 都合法；
- 从不检查三个小节标题里的数字（`（23）/（10）/（3）`）。

## 三 修法

1. `docs/capability-ledger.md`：按 `.json` 重建 §2 / §3 / §4。
   - 已在本节的 21 条 verified 与 5 条 partial 原文保留；
   - 挪节的 7 行（N7/N29 进 §2；N24/N25/N28/N35/N36 进 §3）按 `.json` 的 `title` / `gap` /
     `evidence`（`path:` 去掉前缀、加反引号）重写，保证与 `.json` 同源；`N24`/`N25`/`N28` 用 `.json`
     里较新的 gap 文本（含 2026-12-09 复测读数与 3.2.0 复核块耦合说明）；
   - §4 标题 `未做（4）` → `未做（3）`；N25 的断行并入 N25 行（由 `.json` gap 重写），孤立行删除；
   - §5 第 2 条改成 N7 ✅ 的事实与边界。
2. `scripts/ci/capability-ledger.test.ts`：把那条 md 用例加强为 ——
   - 重复行即红（`duplicates` 必须为空）；
   - 每行所在小节（按 `## 2. 已验收` / `## 3. 部分` / `## 4. 未做` 标题判定）必须等于该项 status；
   - 三个小节标题括号里的数字必须等于 `.json` 的 `counts`。

## 四 读数（本机现取，隔离树 `/tmp/ps-exec-1212`，改前后同一棵树）

| 环 | 改前 | 改后 |
| --- | --- | --- |
| md 三节行数 | §2 23（含 2 ⚠️）/ §3 7（含 2 重复 ✅）/ §4 7 行 + 1 孤立行 | §2 23 ✅ / §3 10 ⚠️ / §4 3 ❌ |
| `vitest scripts/ci/capability-ledger.test.ts scripts/ci/known-limitations.test.ts` | — | **2 files / 28 passed** |
| 变异：把 md 换回改前那版跑新用例 | — | **1 failed**（`duplicates` = `['N13']`，第一个断言就红） |
| `typecheck:node` / `typecheck:web` | — | **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| `eslint --no-cache scripts/ci/capability-ledger.test.ts` | — | **0 error / 0 warning** |

## 五 边界

1. **没改 N31 的状态**：`.json` 仍是 `missing`、§4 仍有 N31 行。N31 翻转要跟已知限制复核块同笔
   （见 `fix(ledger)` 那一笔的说明），v3.2.1 的复核块已随 `239021bef` 落盘且把 N31 写成「未变」，
   改它需要动 CHANGELOG v3.2.1 块与 `known-limitations.*` 两份文件 —— 不在本轮（docs 结构性修复）范围。
2. **只修台账文档与守卫**，没改 `.json` 的任何状态、计数或证据指针。
3. 挪节行按 `.json` 重写时，原 md 行里的一些叙述细节（如 N25 的「docker/kind/minikube/kubectl 全无」）
   改以 `.json` gap 为准；该细节已保留在 `docs/evidence/2026-12-08-p16-ray-wired.md`。
4. **25 + 1 笔仍在隔离树未推**（`cron_mode: deny` 拦 `git push main`）。
