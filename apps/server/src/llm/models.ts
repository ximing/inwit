import type { LlmProvider } from '@inwit/dto';
import { PROVIDER_BASE_URLS } from '@inwit/dto';
import type { BoundModel, ModelResult } from '@soiljs/models';
import { anthropicMessages } from '@soiljs/models/anthropic';
import { openaiCompatibleChat } from '@soiljs/models/openai-compatible';
import { and, eq } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, type Database } from '../db/index.js';
import { llmConfigs, type LlmConfigRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { REQUEST_ENDPOINT_CODES, assertPublicHttpUrl } from '../net/public-url.js';
import { pinnedFetch, type PinnedFetchOptions } from '../net/pinned-fetch.js';
import { decryptSecret } from './crypto.js';
import { claudeCatalogEntry, estimateTokenCost, type TokenPrice } from './model-catalog.js';
import { mapModelError, modelStopError } from './model-errors.js';
import { resolveModelLimits, type ModelLimits } from './model-limits-logic.js';
import { trackModel } from './model-transport.js';
import { currentModelTrace, rememberModelSecret, runWithModelTrace, ModelTrace } from './observability.js';
import { aliasReasoningFetch } from './reasoning-alias.js';

export const DASHSCOPE_COMPATIBLE_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
export const DASHSCOPE_FALLBACK_MODEL = 'qwen-plus';

const COMPLETE_TIMEOUT_MS = 60_000;

export interface ResolvedModel {
  bound: BoundModel;
  apiKey: string;
  provider: LlmProvider;
  modelId: string;
  source: 'user' | 'system';
  configId: string | null;
  limits: ModelLimits;
  pricing: TokenPrice | null;
}

export interface CompleteChatInput {
  systemPrompt?: string;
  messages: { role: 'user'; content: string }[];
  timeoutMs?: number;
  maxTokens?: number;
}

export interface CompleteChatResult {
  text: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costEstimate: number;
  usageStatus: 'known' | 'partial' | 'unknown';
}

/** The chosen config is gone or its key cannot be decrypted. Terminal for a conversation turn. */
export class LlmConfigUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigUnavailableError';
  }
}

function providerUrl(provider: LlmProvider, baseUrl: string | null): string {
  return baseUrl && baseUrl.length > 0 ? baseUrl : PROVIDER_BASE_URLS[provider];
}

function limitsFor(provider: LlmProvider, modelId: string): { limits: ModelLimits; pricing: TokenPrice | null } {
  if (provider === 'claude') {
    const entry = claudeCatalogEntry(modelId);
    return {
      limits: { contextWindow: entry.contextWindow, maxOutputTokens: entry.maxOutputTokens },
      pricing: entry.price,
    };
  }
  return { limits: resolveModelLimits(modelId), pricing: null };
}

function pinnedOrCustom(fetchImpl: typeof fetch | undefined, pin?: PinnedFetchOptions): typeof fetch {
  if (fetchImpl) return fetchImpl;
  return (input, init) => pinnedFetch(input, init, pin);
}

/**
 * Explicit key and base URL. Compatible chat for every non-Claude provider, including Gemini and Kimi.
 * Kimi stays on `max_tokens` (native kimiChat emits `max_completion_tokens`).
 */
export function bindProviderModel(input: {
  provider: LlmProvider;
  modelId: string;
  apiKey: string;
  baseUrl: string;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  pin?: PinnedFetchOptions;
}): BoundModel {
  rememberModelSecret(input.apiKey);
  const transport = pinnedOrCustom(input.fetchImpl, input.pin);
  if (input.provider === 'claude') {
    return anthropicMessages.bind({
      model: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      maxOutputTokens: input.maxOutputTokens,
      fetch: transport,
    });
  }
  return openaiCompatibleChat.bind({
    model: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    maxOutputTokens: input.maxOutputTokens,
    maxTokensParam: 'max_tokens',
    includeStreamUsage: true,
    fetch: aliasReasoningFetch(transport),
  });
}

export async function resolvedOf(
  provider: LlmProvider,
  modelId: string,
  apiKey: string,
  baseUrl: string | null,
  source: 'user' | 'system',
  configId: string | null,
  fetchImpl?: typeof fetch,
): Promise<ResolvedModel> {
  const url = providerUrl(provider, baseUrl);
  assertPublicHttpUrl(url, REQUEST_ENDPOINT_CODES);
  const { limits, pricing } = limitsFor(provider, modelId);
  const bound = trackModel(
    bindProviderModel({
      provider,
      modelId,
      apiKey,
      baseUrl: url,
      maxOutputTokens: limits.maxOutputTokens,
      ...(fetchImpl ? { fetchImpl } : {}),
    }),
    { provider, modelId, baseUrl: url },
  );
  return { bound, apiKey, provider, modelId, source, configId, limits, pricing };
}

