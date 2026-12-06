# Nightly 发布不再「先删后建」——失败时旧页必须还在

日期：2026-12-07（执行器）
相关提交：见本节末（`scripts/ci/nightly-release.mjs` + `nightly.yml` + 两处用例）

## 1 事故读数（现取，`gh api .../actions/jobs/<id>/logs`）

`Nightly` run **47666194124**（head `f5887a7e9`，2026-12-06T15:19Z）：`build / Verify` success，
四个平台构建 success，**`publish` failure**（job **146171699560**）。逐字：

```
2026-12-06T17:14:30 ##[group]Run gh release delete nightly --cleanup-tag --yes || true
2026-12-06T17:14:31 ##[group]Run softprops/action-gh-release@3d0d9888…
2026-12-06T17:14:44 👩‍🏭 Creating new GitHub release for tag nightly using commit "f5887a7e…"...
2026-12-06T17:14:44 ⚠️ GitHub release failed with status: 403
2026-12-06T17:14:44 Resource not accessible by integration - …/rest/releases/releases#create-a-release
2026-12-06T17:14:44 Skip retry — your GitHub token/PAT does not have the required permission to create a release
2026-12-06T17:14:48 gh: Not Found (HTTP 404)     ← 门禁步骤读 /releases/tags/nightly
2026-12-06T17:14:48 error: Command failed: gh api repos/naiyixi/PureScience/releases/tags/nightly
```

同一条工作流的下一趟（run **47673272370**，head `6c1b66656`，70 分钟后，`nightly.yml` 逐字相同）`publish` **success**。
因此这**不是代码差异**，而是「创建这一步可能被拒」——而删除先发生，于是被拒时代价是**整页消失**。

**定因（2026-12-07 受控对比，推翻本节初稿的「未定因」）**：同一 job `146246877187`（run `47691641685`，同一个
token），日志逐行：

```
21:05:50  nightly release: nightly already exists — left untouched        ← ensure 正常
21:05:51  ⚠️ Unexpected error fetching GitHub release for tag refs/heads/main:
          HttpError: Resource not accessible by integration - …#update-a-release
21:07:05  nightly release: 10 expected asset(s), 8 stale to drop           ← finalize 读回执
21:07:06  nightly release: nightly → 6dcb17219…                           ← PATCH /git/refs/tags/nightly 成功
21:07:07  nightly release: notes name the commit the tag now points at     ← gh release edit 成功
21:07:08–21:07:10  8 条 dropped …                                         ← DELETE asset 成功
```

⇒ 被拒的那次请求**不是**「创建一个 release」，也不是 token 缺 `contents: write`：它自己写的是
`fetching GitHub release for tag refs/heads/main`，即 action 没拿到 tag，就把 `github.ref`（`refs/heads/main`）
当成 tag 去查/去更新，于是落在一条不存在的 release 上被拒。同一 token 76 秒后对同一条 release 的 PATCH/DELETE 全部成功。
所以修法有两处：`target_commitish: ${{ github.sha }}` 必须留给 action（否则它一定按 `refs/heads/main` 找页），
以及页的破坏性操作仍然只发生在 `finalize`（见 §2）。

## 2 改动（顺序即安全边界）

`publish` job 的步骤顺序变为：

| # | 步骤 | 失败时的结果 |
| --- | --- | --- |
| 1 | `Ensure the nightly release exists`（`nightly-release.mjs ensure`） | 页不存在才创建；创建失败按 2s/4s/8s/16s 退避重试 5 次，仍失败则具名报错。**从不删除** |
| 2 | `Publish nightly pre-release`（softprops，`continue-on-error: true`） | 上传是尽力而为；旧页的资产还在 |
| 3 | `Verify every published asset against its receipt`（`if: always()`） | 门禁：按回执核名/大小/sha256，缺的从同目录有界重传；仍缺则按名红 |
| 4 | `Move the nightly tag and drop stale assets`（`nightly-release.mjs finalize`，默认 `success()`） | **只有门禁过了才动页**：移 tag → 写正文 → 删上一版资产。前两步任何一步失败，这一步不跑，旧 tag/正文/安装包原样保留 |

两点设计取舍，写进代码注释也写在这里：

1. **正文只有一个写者**。原先 softprops 的 `body`（带 `${{ github.sha }}`）会在**上传之前**把页改成新提交，
   而资产可能还是旧的；现在 `body` 从 action 参数里删掉，正文由 `nightly-release.mjs` 在 `ensure`（创建时）与
   `finalize`（成功后）写入。`target_commitish` 则**必须留给 action**（见 §1 的定因：没有它，action 按
   `refs/heads/main` 找页），它只决定「找哪条 release」，不改正文，所以不会造成第二个正文写者。
2. **滚动页必须剪枝**。文件名逐提交带 `g<sha>`（如 `…-nightly.g6c1b666-mac-arm64.dmg`），「原地更新」若不清旧资产
   会让页面每次 push 涨 9 个包。`finalize` 以新回执为准，删掉回执没点名的资产；顺序是**先移 tag/写正文、后删旧包**
   ——剪枝失败只留下重复件（无害），反过来则会留下「页指向新提交、包却是旧的」。

