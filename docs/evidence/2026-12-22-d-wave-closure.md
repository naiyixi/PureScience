# D 波（P16–P19）收口记录 — 2026-12-22

D 波四项：P16 外部三后端、P17 notebook 内存压力、P18 中文临床模板、P19 benchmark 子集。
P17（2026-12-08 真窗口读数）与 P19（2026-12-08 三集真跑）此前已验收；本轮补齐 P16 的 K8s 后端与 P18 的不稳定定性。
发版（v3.2.3）之后收口按既有规则**不直接翻台账状态 / 移出限制表**：本篇落决定与读数，在 ledger 与 known-limitations
条目补证据指针与「补记」，判定与计数不动，下一次版本复核再处理 N25 / N28。

## 一、P16 · Kubernetes 真集群

详见 `docs/evidence/2026-12-22-p16-k8s-backend.md`。要点：

- `src/main/compute/k8s-runner.ts`：`batch/v1 Job` + ConfigMap `job.sh`，容器在 `/work` 运行脚本，写完
  `/work/.exit_code` 后 sleep 120 s；runner 轮询退出标记 → `kubectl cp <ns>/<pod>:/work <artifactDir>` 回取产物 →
  读日志 → 删除 Job / ConfigMap；失败分类 auth / unreachable / not-found / job-failed / timeout。
- 接入：`ExternalComputeKind` 增 `k8s`、端点增 `image`、sanitize + `setExternalComputeEndpoint` 持久化、
  `dispatchExternalJob` 路由（不查凭据，kubectl 用用户 kubeconfig）、设置面板字段 + 九语言键。
- kind 真集群 `ps-k8s`（`kind create cluster --wait 240s` → Ready after 17s）；真作业调度测试
  `RUN_K8S=1 npx vitest run src/main/compute/job-dispatcher.k8s.integration.test.ts --silent=false`
  → **1 passed (tests 2.98s / duration 3.24s)**，断言 `status=success / exit=0 / artifact=true /
  marker=ps-k8s-dispatch / stderr=''`；SSH runner 为抛错替身且未注入 `resolveCredentialSecret`。
- 真窗口面板 `e2e/certification/external-compute-k8s-panel.spec.ts` → **1 passed (17.3s)**：
  `credential fields offered for Kubernetes: 0`，回读存储 `providerId:"k8s:k8s-kind-local"`,
  `kind:"k8s"`, `credentialId:""`, `baseUrl:"default"`, `image:"busybox:1.36"`。
- 单测：`k8s-runner.test.ts` 6 passed；`ExternalComputeSection.render.test.tsx` 2 passed；
  compute + settings + settings 渲染 + i18n 221 files / 3045 passed · 12 skipped；node/web typecheck 0。

**HF Jobs 边界**：`hf auth whoami` → `Error: Not logged in`；仓库无 HF token；HF Jobs 需要 Pro/Team/Enterprise
套餐 + token（会产生额度消耗）。按 P16-余 的最低判据「至少 kind/minikube + 本地 Ray 各一条真作业读数」P16 满足，
但 N25 的三后端（K8s / HF Jobs / Ray）仍缺 HF Jobs；不写假 spec，不把缺口说成已覆盖，N25 保持 ⚠️ partial。

## 二、P18 · 协议整份 16 章真模型成稿的不稳定定性

2026-12-22 安静机器（colima 已停）连跑 3 次协议整份 16 章（`deepseek-chat` 真窗口）：

| 次 | 结果 | 读数 |
| --- | --- | --- |
| 1 | passed 1.2m | `bytes=10487 chars=4947 h2=16 placeholders=66/66` |
| 2 | failed 9.7m | 文件轮询 540000ms 超时，未落盘 |
| 3 | passed 1.5m | `bytes=8737 chars=4089 h2=16 placeholders=66/66` |

仍偶发（2/3），按计划 P18-余 的下一步判据：`clinical-draft-real-model.spec.ts` 的协议整份用例改为
**保留 540 s 轮询 + 一次有界重试**（`test.describe('protocol whole document (bounded retry)')` +
`test.describe.configure({ retries: 1 })`），并打印 `[p18-real] full: attempt=N` 记录第几次成功；其余模板用例不加 retry。

重试验证（真模型真窗口，`-g "all sixteen chapters" --workers=1`）：
- `[1/1]` `attempt=1` → 首轮超时失败；
- 自动 `[2/1] (retries)` → `attempt=2` → 通过，`bytes=8970 chars=3970 h2=16 placeholders=66/66`；
- Playwright 结论 **`1 flaky`，退出码 0**（attempt1 超时是真实失败，attempt2 成功）。

这是「轮询 + 一次重试」路径的真实读数，不是把失败重跑成绿；按发版后收口规则 N28 记录在案，判定仍保持 narrowed，
待下一版复核时再移出或收窄。其余三份模板（伦理 / 统计分析计划 / 病例系列）整份成稿读数已在
`2026-12-15-p18-three-templates-real-model.md` / `2026-12-21-n28-three-templates-whole-real-model.md`。

## 三、D 波结论

- P17、P19：前序已验收，无需改动。
- P16：按 P16-余 最低判据（Ray 12-08 真集群 + Kubernetes 12-22 kind 真集群）完成；HF Jobs 明示阻塞（无 token/套餐）。
- P18：四份模板整份成稿读数齐；协议整份不稳定已定性并实现轮询 + 一次重试，真失败首轮验证通过。
- 台账记录：N25 仍 ⚠️ partial（HF Jobs 缺）；N28 仍 ⚠️ partial（首轮偶发 + 现靠一次重试兜底）；
  两行已补证据指针与补记，计数不变（29 verified / 7 partial / 0 missing）。
