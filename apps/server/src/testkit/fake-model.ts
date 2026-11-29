import {
  ModelError,
  type BoundModel,
  type DialogueMessage,
  type JsonValue,
  type ModelResult,
  type ModelUsage,
  type ProtocolMetadata,
  type UsageProfile,
} from '@soiljs/models';
import type { ResolvedModel } from '../llm/models.js';

/**
 * Scripted Soil model. The script sees the dialogue Soil will send, including
 * model-visible tool text, and returns the next result. No network.
 */

export interface FakeToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface FakeReply {
  toolCalls?: FakeToolCall[];
  text?: string;
  reasoning?: string;
  /** Throws ModelError so the turn fails instead of verifying. */
  errorMessage?: string;
  finishReason?: ModelResult['finishReason'];
}

export type FakeModelScript = (messages: readonly DialogueMessage[]) => FakeReply;

const PROTOCOL = 'openai-compatible/v1/chat' as const;
/** Same applicability as `@soiljs/models` `openai-compatible.chat`. */
const USAGE_PROFILE: UsageProfile = {
  profileId: 'openai-compatible.chat',
  profileVersion: 1,
  protocolId: PROTOCOL,
  applicability: {
    inputTokens: 'applicable',
    outputTokens: 'applicable',
    cacheReadTokens: 'undetermined',
    cacheWriteTokens: 'undetermined',
  },
};
const META: ProtocolMetadata = {
  protocolId: PROTOCOL,
  defaultBaseUrl: 'https://example.test/v1',
  fields: {},
  modelNotes: [],
  usageProfile: USAGE_PROFILE,
};

let callSeq = 0;

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

const USAGE_COUNTERS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const;

/**
 * Schema 2 usage for the compatible-chat profile.
 * Completeness follows `@soiljs/models`: unobserved is unknown, a missing
 * applicable or undetermined counter is partial, and `not_applicable` stays null.
 */
export function compatibleUsage(
  cells: Pick<ModelUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>,
  observed = true,
): ModelUsage {
  let anyNumber = false;
  let blocked = false;
  if (observed) {
    for (const key of USAGE_COUNTERS) {
      const mode = USAGE_PROFILE.applicability[key];
      const value = cells[key];
      if (mode === 'not_applicable') continue;
      if (value !== null) anyNumber = true;
      else blocked = true;
    }
  }
  const completeness = !observed || !anyNumber ? 'unknown' : blocked ? 'partial' : 'complete';
  return {
    schemaVersion: 2,
    observed,
    inputTokens: observed ? cells.inputTokens : null,
    outputTokens: observed ? cells.outputTokens : null,
    cacheReadTokens: observed ? cells.cacheReadTokens : null,
    cacheWriteTokens: observed ? cells.cacheWriteTokens : null,
    applicability: { ...USAGE_PROFILE.applicability },
    basis: {
      protocolId: PROTOCOL,
      profileId: USAGE_PROFILE.profileId,
      profileVersion: 1,
    },
    completeness,
  };
}

function resultOf(reply: FakeReply): ModelResult {
  if (reply.errorMessage) {
    throw new ModelError({ code: 'http_error', message: reply.errorMessage, uncertainDelivery: false });
  }
  const toolCalls = (reply.toolCalls ?? []).map((call) => {
    callSeq += 1;
    return { id: `fake-call-${String(callSeq)}`, name: call.name, input: jsonValue(call.arguments) };
  });
  const text = reply.text ?? '';
  const finishReason = reply.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop');
  return {
    protocolId: PROTOCOL,
    model: 'fake-model',
    text,
    reasoningText: reply.reasoning ?? '',
    toolCalls,
    usage: compatibleUsage({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }),
    finishReason,
    ...(toolCalls.length > 0 ? { continuation: { protocolId: PROTOCOL, model: 'fake-model', payload: { toolCalls: toolCalls.map((call) => call.id) } } } : {}),
    rawResponse: null,
  };
}

export function fakeBoundModel(script: FakeModelScript): BoundModel {
  return {
    protocolId: PROTOCOL,
    model: 'fake-model',
    baseUrl: 'https://example.test/v1',
    meta: META,
    encode: () => {
      throw new Error('fake model encode is unused');
    },
    replay: (continuation) => continuation.payload,
    generate(input) {
      return Promise.resolve(resultOf(script(input.messages)));
    },
    stream(input) {
      const reply = script(input.messages);
      const response = resultOf(reply);
      return {
        async *[Symbol.asyncIterator]() {
          if (response.reasoningText) yield { type: 'reasoning.delta' as const, delta: response.reasoningText };
          if (response.text) yield { type: 'text.delta' as const, delta: response.text };
          for (const call of response.toolCalls) {
            yield { type: 'tool_call.done' as const, toolCall: call };
          }
          yield { type: 'response.completed' as const, response };
        },
      };
    },
  };
}

/** resolveModelFor stand-in for agent job tests. */
export function fakeResolvedModel(script: FakeModelScript): ResolvedModel {
  return {
    bound: fakeBoundModel(script),
    apiKey: 'fake-key',
    provider: 'dashscope',
    modelId: 'fake-model',
    source: 'user',
    configId: null,
    limits: { contextWindow: 128_000, maxOutputTokens: 8192 },
    pricing: null,
  };
}

/** The latest model-visible tool result. `output` is the text the model saw. */
export function lastToolResult(messages: readonly DialogueMessage[]): { name: string; payload: unknown } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'tool' || typeof message.content === 'string') continue;
    const part = message.content.find((item) => item.type === 'tool_result');
    if (!part || part.type !== 'tool_result') continue;
    const output = part.output;
    const text = typeof output === 'string' ? output : JSON.stringify(output);
    try {
      return { name: part.name ?? '', payload: JSON.parse(text) as unknown };
    } catch {
      return { name: part.name ?? '', payload: text };
    }
  }
  return null;
}
