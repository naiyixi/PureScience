# 用户案例 / 案例市场 / 能力样例：评估与移除 — 2026-12-22

## 结论

三处都不是医药研发工作流里的能力，而是展示 / 分发层：

- **用户案例**：把本机项目与会话重新排版成案例卡（名称、领域、文件清单、可信度），真实入口与首页的项目列表、最近会话重复；它额外带来的只有「导出 / 导入案例包」与「发布到案例市场」两个动作。
- **案例市场**：从 GitHub Release 资产读取 `case-marketplace.json` 货架，再逐条下载案例包。2026-11-12 的实测里索引只有 739 字节 / 1 条案例，一次实时读取 3,984 ms；80 次 `cases:marketplace` IPC 的中位数 4,163 ms，17 次贴死 20 s 预算。它不是研发能力，且把首页体验绑在外部网络与一个没有运营内容上。
- **能力样例**：8 张静态样例卡，内容逐字摘自 `docs/evidence/` 的读数（`use-case-gallery.test.ts` 只是防漂移）。它是给外部读者看的证据导览，应该留在文档 / 官网，不需要占产品工作台。

**决定**：三处从产品界面与渲染层全部撤掉，不再以卡片、折叠区或入口出现；不做空壳替换。随后 CI 覆盖率守卫要求清理无窗口消费者的表面，遂在同日续做中把主进程 `cases:*`（案例包导出/导入/发布/市场）IPC、preload、契约目录、发布脚本与相关测试一并删除，不再保留兼容层。

## 评估依据

| 功能 | 现有实现 | 与医药研发的关系 | 处理 |
| --- | --- | --- | --- |
| 用户案例 | `UserCases.tsx` 544 行 + `user-cases.ts` 293 行；数据来自本机项目/会话与文件目录；入口只有首页 | 没有实验、方案、审计或可复现交付上的增量；与「项目 / 最近会话」重复 | 移除组件、数据层、8 个渲染测试与 1 个真窗口用例 |
| 案例市场 | `CaseMarketplace.tsx` + 渲染层 store + 外部 index；网络读取受 20 s 预算约束（`docs/evidence/2026-11-12-case-marketplace-saved-copy.md`） | 与研发能力无关；当前只有 1 条案例且依赖 GitHub 可达性 | 移除组件与 store；主进程兼容层保留但不调用 |
| 能力样例 | `UseCaseGallery.tsx` 215 行 + `use-case-gallery.ts`；8 条样例取自内部证据档 | 是产品自证材料，不是用户工作流 | 从首页移除；内容仍在 `docs/evidence/` 与对外文档 |

## 改动

- `src/renderer/src/pages/home/HomePage.tsx`：撤掉 `UserCases`、`CaseMarketplace` 与 `details[data-slot=capability-samples]` 的 import 与 JSX，首页回到「项目 + 最近会话」两件事。
- 删除 21 个渲染层 / 端到端文件：用户案例组件与数据层、案例市场组件与 store、案例包动作（导出/导入/发布/重命名）、能力样例组件与数据层、对应用例（`home-user-cases.spec.ts`、`use-case-gallery-evidence.spec.ts`、`case-naming-real-window.spec.ts`）。
- 清理端掉后遗留的消费清单：`src/renderer/src/stores/session-store.test.ts` 的生产消费者期望列表删除 `UserCases.tsx` 一项。
- 未删除任何用户数据目录或历史案例文件；撤掉的是界面与调用。

## 验证（本机真跑）

- 渲染层全量：`NODE_OPTIONS=--max-old-space-size=6144 npx vitest run src/renderer/src` → **431 files passed / 4676 passed · 1 skipped (4677)**。
- 真窗口检查（Playwright Electron）：`[data-slot="case-plaza"]`、`[data-slot="case-market"]`、`[data-slot="capability-samples"]`、`[data-slot="use-case-gallery"]` 计数均为 **0**；测试 `1 passed (11.0s)`。
- Web typecheck：`typecheck:web` exit 0；生产构建 `electron-vite build` exit 0（49.51s）。


## 续做：主进程兼容层与死表面清零（2026-12-22）

Windows Full Test 在 `renderer-contract-entry-coverage.test.ts` 暴露：案例三处撤掉后，`caseBundles.*`（5 个）与 `projectFiles.getOverviews` 在窗口侧已无消费者。处理：

- 删除整个 `src/main/cases/`（18 个文件，含本地真实网络 `.local.test.ts`）、`src/shared/case-{bundle,marketplace,publish}.ts` 及测试、`scripts/publish-case-index.ts`、`scripts/verify-case-bundle.{mjs,test.ts}` 与签名夹具目录。
- 移除 `host-application-commands` / `main/ipc.ts` / preload / `renderer-api.d.ts` / `renderer-contract-catalog` / 生成 Web map 的 `caseBundles` 组；`projectFiles.getOverviews` 登记到 `entry-layer-archived-surfaces.ts`（仅案例广场消费，已无窗口调用）。
- 证书与台账同步：`docs/verifying-a-record.md` 只保留会话包校验并注明案例包退役；`docs/capability-ledger.{json,md}` N15 改为会话包校验器并移除已删脚本路径。
- 清单计数随删减更新：group 42→41，internal 398→393，local Web 396→391，remote rejections 156→151，desktop contract 526→521，generated Web invokes 404→399，preload requests 230→225，host local-only 65→60。

验证（本机真跑）：
- `vitest run src/shared src/preload src/main/...`: 175 files / 1990 passed（含 contract/catalog/inventory/ledger 测试）。
- `typecheck:node` / `typecheck:web` exit 0；`scripts/ci/capability-ledger.test.ts` + `known-limitations.test.ts` 28 passed。
- 设置页 79 files / 814 passed。
