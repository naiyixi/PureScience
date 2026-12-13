# Issue #75 — 「同一个运行时三张卡」：不是同一份环境渲染三次，是三个同名环境共用一个标题

日期：2026-12-13（执行器接手 A 段 defect 队列 item `#75`）
落点：`src/renderer/src/pages/settings/runtime-card-identity.ts`（新）、`RuntimesPanel.tsx`、
`e2e/certification/runtime-card-identity.spec.ts`（新）

## 一 报告的前提是错的

issue 的原话是「设置里同一个运行时出现三张卡」。按这句话去查会去找「同一份环境被渲染了三次」——
本机实测推翻了这个前提：**那是三个不同的解释器，标题撞在一起**。

读数（本机，`defaultCandidatePaths` + 真 `discoverInterpreters`，未种夹具）：

```
29 行，2 组同名标签
  conda: default-python        ~/PureScience/runtime/envs/…     与  ~/PureScience-DEV/runtime/envs/…
  conda: structure-recognition ~/.purescience/runtime/envs/…     与  ~/PureScience-DEV/runtime/envs/…
```

（两份应用数据目录的名字按品牌口径写作 `PureScience` / `PureScience-DEV`；inode 与字节数是原样取的读数。）

同名环境**确实是不同的环境**（不是软链、不是同一份）：

| 环境 | `bin/python3.12` inode | 字节数 |
| --- | --- | --- |
| `~/PureScience/runtime/envs/default-python` | 57022265 | 6,829,968 |
| `~/PureScience-DEV/runtime/envs/default-python` | 52690266 | 6,672,384 |

⇒ 发现侧按 `realpath` 去重是**对的**（`envId = realpath`）；按名字去重会把三份真实存在的环境合并成一份，
那是丢检测，不是修缺陷。缺陷只在**标题**：`environment-discovery.ts:478` 的 `label` 只取 `conda: <env 目录名>`，
而这个名字只在一个安装内唯一 —— 一台机器装过两份应用、或者用户同时留着 miniconda3 与 anaconda3，
必然出现多张写着同一句话的卡。用户只能靠下面那行被 `truncate` 的路径去分辨。

## 二 修复前的真机红读数（新认证 spec，未修复的树）

`e2e/certification/runtime-card-identity.spec.ts`：真窗口、不种夹具，读本机每一张卡的标题与实际指向的环境。

```
[card-identity] cards=32 collisions=2 colliding_titles=["conda: structure-recognition","conda: default-python"]
✘ Error: every card must carry the env it stands for: Expected 32, Received 30
```

两件事同时被读到：① #75 的现象在本机当场复现（每组同名卡各 2 张 —— 「三张同名卡」在另一台机器上的形状）；
② 断言本身有一格缺口：两个 setup 卡（app-managed 未装）没有 `code` 路径，被算成「没有身份」。

## 三 改法

| 文件 | 内容 |
| --- | --- |
| `runtime-card-identity.ts`（新） | `envRootOf` / `envOwnerOf` / `disambiguatedTitles`：唯一标签原样返回（普通机器零改动）；同名组每人追加所属安装（`conda: default-python · PureScience`）；短名仍撞时退到完整 root；Unix `…/envs/<name>/bin/python*` 与 Windows `…\envs\<name>\python.exe` 两种布局都覆盖 |
| `RuntimesPanel.tsx` | `renderEnvCard(language, env, title)`：标题、两处 `aria-label`、注销按钮文案都取 `title`（否则读屏器的可及名也三张一样）；卡片加 `data-runtime-env-id`；标题 span 加 `data-testid="runtime-card-title"`；setup 卡加 `data-runtime-card-kind="setup"` |
| `runtime-card-identity.test.ts`（新） | 8 例：唯一标签不动 / 同名加 owner / owner 撞名退到全路径 / 无 owner 的系统解释器不改名 / Windows 布局 |
| `RuntimesPanel.render.test.tsx` | 新增 1 例：两个同名 env 上屏后标题逐字为 `conda: default-python · PureScience` 与 `· PureScience-DEV`，且每张卡带自己的 `data-runtime-env-id` |
| `e2e/certification/runtime-card-identity.spec.ts`（新） | 真窗口读标题 + envId + 路径；setup 卡分开计数（每段至多一张）；判据：解释器卡必须带 envId、envId 不得重复、同一语言段内没有两张卡用同一句话回答「是哪一个」 |

## 四 读数（本机现取）

| 环 | 读数 |
| --- | --- |
| 定向 vitest | `RuntimesPanel.render.test.tsx` + `runtime-card-identity.test.ts` **2 files / 57 passed** |
| 其中新增那例 | `-t "same-named"` **1 passed / 48 skipped** |
| 变异 | 把 panel 里传给 `renderEnvCard` 的标题改回 `env.label` ⇒ 新增那例当场红（`expected [ 'conda: default-python', …(1) ] to deeply equal […(2)]`，两条标题逐字相同）；恢复后 57 passed |
| `typecheck:node` | **EXIT=0** |
| `typecheck:web` | **EXIT=0** |
| `eslint --no-cache`（5 个文件） | **0 error / 0 warning** |
| `build:e2e`（`electron-vite build`） | `✓ built in 27.23s`（renderer），EXIT=0 |
| 真窗口 spec（修复后） | **1 passed (10.5s)**，`cards=32 collisions=0 colliding_titles=[]`、`env_cards=30 setup_cards=2` |

## 五 边界（具名）

1. **只覆盖 `…/envs/<name>/…` 这一种布局**。名字撞车但路径不在 `envs/` 下的环境（例如两份自定义前缀目录）拿不到
   owner，标题保持原样 —— 那种情况下标题本来也不撞（label 来自环境名，不同前缀同名仍会撞，但本机没有这种形状的读数）。
2. **工作区的审批行仍显示裸 label**（`PermissionApprovalControls.tsx:353` 返回单条 label）：那里只命名一个环境，不是
   列表，本轮不动；若将来那里列出多个，要复用同一个 helper。
3. **真机读数只有 macOS 这一台**：spec 不在 CI 里跑（`Nightly`/`Windows Full Test` 都不跑认证 spec），
   所以「修复后的绿读数」是本机真窗口，不是 Windows 车道的读数。
4. **没有改发现侧**：`label` 仍是 `conda: <name>`，去重仍按 realpath。这一笔只动展示层 —— 修标题不该改检测结果。