## 3 读数（本机现取，树 `6c1b66656` + 本轮改动）

| 项 | 读数 |
| --- | --- |
| `scripts/ci/nightly-release.test.ts` + `nightly-workflow.test.ts` + `ci-integrity-workflow.test.ts` | **21 passed (3 files)** |
| `scripts/ci` 全目录 | **29 files / 338 passed** |
| 变异（把 `Reset nightly release` 放回 YAML） | 新用例**当场红**：`the publish job must not delete the previous nightly release: expected [ { …(2) } ] to deeply equal []`，其余 4 条仍绿 |
| 双 typecheck（node / web） | **0 / 0** |
| `ensure` 对真实仓库（只读路径） | `nightly release: nightly already exists — left untouched`，退出 0；未对线上页做任何写操作 |
| `finalize --dry-run` + **线上真实回执** | `10 expected asset(s), 0 stale to drop`（页与自己的回执本来就一致） |
| `finalize --dry-run` + 合成的下一版回执（`gabc1234`） | `10 expected, 8 stale`：点名的正是上一版 8 个安装包，`SHA256SUMS.txt` / `RELEASE-CERTIFICATION.json` 不在删除名单里 |

## 4 边界（具名）

1. **403 的根因已定**（见 §1）：action 没有 `target_commitish` 时按 `refs/heads/main` 找页，请求落在不存在的
   release 上被拒。修法让「找不到页」不再是破坏性的（`ensure` 先建、从不删），并把 tag 交还给 action。
2. **失败保留路径是单测 + 步骤顺序证明的，不是在 GitHub 上真造一次 403 证明的**。真造需要对线上仓库反复删建，
   代价是被用户看见的空页——正是要消灭的东西，不做。
3. **`finalize` 的写路径已在线上真跑过**（见 §5 的读数）；本轮新增的「同一次 PATCH 里写 `target_commitish`」
   与 publish job 的 `concurrency: nightly-publish` 还没有线上读数，首份样本是下一次 `Nightly`。
4. 稳定版 `release.yml` 仍是 softprops 单写者（它的 `body` 由发版正文文件提供，tag 在发版前就已定死），
   本轮未改；那边的同款「删除先于确认」不存在，因此不并案。

## 5 本轮补记（2026-12-07 07:1x）—— tag 交还给 action、两个写者串行、以及一条把 POST 找错的断言

上一轮交付的版本在线上跑通了（run `47691641685`：`ensure` 打印 `already exists — left untouched`，
`finalize` 打印 `10 expected / 8 stale` → `nightly → 6dcb17219…` → 8 条 `dropped`；发布页 10 个资产全部
`g6dcb172`，正文与 `target_commitish` 都写着 `6dcb17219…`）。本轮补三处：

| # | 改动 | 原因 |
| --- | --- | --- |
| 1 | `nightly.yml` 的 softprops 参数恢复 `target_commitish: ${{ github.sha }}` | §1 的定因：没有它，action 把 `refs/heads/main` 当 tag 去 update，必被拒 |
| 2 | `finalize` 把「写正文」与「写 `target_commitish`」合成**一次** `PATCH /releases/{id}` | tag ref 与 release 字段是两次独立写入；分开写就有「页上的提交与 API 报的提交不一致」的窗口 |
| 3 | publish job 加 `concurrency: {group: nightly-publish, cancel-in-progress: false}` | 两笔 push 同时构建完会互删对方的安装包（`finalize` 按自己的回执剪枝）；串行化，且**不**在传输中腰斩 |

**一条测试自己的缺陷（不是实现的）**：`nightly-release.test.ts` 的 404 注入写的是
`call.args.includes('git/refs/tags/nightly')`，而 `Array#includes` 比的是**整个元素**，ref 路径是一个完整元素
（`repos/o/r/git/refs/tags/nightly`）⇒ 谓词恒假，`PATCH` 于是被当作成功，`POST` 从不发生，用例红在
`post?.args` 是 `undefined`。改成 `call.args.some((arg) => arg.endsWith('/git/refs/tags/nightly'))` 后，
注入只命中 ref 调用，`POST` 如期出现。**实现未改**。

读数（本机现取，树 `6dcb17219` + 本轮改动）：`nightly-release.test.ts` + `nightly-workflow.test.ts`
**2 files / 18 passed**；`scripts/ci` 全目录 **29 files / 339 passed**；双 typecheck **0 / 0**；
`eslint --no-cache` 三个改动文件 **0 problem**；变异（摘掉 publish 的 `concurrency` 块）⇒
`lets only one publish write the rolling release at a time` **当场红**，还原后 6 passed。

边界：`target_commitish` 的 PATCH 与 `concurrency` 的串行**都要等下一趟 `Nightly` 才第一次真跑**
（判据：日志里 `notes and target_commitish name the commit…`，以及两笔同时完成的 push 只有一条 publish 在写）。
