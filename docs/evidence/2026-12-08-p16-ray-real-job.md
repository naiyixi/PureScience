# P16（第一后端）：Ray —— 真作业跑完并回取产物（2026-12-08）

判据（台账）：**K8s / HF Jobs / Ray 三后端各自一个真作业跑完并回取产物**。这一份只覆盖 Ray。

## 一、跑之前：本机原来连 ray 都没有

```
$ python -c "import importlib.util as u; print(bool(u.find_spec('ray')))"   # default-python env
False
```

装进**隔离 env**（不碰系统 python，走清华镜像）：

```
$ ~/.purescience/runtime/envs/default-python/bin/python3 -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple "ray[default]"
$ .../bin/python -c "import ray; print('ray', ray.__version__)"
ray 2.61.0
```

起本地集群（Ray 2.61 默认要 token，第一次直接 panic，这是实测踩到的）：

```
$ ray get-auth-token --generate      # → ~/.ray/auth_token
$ ray start --head --port 6379 --disable-usage-stats
SUCC scripts.py:1099 -- Ray runtime started.
```

## 二、新写的后端原语：`src/main/compute/ray-runner.ts`

四个调用，就是调度层真正会做的四件事：`submitRayJob` / `readRayJobStatus` / `readRayJobLogs` /
`awaitRayJob`。两条设计决定写进了文件头注释：

- **为什么用 CLI 而不是 Python/HTTP 客户端**：应用本来就靠"跑一条命令、读退出码"跟主机打交道
  （`ssh-runner.ts`），运维的 Ray 集群也是他们能登上去的机器；同一条失败词汇（缺 token、地址不可达、
  作业本身失败）在笔记本和 head node 上是同一套。
- **产物契约故意很笨**：作业写到调用方给的**绝对路径**，调用方读那个文件。不解析 Ray 内部解包目录、
  不碰 dashboard API —— 换 Ray 版本就坏，head node 在远端时也拿不到。

失败原因是闭环的：`auth | unreachable | not-found | job-failed | timeout | unknown`，由
`classifyRayFailure` 从 CLI 文本判定（Ray 把大多数问题报成 exit 1 + 一行散文）。

## 三、真集群读数

```
$ RUN_RAY=1 PURESCIENCE_RAY_BIN=…/bin/ray PURESCIENCE_RAY_ADDRESS=http://127.0.0.1:8265 \
    npx vitest run src/main/compute/ray-runner.integration.test.ts --silent=false
[p16-ray] job=raysubmit_PFsiArUzph2kFpcE status=succeeded artifact=…/ps-ray-runner-17430/out/result.json rows=150
✓ 1 passed (15.6s)
```

作业是真的：入口脚本由这个测试写进工作目录，经 `submitRayJob` 提交，`awaitRayJob` 等到 `succeeded`，
`readRayJobLogs` 读到 `wrote …`，然后**读回作业写的 `result.json`**（`marker=ps-ray-runner, rows=150`）。

另外用 CLI 手工跑过两次，确认 Job ID 的解析与状态词都对得上实际输出：
`raysubmit_snVmT5B9VLem4Jn5`（succeeded）、`raysubmit_KpuPZEu2p93cW5Wa`（succeeded，产物
`{"marker":"ps-ray-artifact","n":227,"c_index":0.6371}`）。

单测 8 例（不需要集群）：提交参数形状、Job ID 解析、状态只从"命名该作业的那一行"读、
日志横幅里的 ID 不算状态、缺 token → `auth`、不可达/找不到/超时各自归类、仍在运行报 `timeout`
而不是 `failed`。`vitest` 8 passed；`tsc -p tsconfig.node.json` 0；eslint 0 error。

## 四、这份记录**不**证明的事（P16 仍未完成）

- **没有接进调度**：`ComputeService.submitJob` 今天只走 SSH/SCP；Ray 目前是**原语**，界面上没有
  "选 Ray 主机"这条路。接进去是下一步（P16-wire）：主机记录要能表达 `ray` 目标，作业完成后把
  `result.json` 变成工件版本，失败语义要映射到既有的 harvest/notifier。
- **单节点本机集群**：没有多节点调度、没有 GPU 放置、没有远端 head node。
- **K8s 与 HF Jobs 仍是 0**：那两条（kind/minikube、HF token 与额度）不在本轮。
