import type { LlmCapability } from '@inwit/dto';
import { getDb } from '../db/index.js';
import { llmUsageLogs } from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  completeResolved,
  resolveModelFor,
  type CompleteChatInput,
  type CompleteChatResult,
  type ResolvedModel,
} from './models.js';

export function usageLogNumbers(entry: {
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  costEstimate?: number;
  usageStatus?: 'known' | 'partial' | 'unknown';
}): {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costEstimate: number;
  usageStatus: 'known' | 'partial' | 'unknown';
} {
  return {
    promptTokens: entry.promptTokens === undefined ? 0 : entry.promptTokens,
    completionTokens: entry.completionTokens === undefined ? 0 : entry.completionTokens,
    totalTokens: entry.totalTokens === undefined ? 0 : entry.totalTokens,
    costEstimate: entry.costEstimate ?? 0,
    usageStatus: entry.usageStatus ?? 'known',
  };
}

export async function logLlmUsage(entry: {
  userId: string;
  executionId?: string | null;
  provider: string;
  model: string;
  capability: LlmCapability;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  costEstimate?: number;
  usageStatus?: 'known' | 'partial' | 'unknown';
}): Promise<void> {
  try {
    await getDb()
      .insert(llmUsageLogs)
      .values({
        userId: entry.userId,
        executionId: entry.executionId ?? null,
        provider: entry.provider,
        model: entry.model,
        capability: entry.capability,
        // Omitted counts stay 0 for callers that never measured. Explicit null stays null.
        ...usageLogNumbers(entry),
      });
  } catch (err) {
    console.error('llm.usage.log_failed', err);
  }
}

export async function completeChat(
  userId: string,
  input: CompleteChatInput,
  opts: { resolved?: ResolvedModel; executionId?: string | null } = {},
): Promise<CompleteChatResult> {
  const resolved = opts.resolved ?? (await resolveModelFor(userId));
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let totalTokens: number | null = null;
  let costEstimate = 0;
  let usageStatus: CompleteChatResult['usageStatus'] = 'unknown';
  let measured = false;
  try {
    const result = await completeResolved(resolved, input, {
      userId,
      ...(opts.executionId ? { executionId: opts.executionId } : {}),
    });
    measured = true;
    promptTokens = result.promptTokens;
    completionTokens = result.completionTokens;
    totalTokens = result.totalTokens;
    costEstimate = result.costEstimate;
    usageStatus = result.usageStatus;
    return result;
  } catch (err) {
    throw err instanceof AppError ? err : AppError.of(502, 'LLM_UNAVAILABLE');
  } finally {
    await logLlmUsage({
      userId,
      executionId: opts.executionId ?? null,
      provider: resolved.provider,
      model: resolved.modelId,
      capability: 'chat',
      promptTokens,
      completionTokens,
      totalTokens,
      costEstimate,
      usageStatus: measured ? usageStatus : 'unknown',
    });
  }
}
