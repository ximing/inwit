import { conversationJobPayloadSchema } from '@inwit/dto';

/** Console 观测 Session：侧栏多轮与消息重试共用一个 conversationId。 */
export const CONVERSATION_SESSION_NAMESPACE = 'inwit.conversation';
/** Console 观测 Session：同一次 Agent job 的多次执行，含概念抽取分片续跑。 */
export const JOB_SESSION_NAMESPACE = 'inwit.job';

const OBSERVATION_ID_MAX = 128;

export interface ObservationSessionIdentity {
  sessionNamespace: typeof CONVERSATION_SESSION_NAMESPACE | typeof JOB_SESSION_NAMESPACE;
  sessionId: string;
}

/** 业务入口显式传入的身份。对话身份优先于通用 job 分组。 */
export interface ObservationSessionRequest {
  sessionNamespace: string;
  sessionId: string;
}

export interface ObservationSessionInput {
  agentType: string;
  jobId: string;
  payload: unknown;
  requested?: ObservationSessionRequest | null | undefined;
}

function cleanObservationId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > OBSERVATION_ID_MAX) return null;
  return trimmed;
}

function conversationSession(input: ObservationSessionInput): ObservationSessionIdentity | null {
  const parsed = conversationJobPayloadSchema.safeParse(input.payload);
  const fromPayload = parsed.success ? parsed.data.conversationId : null;
  const requested = input.requested;
  const requestedId =
    requested?.sessionNamespace === CONVERSATION_SESSION_NAMESPACE
      ? cleanObservationId(requested.sessionId)
      : null;
  // 队列里的 conversationId 是这次执行真正服务的会话。入口传入的 id 与它不一致时以 payload 为准。
  const sessionId =
    fromPayload && requestedId && fromPayload !== requestedId ? fromPayload : (requestedId ?? fromPayload);
  if (!sessionId) return null;
  return { sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId };
}

/**
 * 一次 Agent 执行要写进 ModelTrace 顶层的观测身份。
 * 对话按 conversationId 分组，不回落到 jobId。其余 Agent job 按 jobId 分组。
 * 没有稳定 id 时返回 null，调用方不得伪造 Session。
 */
export function observationSessionForAgentJob(input: ObservationSessionInput): ObservationSessionIdentity | null {
  if (input.agentType === 'conversation') return conversationSession(input);
  const jobId = cleanObservationId(input.jobId);
  if (!jobId) return null;
  return { sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: jobId };
}

/** 对话 Trace 额外留下的业务 id。jobId 与 executionId 仍由调用方写入，这里不覆盖它们。 */
export function observationTraceMetadata(
  session: ObservationSessionIdentity | null,
  payload: unknown,
): Record<string, string> {
  if (!session || session.sessionNamespace !== CONVERSATION_SESSION_NAMESPACE) return {};
  const parsed = conversationJobPayloadSchema.safeParse(payload);
  return {
    conversationId: session.sessionId,
    ...(parsed.success ? { assistantMessageId: parsed.data.assistantMessageId } : {}),
  };
}
