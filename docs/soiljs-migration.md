# pi-agent 到 @soiljs 0.3.0

Inwit 的对话与 Agent 不再依赖 `@earendil-works/pi-agent-core` 或 `@earendil-works/pi-ai`。运行时是 `@soiljs/spi`、`@soiljs/models`、`@soiljs/agent`、`@soiljs/cloud`，版本都是 `0.3.0`。Node 需要 `>=22.19`（`AsyncLocalStorage.snapshot`）。`@soiljs/cloud` 0.3.0 把连接分成 Runtime 与 Instance：`runtimeId` 是稳定的逻辑身份，`instanceId` 是一次 `open()` 的进程实例。

这页记现行行为。历史任务稿里的 pi 路径保持原样。

## 模型

- Claude 走 `@soiljs/models/anthropic` 的 `anthropicMessages`。密钥和可选 base URL 显式传入，不读厂商环境变量。
- 其余 12 个供应商和自定义地址走 `@soiljs/models/openai-compatible` 的 `openaiCompatibleChat`。Gemini 仍用 `/v1beta/openai`。Kimi 使用 `max_tokens`，不用会发出 `max_completion_tokens` 的原生 `kimiChat`。
- 兼容接口的 fetch 包装只在没有 `reasoning_content` 和 `reasoning` 时，把 `reasoning_text` 抄到 `reasoning_content`。原字段保留。
- 出网先经 `net/public-url.ts` 做一次公网 DNS 检查，再把该地址钉死，TLS 仍用原来的主机名。开发环境也不放行内网。重定向直接拒绝。
- `model-limits-logic.ts` 仍是兼容模型的上下文和输出上限。Claude 用 `model-catalog.ts` 里的价格快照。兼容供应商的估算价格保持 0。没有按日的金额预算。
- `resolveModelFor` 只读用户自己的 BYOK。未配置是 `LLM_NOT_CONFIGURED`。`systemDashscopeModel` 不作为对话回落。
- `@soiljs/models` 的 `inputTokens` 已经包含 cache read 和 cache write。记账不再相加。Claude 费用只在计算新鲜输入时减掉确实是数字的 cache 子集。`null` 不是 `0`。

## Agent

- 每个进程一个 memory Runtime：`inwit-api` 或 `inwit-worker`。工具顺序执行。`onMaxTokens` 用默认的 `complete`，截断的工具调用不执行。
- 注册的 Agent 和工具按 schema 稳定复用，不随请求增长。请求只带一个不透明的 `bindingId`。
- 各任务的 `maxTurns` 保持原值：digest 72、chat 32、evolve 32、analyze 40、weekly 16、conversation 12、selection 1、concept-practice 6、memory-organize 24、concept-extract `max(8, shards * 3 + 4)`。不套用更紧的工具次数或模型次数上限。
- 触顶后仍走原来的一次 `verify()` 补问。正常结束的回合在同一 Session 上补问；因回合上限失败的，用账本里的已提交对话（含 continuation）开一个新的 resume Session，预算是剩余次数，至少还能再跑一轮模型加它的工具。
- 只读工具是 `effect: "none"`。写入工具是 `effect: "external"`，`maxAttempts: 1`。写入前就能确定没落库的校验失败抛 `ToolFeedbackError`，错误文本还给模型。外部副作用中途抛错会停在 `waiting_resolution`、`waiting_approval` 或 `waiting_child`，作业记为 `AgentTerminalError`，队列不再重试，避免把已经落地的写入再跑一遍。
- 超时中止可以在 `verify` 通过时打捞已落地的结果。用户取消任务不打捞。
- 没有业务回合租约、也没有在途工具或模型调用时，大约每 200 个回合轮换一次 memory Runtime，避免账本无限增长。一次业务回合包住首轮、校验和可能的补问。轮换前先刷观测通道，关掉旧 Runtime 和它的 connector，再绑一个新的通道 A。`runtimeId` 仍是 `inwit-api` 或 `inwit-worker`；新 connector 在下一次 `open()` 得到新的 `instanceId`。通道 B 不重建。
- 通道 A 是临时连接（`ephemeral: true`），同时传入稳定 `runtimeId`，取值与 `runtimeName` 相同。进程重启和空闲轮换都不换 `runtimeId`。SDK 在每次 `open()` 生成新的 `instanceId`。`runtime.hello`、`POST /v1/ingest/events` 和 `commands.pull_pending` 都带当前 `instanceId`。

## 不在这次迁移里的调用

OCR（`apps/server/src/ocr/`）和检索（`apps/server/src/retrieval/`）继续用原来的 HTTP 客户端。它们只共用用量日志。

根 `package.json` 的 `pi-package` 和 `pi.skills` 是编码 Agent 的 skill 发现元数据，不是运行时依赖。
