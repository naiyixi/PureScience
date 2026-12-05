# 追踪导出（OTLP/HTTP）

应用可以把**回合 / 模型用量 / 工具调用**这三类跨度（span）导出到自建 collector。默认关闭；不配置端点时
进程里没有任何网络出口。配置只有环境变量一条路径（当前版本没有设置界面），格式遵循 OpenTelemetry 的
OTLP/HTTP JSON 映射，任何 OTLP 端点（otelcol、Tempo、Jaeger、自建网关）都能收。

## 1. 打开

```bash
# 产品变量优先；也可以是标准的 OTEL_EXPORTER_OTLP_TRACES_ENDPOINT / OTEL_EXPORTER_OTLP_ENDPOINT
PURESCIENCE_OTLP_TRACES_URL=http://127.0.0.1:4318 npm run dev
```

| 变量 | 含义 | 例 |
| --- | --- | --- |
| `PURESCIENCE_OTLP_TRACES_URL` | 完整 traces 端点 | `http://127.0.0.1:4318/v1/traces` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | 同上（标准名） | `https://collector.example/v1/traces` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 基地址，自动补 `/v1/traces` | `http://127.0.0.1:4318` |

只接受 `http:` / `https:`；写错协议（`file:`、`unix:`）时追踪直接视为未配置，不会假装导出。

起一个只看不装的 collector（脚本在仓里，零依赖）：

```bash
node scripts/otlp-span-collector.mjs 4318 otlp-spans.jsonl
```

## 2. 导出什么

| span | 何时开始 / 结束 | 关键属性 |
| --- | --- | --- |
| `acp.turn` | 该回合第一个带 `promptMessageId`/`runId` 的事件 → `stop` 或真正的 `Prompt failed` | `purescience.turn.tools`；状态文本里只有停止原因 |
| `tool.<工具名>` | 该 `toolCallId` 的第一次出现 → `completed` / `failed` / `cancelled` | `gen_ai.tool.name`、`purescience.tool.kind`、`purescience.tool.status`、`purescience.tool.exit_code` |
| `gen_ai.chat <model>` | 回合窗口（见下方边界） | `gen_ai.request.model`、`gen_ai.usage.input_tokens` / `output_tokens` / `cached_tokens`、`purescience.model.requests`、`purescience.model.span_basis=turn-usage` |

resource 上只有 `service.name=purescience-desktop`，没有主机名、用户名、路径。

## 3. 不导出什么（硬规则）

- **不导出提示词、回复正文、工具参数、工具输出、终端内容、文件路径**。跨度属性只有名称、状态、计数。
  一个 span 里能看出「用了 Read 工具、成功、退出码 0」，看不出读了哪个文件。
- 不导出会话标题、项目名、模型凭证。
- 采集器不可达时**只丢跨度**：每个进程最多打一行 `[telemetry] span export dropped (...)`，回合照常进行。

## 4. 边界（如实写）

1. **模型跨度不是「每次请求」**。ACP 暴露的是整回合的 token 总量（`turnUsage`），没有逐次请求的起止；所以
   `gen_ai.chat` 的时间窗是回合窗口，属性 `purescience.model.span_basis=turn-usage` 明说这一点。要变成逐请求
   跨度，需要适配器给出请求级计时，当前没有。
2. **不报 usage 的后端没有模型跨度**。只有 `turnUsage` 到达时才会发；宁缺勿造。
3. **最后一个刷新窗口可能丢**。导出器每 500 ms 或每 128 个跨度刷一次；硬退出（kill -9）时尚未发出的那一批会丢。
4. **每个回合一个 trace**，工具跨度挂在回合跨度下；并发回合按会话分别成 trace。
5. **没有采样**：开着就全量导出。自建 collector 的容量由部署方负责，应用不做背压（队列入队不阻塞回合）。
6. **连接关闭时，还没结束的回合会在关闭那一刻收掉**（状态 `ok`、状态文本 `session closed`）：
   ACP 连接一断，这个回合不可能再收到终止事件。不收掉的话它会一直留在内存里，等下一次同 id 会话开始时
   被按错误的时间戳关闭。

## 5. 复跑

```bash
npx vitest run src/main/telemetry src/main/acp/runtime-publication-owner.test.ts
```

真实窗口读数见 `docs/evidence/2026-12-05-otlp-tracing.md`。
