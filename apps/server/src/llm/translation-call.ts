import type { TranslationModelSnapshot, TranslationUsage } from '@inwit/dto';
import { ModelError } from '@soiljs/models';
import { pinnedFetch } from '../net/pinned-fetch.js';
import { aliasReasoningFetch } from './reasoning-alias.js';
import { mapModelError, TransportAppError } from './model-errors.js';
import { resolvedOf } from './models.js';
import { currentModelTrace, ModelTrace, runWithModelTrace } from './observability.js';
import {
  mergeProviderUsage,
  TRANSLATION_SYSTEM_PROMPT,
  UNKNOWN_TRANSLATION_USAGE,
} from './translation-call-logic.js';

export interface TranslationCallResult extends TranslationUsage {
  status: 'succeeded' | 'failed' | 'unknown';
  text?: string;
  errorCode?: string;
}

function failed(usage: TranslationUsage, errorCode: string): TranslationCallResult {
  return { status: 'failed', errorCode, ...usage };
}

/**
 * One Soil call. The raw response is tapped before reasoning aliasing so usage
 * stays on the provider's own counters, including Anthropic's split input.
 */
export async function completeTranslation(
  snapshot: TranslationModelSnapshot,
  apiKey: string,
  sourceText: string,
  contextText = '',
  onDraft?: (text: string) => void,
  userId?: string,
): Promise<TranslationCallResult> {
  const nested = currentModelTrace();
  if (nested) return translate(snapshot, apiKey, sourceText, contextText, onDraft, nested, false);
  const owner = userId?.trim() ? userId.trim() : 'unattributed';
  const trace = new ModelTrace('translation-call', owner, [apiKey], true);
  return runWithModelTrace(trace, () => translate(snapshot, apiKey, sourceText, contextText, onDraft, trace, true));
}

function httpStatusOf(err: unknown): number | undefined {
  if (err instanceof ModelError && typeof err.statusCode === 'number') return err.statusCode;
  if (err instanceof TransportAppError && typeof err.statusCode === 'number') return err.statusCode;
  return undefined;
}