export async function resolvedFromRow(row: LlmConfigRow, apiKey: string, fetchImpl?: typeof fetch): Promise<ResolvedModel> {
  return resolvedOf(row.provider, row.model, apiKey, row.baseUrl, 'user', row.id, fetchImpl);
}

/** System DashScope binding. Not a fallback for resolveModelFor. */
export async function systemDashscopeModel(): Promise<ResolvedModel> {
  return resolvedOf(
    'dashscope',
    DASHSCOPE_FALLBACK_MODEL,
    config.DASHSCOPE_API_KEY,
    DASHSCOPE_COMPATIBLE_BASE_URL,
    'system',
    null,
  );
}

/**
 * A specific user llm_config, else the user's default.
 * An explicit id that is missing does not fall back to another model.
 * No usable default throws LLM_NOT_CONFIGURED and does not use the system key.
 */
export async function resolveModelFor(
  userId: string,
  configId?: string | null,
  db: Pick<Database, 'select'> = getDb(),
): Promise<ResolvedModel> {
  if (configId) {
    const [chosen] = await db
      .select()
      .from(llmConfigs)
      .where(and(eq(llmConfigs.id, configId), eq(llmConfigs.userId, userId), eq(llmConfigs.purpose, 'chat')))
      .limit(1);
    if (!chosen) throw new LlmConfigUnavailableError('模型配置不存在');
    const chosenKey = decryptSecret(chosen.apiKeyEncrypted);
    if (!chosenKey) throw new LlmConfigUnavailableError('模型密钥无法使用');
    return resolvedFromRow(chosen, chosenKey);
  }
  const [row] = await db
    .select()
    .from(llmConfigs)
    .where(and(eq(llmConfigs.userId, userId), eq(llmConfigs.purpose, 'chat'), eq(llmConfigs.isDefault, true)))
    .limit(1);
  if (!row) throw AppError.of(400, 'LLM_NOT_CONFIGURED');
  const apiKey = decryptSecret(row.apiKeyEncrypted);
  if (!apiKey) throw AppError.of(400, 'LLM_NOT_CONFIGURED');
  return resolvedFromRow(row, apiKey);
}

export function modelResponseError(stopReason: string, detail = ''): AppError {
  return modelStopError(stopReason, detail) ?? AppError.of(502, 'LLM_UNAVAILABLE', detail || undefined);
}

function usageNumbers(result: ModelResult, pricing: TokenPrice | null): Pick<
  CompleteChatResult,
  'promptTokens' | 'completionTokens' | 'totalTokens' | 'costEstimate' | 'usageStatus'
> {
  const usage = result.usage;
  const promptTokens = usage.inputTokens;
  const completionTokens = usage.outputTokens;
  const totalTokens =
    promptTokens != null && completionTokens != null ? promptTokens + completionTokens : null;
  const usageStatus =
    usage.completeness === 'complete' ? 'known' : usage.completeness === 'partial' ? 'partial' : 'unknown';
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    costEstimate: estimateTokenCost(pricing, usage),
    usageStatus,
  };
}

async function generateCompleted(resolved: ResolvedModel, input: CompleteChatInput): Promise<CompleteChatResult> {
  const messages = [
    ...(input.systemPrompt ? [{ role: 'system' as const, content: input.systemPrompt }] : []),
    ...input.messages.map((message) => ({ role: 'user' as const, content: message.content })),
  ];
  const result = await resolved.bound.generate({
    messages,
    signal: AbortSignal.timeout(input.timeoutMs ?? COMPLETE_TIMEOUT_MS),
    ...(typeof input.maxTokens === 'number' ? { maxOutputTokens: input.maxTokens } : {}),
  });
  const stopped = modelStopError(result.finishReason);
  if (stopped) throw stopped;
  const text = result.text.trim();
  if (!text) throw AppError.of(502, 'LLM_UNAVAILABLE');
  return { text, ...usageNumbers(result, resolved.pricing) };
}

export async function completeResolved(
  resolved: ResolvedModel,
  input: CompleteChatInput,
  owner: { userId: string; executionId?: string | null },
): Promise<CompleteChatResult> {
  const nested = currentModelTrace();
  if (nested) return generateCompleted(resolved, input);
  const trace = new ModelTrace('completeChat', owner.userId, [resolved.apiKey], true);
  trace.annotate({
    metadata: {
      provider: resolved.provider,
      model: resolved.modelId,
      source: resolved.source,
      ...(owner.executionId ? { executionId: owner.executionId } : {}),
    },
  });
  return runWithModelTrace(trace, async () => {
    try {
      const payload = await generateCompleted(resolved, input);
      trace.finish('completed', { output: payload.text });
      return payload;
    } catch (err) {
      const mapped = mapModelError(err);
      trace.finish('failed', { error: mapped, stopReason: mapped.code });
      throw mapped;
    }
  });
}
