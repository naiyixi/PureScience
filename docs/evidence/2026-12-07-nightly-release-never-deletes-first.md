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

**定因边界**：我**没有**把 403 定成唯一根因。可复现的事实只有三件：
① 同一 token 在同一 job 里几秒前成功执行了 `gh release delete`（删除需要 `contents: write`，权限确实在）；
② 同一段 YAML 之后又成功过；③ 被拒的是 `POST /repos/{owner}/{repo}/releases`。
候选机制是「GitHub 侧瞬时授权/一致性」或「刚删掉同 tag 的 release 后立刻重建」；两者都未被证实，
本轮也不假装证实。修法是让这两种机制都**不再有破坏性后果**。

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
   而资产可能还是旧的；现在 `body`/`target_commitish` 从 action 参数里删掉，正文由 `nightly-release.mjs`
   在 `ensure`（创建时）与 `finalize`（成功后）写入。页上写的提交与 tag 指向的提交因此不可能分家。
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

1. **403 的根因未定**（见 §1）。本轮只保证「被拒不再毁页 + 重试」；若持续 403，job 会以具名原因红，页仍在。
2. **失败保留路径是单测 + 步骤顺序证明的，不是在 GitHub 上真造一次 403 证明的**。真造需要对线上仓库反复删建，
   代价是被用户看见的空页——正是要消灭的东西，不做。
3. **`finalize` 在真实 Actions 里的写路径（PATCH git ref / `gh release edit` / DELETE asset）本轮尚未有线上读数**，
   它们会在本轮 push 带起的下一趟 `Nightly` 上首次真跑；若红，按 40 位 SHA 读 publish job 日志当场修。
4. 稳定版 `release.yml` 仍是 softprops 单写者（它的 `body` 由发版正文文件提供，tag 在发版前就已定死），
   本轮未改；那边的同款「删除先于确认」不存在，因此不并案。