async function translate(
  snapshot: TranslationModelSnapshot,
  apiKey: string,
  sourceText: string,
  contextText: string,
  onDraft: ((text: string) => void) | undefined,
  trace: ModelTrace,
  ownsTrace: boolean,
): Promise<TranslationCallResult> {
  const end = (status: 'completed' | 'failed', error?: unknown, stopReason?: string) => {
    if (!ownsTrace) return;
    trace.finish(status, { ...(error !== undefined ? { error } : {}), ...(stopReason ? { stopReason } : {}) });
  };
  let usage: TranslationUsage = { ...UNKNOWN_TRANSLATION_USAGE };
  let requested = false;
  let responseStatus: number | undefined;
  try {
    const observed = async (input: string | URL | { url: string }, init?: RequestInit) => {
      if (requested) throw new Error('PDF_TRANSLATION_REDISPATCH_BLOCKED');
      const response = await pinnedFetch(input, init, {
        onDispatch() {
          requested = true;
        },
      });
      responseStatus = response.status;
      if (!response.body) return response;
      let pending = '';
      const decoder = new TextDecoder();
      const inspect = (line: string) => {
        const raw = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
        if (!raw || raw === '[DONE]') return;
        try {
          usage = mergeProviderUsage(usage, JSON.parse(raw) as unknown);
        } catch {
          /* Partial SSE lines contain no usage. */
        }
      };
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            pending += decoder.decode(chunk, { stream: true });
            let index = pending.indexOf('\n');
            while (index >= 0) {
              inspect(pending.slice(0, index));
              pending = pending.slice(index + 1);
              index = pending.indexOf('\n');
            }
            controller.enqueue(chunk);
          },
          flush() {
            pending += decoder.decode();
            inspect(pending);
          },
        }),
      );
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
    const fetchImpl = snapshot.provider === 'claude' ? observed : aliasReasoningFetch(observed);
    const resolved = await resolvedOf(
      snapshot.provider,
      snapshot.model,
      apiKey,
      snapshot.baseUrl,
      'user',
      snapshot.configId,
      fetchImpl,
    );
    const estimate = (value: string) =>
      Math.ceil(
        (value.match(/[\x00-\x7F]/g)?.length ?? 0) / 3 + (value.match(/[^\x00-\x7F]/gu)?.length ?? 0) * 1.5,
      );
    const inputTokens = (context: string) =>
      estimate(JSON.stringify({ context, target: sourceText })) + estimate(TRANSLATION_SYSTEM_PROMPT) + 128;
    const requiredInput = inputTokens('');
    const maxTokens = Math.min(resolved.limits.maxOutputTokens, resolved.limits.contextWindow - requiredInput);
    if (maxTokens <= 0) {
      end('failed', undefined, 'PDF_TRANSLATION_CONTEXT_TOO_LARGE');
      return failed(usage, 'PDF_TRANSLATION_CONTEXT_TOO_LARGE');
    }
    let context = contextText;
    if (inputTokens(context) + maxTokens > resolved.limits.contextWindow) context = '';
    const messages = [
      { role: 'system' as const, content: TRANSLATION_SYSTEM_PROMPT },
      { role: 'user' as const, content: JSON.stringify({ context, target: sourceText }) },
    ];
    const signal = AbortSignal.timeout(60_000);
    trace.annotate({ metadata: { provider: snapshot.provider, model: snapshot.model } });
    if (!onDraft) {
      const result = await resolved.bound.generate({ messages, maxOutputTokens: maxTokens, signal });
      const settled = settle(result.finishReason, result.text, usage, responseStatus, requested);
      end(settled.status === 'succeeded' ? 'completed' : 'failed', undefined, settled.errorCode ?? result.finishReason);
      return settled;
    }
    let text = '';
    let finish = 'unknown';
    for await (const event of resolved.bound.stream({ messages, maxOutputTokens: maxTokens, signal })) {
      if (event.type === 'text.delta') {
        text += event.delta;
        onDraft(text);
      } else if (event.type === 'response.completed') {
        text = event.response.text;
        finish = event.response.finishReason;
      }
    }
    const settled = settle(finish, text, usage, responseStatus, requested);
    end(settled.status === 'succeeded' ? 'completed' : 'failed', undefined, settled.errorCode ?? finish);
    return settled;
  } catch (err) {
    if (err instanceof Error && err.message === 'PDF_TRANSLATION_REDISPATCH_BLOCKED') {
      end('failed', err, 'PDF_TRANSLATION_REDISPATCH_BLOCKED');
      return {
        status: requested ? 'unknown' : 'failed',
        errorCode: 'PDF_TRANSLATION_REDISPATCH_BLOCKED',
        ...usage,
      };
    }
    const app = mapModelError(err);
    const http = httpStatusOf(err) ?? (typeof responseStatus === 'number' && responseStatus >= 400 ? responseStatus : undefined);
    if (typeof http === 'number' && http >= 400) {
      const errorCode = http === 401 || http === 403 ? 'LLM_AUTH_FAILED' : 'LLM_UNAVAILABLE';
      end('failed', app, errorCode);
      return failed(usage, errorCode);
    }
    if (app.code === 'LLM_TIMEOUT' || (err instanceof ModelError && (err.code === 'aborted' || err.code === 'timeout'))) {
      end('failed', app, 'aborted');
      return { status: 'unknown', errorCode: 'LLM_TIMEOUT', ...usage };
    }
    end('failed', app);
    return {
      status: requested ? 'unknown' : 'failed',
      errorCode: app.code === 'LLM_AUTH_FAILED' ? 'LLM_AUTH_FAILED' : 'LLM_UNAVAILABLE',
      ...usage,
    };
  }
}

function settle(
  finishReason: string,
  text: string,
  usage: TranslationUsage,
  responseStatus: number | undefined,
  requested: boolean,
): TranslationCallResult {
  if (finishReason === 'length') return failed(usage, 'LLM_OUTPUT_TRUNCATED');
  if (finishReason === 'aborted') return { status: 'unknown', errorCode: 'LLM_TIMEOUT', ...usage };
  if (finishReason === 'error' || finishReason === 'content_filter') {
    return {
      status: responseStatus && responseStatus >= 400 ? 'failed' : requested ? 'unknown' : 'failed',
      errorCode: responseStatus === 401 || responseStatus === 403 ? 'LLM_AUTH_FAILED' : 'LLM_UNAVAILABLE',
      ...usage,
    };
  }
  const trimmed = text.trim();
  if (!trimmed || finishReason !== 'stop') return failed(usage, 'PDF_TRANSLATION_INVALID_OUTPUT');
  return { status: 'succeeded', text: trimmed, ...usage };
}
