# P16：K8s / HF Jobs / Ray 三后端 —— 现状与为什么这一轮没有读数（2026-12-08）

判据（台账）：**各一个真作业跑完并回取产物**。

## 一、现在有什么、没有什么（代码事实）

**有**：一套完整的作业系统，执行器是 SSH/SCP 与外部命令。

```
src/main/compute/submitJob            (compute-service.ts:1272)
src/main/compute/job-dispatcher.ts    派发
src/main/compute/ssh-runner.ts        SSH 执行
src/main/compute/scp-runner.ts        产物回取（SCP）
src/main/compute/harvest-engine.ts    结果收割
src/main/compute/job-poller.ts        状态轮询
src/main/compute/job-notifier.ts      完成通知
```

它的真机读数已有：`e2e/certification/remote-job-cancel.spec.ts` 59.8s —— 自建 user-mode sshd 上
作业 `8d773dd8-…` running→cancelled（`finished_at 1796707046593`，PID 80877），主机失联时拒绝得诚实
（`exit code 255: Connection refused`），残留作业 0。

**没有**：三个具名后端一个都没有。

```
$ grep -rln "k8s|kubernetes|hf-jobs|ray-cluster" src --include=*.ts
（空）
$ python -c "import importlib.util as u; print(bool(u.find_spec('ray')))"
False
```

`compute` 里也没有 `JobBackend` / adapter 注册表之类的东西——今天只有一种执行方式（SSH/SCP），
外部命令走 `external-runner.ts`，不是「插件化后端」。

## 二、为什么不在这一轮硬做

三件事缺一不可，缺的那两件不在本机：

| 需要 | 状态 |
| --- | --- |
| 三个 adapter 的实现（submit / status / harvest 各自一套语义） | 没写，估计 L 级（每个 ~半天到一天，还要各自的失败语义与重试） |
| 真实集群：kind/minikube、HF Jobs 的 token 与额度、一个 ray 集群或本机 `ray` | 都没有；本机 `ray` 未安装，计划里的风险行本来就写了「无真实集群 → 用 kind/免费额度/本地 Ray」 |
| 作业语义验收（真作业跑完 + 产物回取 + 落工件） | 依赖上面两项 |

按「不能靠改测试凑绿灯」的口径，这里没有可写的 spec：写一个只会读到「没有这个后端」的 spec，
既证不了 P16，也会把缺口伪装成已覆盖。

## 三、立案（P16，需要环境与一段连续工时）

按计划里的风险应对，优先级建议如下：

1. **本地 Ray**（最省外部依赖）：装 `ray` 到隔离 env（`~/.purescience/runtime/envs/…`，用镜像源，
   别动系统 python），实现 `ray-runner`（`ray job submit` + `ray job logs` + 产物回取的目录约定）。
   验收：一个真作业（打印 shape、写一个 `result.json`）跑完，产物进工件版本。
2. **kind 上的 K8s**：`kind create cluster` + 一个 Job manifest 模板；`kubectl apply -w` 等完成，
   `kubectl cp` 取产物。验收同上。
3. **HF Jobs**：需要用户提供的 HF token 与额度确认（要花钱/占额度，不经确认不跑）。

每接一个后端都要有独立的失败语义：认证失败、配额不足、集群不存在、作业超时不等于「网络错误」——
这些在今天的 SSH 路径上是 `harvest-classifier` 一类的东西，adapter 必须各自给。

## 四、这份记录**不**证明的事

- 不证明任何云后端可用——它证明的是「现在没有」。
- SSH 路径的读数（59.8s）证明的是**取消语义**与失联诚实，不是「跑完并回取产物」这条；后者
  在本轮没有单独复跑。
