# 稳定版发布页记的是分支名，不是提交 —— 三次线上读数与一次受控探测（2026-12-07）

## 一 缺口

`release.yml` 的 publish 作业把资产挂上 Release 页时，从不给 `target_commitish`。GitHub 的默认值
是**仓库默认分支**，于是页面上记录的「这次发布来自哪里」是 `main` —— 一个会移动的名字。

线上现取（`gh release view <tag> --json targetCommitish`，2026-12-07 20:5x CST）：

| 页面 | `target_commitish` | 标签指向的提交（`git ls-remote refs/tags/<tag>^{}`） |
| --- | --- | --- |
| `v3.0.0` | `main` | `c1dade3029dcfe5addf8458c3658923c592eefa9` |
| `v3.1.1` | `main` | `0f77bf704e4ac091508258d431ad9a9d88f8b575`（标签对象 `fbf0d79e9`） |
| `nightly`（对照） | `dce48aa43a44f106a988104e419cd7a18b7a6fe0` | 同一提交 |

两版稳定版都写 `main`，而它们的标签是两个不同提交 ⇒ **这个字段当前不能回答「发布了什么」**。
同一条夜间车道在 §三百八十九 之后已经写的是提交（上表第三行），差距不在 API，在本工作流没给值。

后果是具体的：`RELEASE-CERTIFICATION.json` 里有 `sourceSha`，发布页正文里也写版本自己的来源，但
读 API 的人（或任何事后审计脚本）拿到的是 `main`。分支一旦前进，这个读数就与发布物无关，且与 receipt
无法逐字符对照。

## 二 受控探测：给值会不会被存下来

在写入任何工作流之前，先量清楚 API 的行为 —— 用三个**草稿** Release（不触发任何车道，不匹配 `v*`），
每个都在同一个脚本里删掉：

| 探测 | 形状 | 创建回执里的 `target_commitish` |
| --- | --- | --- |
| 1 | 标签**已存在**（临时标签指向 `v3.0.0` 的提交），发布时给 `target_commitish=c1dade302…` | `c1dade3029dcfe5addf8458c3658923c592eefa9` |
| 2 | 标签**不存在**（由发布自己创建），给同一个提交 | `c1dade3029dcfe5addf8458c3658923c592eefa9` |
| 3 | 标签不存在，**不给**值（复现今天的形状） | `main` |

⇒ 两种路径都会把给的值原样存下来；不给就落默认分支。所以「解析出提交再交给 action」是有效的，
而且**回读门可以判红**：值是我们给的，不是 GitHub 的默认值在变。

收尾：三个草稿 Release（`472295291` / `472295354` / `472295451`）按 id 删除，临时标签一并删；
删后现查 `releases?draft=true` = **0 条**、`git/refs/tags` 里无 `probe-` 前缀引用。

## 三 修法

| 文件 | 改动 |
| --- | --- |
| `scripts/ci/release-record-commit.mjs`（新） | `resolve`：`/commits/{tag}` 解析标签（该端点会把附注标签解到提交，`/git/refs/tags/{tag}` 只会给标签对象的 sha）；标签不存在则回落到「本次构建的提交」。`verify`：回读发布页与标签提交，逐字比较，分支名单独具名。 |
| `.github/workflows/release.yml` | 上传前新增 `Resolve the commit the release must name`（`id: release-commit`）；上传 action 加 `target_commitish: ${{ steps.release-commit.outputs.sha }}`；作业**末尾**新增 `The release record must name the tag's commit, not a branch`（`if: always()`），在正文与签名披露都写完之后判。 |

为什么回读门放在作业末尾：先让页面完整（正文、mac 签名披露、两条下游车道的 dispatch 都已完成），
再判记录。判红时资产已经发出，作业红只表示**记录不对**，不会撤掉任何东西；不重跑单个 job 的纪律
因此不被触发。

## 四 本机现取读数

| 项 | 读数 |
| --- | --- |
| `resolve --tag v3.1.1 --head d5a97e6b…` | `release record: v3.1.1 resolves to 0f77bf704e4ac091508258d431ad9a9d88f8b575`，`sha=0f77bf704e4ac091508258d431ad9a9d88f8b575 (tag)`，EXIT=0 |
| `verify --tag v3.1.1`（**修复前的线上页**） | `target_commitish=main tag commit=0f77bf704e…` → `::error::the release records the ref "main", not a commit — a branch moves and cannot say what shipped (the tag points at 0f77bf704e…)`，**EXIT=1** |
| `vitest run scripts/ci/release-record-commit.test.ts scripts/ci/release-workflow.test.ts` | 2 files / **18 passed**（脚本 13 例、工作流 5 例，其中 2 例本轮新增） |
| `vitest run scripts/ci` | 30 files / **354 passed** |
| 变异 ①：`target_commitish` 改回字面量 `main` | 工作流用例 **1 failed / 4 passed**；还原后 5 passed |
| 变异 ②：`judgeReleaseRecord` 恒返回 ok | 脚本用例 **5 failed / 8 passed**；还原后 13 passed |
| `eslint --no-cache`（三个改动文件） | 0 error / 0 warning |
| 双 typecheck（node / web） | 见本轮汇报（`NODE_OPTIONS=--max-old-space-size=8192`） |

## 五 边界（具名）

1. **工作流两步都还没有 CI 读数**：`release.yml` 只在 `v*` tag 或带 `release_tag` 的 dispatch 上跑，
   下一版稳定发布是第一趟。判据是日志 `release record: v3.1.2 resolves to <sha>` 与
   `release record: the record names the tag's commit <sha>` 两行。
2. **判红发生在资产已发出之后**：门不阻止发布，只阻止「发布记录错了还算成功」。这是有意的 —— 页面与
   资产是用户拿得到的东西，回滚它们比标红一条作业更坏。
3. **手工 dispatch 带 `release_tag` 到旧标签**：解析取的是**该标签自己的提交**，不是 dispatch 时分支的
   HEAD；所以补传旧版资产不会把记录改成新提交。这条由 `resolve` 的分支顺序保证，但工作流上没有读数。
4. 探测只用了草稿 Release（`draft=true`），没有真发布过任何页面；「已发布页面在 PATCH 后的字段形状」
   不在本轮读数内 —— 本轮不 PATCH 任何现有页面。
5. 夜间车道（§三百八十九）与稳定版是两条不同的写入路径；本轮只补稳定版，nightly 的读法不变。
