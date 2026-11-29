# Soil 双通道观测

API 进程和 worker 可以把 Agent 轨迹送到 `https://af.aimo.plus`（`@soiljs/cloud` 0.3.0，Runtime → Instance）。默认关闭。两个通道互不依赖：缺哪边的令牌，哪边就不上报。

| 变量 | 作用 |
|---|---|
| `AF_CLOUD_ENABLED` | 只有字面量 `true` 才启用。默认 `false` |
| `AF_CLOUD_ENDPOINT` | 默认 `https://af.aimo.plus` |
| `AF_CLOUD_RUNTIME_TOKEN` | 通道 A。空则不连运行时插座 |
| `AF_CLOUD_INGEST_TOKEN` | 通道 B。`soil_ing_*`，权限 `traces:write`。空则不投递 trace |
| `AF_CLOUD_USER_HASH_SECRET` | 可选 HMAC 盐。不设则用 `JWT_SECRET` |

用户标识是 `HMAC-SHA256(salt, "inwit-user:" + userId)` 的十六进制，不上传原始用户 id 或邮箱。

## 通道 A

`cloudConnector`，`runtimeName` 与稳定 `runtimeId` 都是 `inwit-api` 或 `inwit-worker`，`configuration.mode` 为 `code`，`ephemeral: true`。临时连接不写状态目录，但保留传入的 `runtimeId`；每次 `open()` 生成新的 `instanceId`。`runtime.hello`、`POST /v1/ingest/events` 和 `commands.pull_pending` 都携带这对身份。四项远程命令（approval、cancel、steer、resume）都是 `false`。Runtime 的 `authorizeCommand` 再拒绝 `actor.source === "cloud_console"`。

载荷模式 `redacted_full`，不推实时增量，不上传 artifact。出站副本会抹掉密钥字段，并抹掉进程里见过的明文 API key。业务返回给模型的工具结果不在返回前被改写。

## 通道 B

`createTraceReporter`，`producer` 为 `inwit`，`POST /api/ingest/traces`。

- 一次业务运行（含补问）一条 trace。单独的 `completeChat`、配置测试、文档元数据和翻译调用各自一条。
- 工具内部再调模型时挂在当前工具的 `parentSpanId` 上，不另开一条 trace。
- 生成 span 记下 `finishReason`、可空的用量、`deliveryState`、`requestStage` 和每次物理尝试唯一的 `callId`。策略拒绝、请求还没发出时不记一次计费尝试。
- 工具 span 同时保留业务 `details` 和模型看到的文本。
- 失败写成结构化对象：`code`、`message`、`reason`、`requestStage`、`httpStatus`。
- 单条过大时丢弃并只记条数和原因，不把正文打进日志。

## 关闭顺序

SIGINT / SIGTERM 只处理一次。先停止接新活，等在途工作和收尾，再 `flush` 两个通道（各 3 秒），然后关掉 connector、Runtime 和数据库连接池。生产 compose 里 server 的 `stop_grace_period` 是 30 秒，worker 仍是 5 分钟。

内存 Runtime 轮换时也是先 flush，再关旧 Runtime（从而关掉旧 connector 和它的 instance），然后换一个新的通道 A 对象。新对象使用同一个 `runtimeId`，下一次 `open()` 使用新的 `instanceId`。通道 B 的 reporter 保持不动。
