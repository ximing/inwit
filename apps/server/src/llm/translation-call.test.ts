import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationModelSnapshot } from '@inwit/dto';
const state = vi.hoisted(() => ({
  generate: vi.fn(),
  resolve: vi.fn(),
  limits: { maxOutputTokens: 100, contextWindow: 10_000 },
}));
vi.mock('../net/pinned-fetch.js', () => ({
  pinnedFetch: async (input: string | URL, init: RequestInit | undefined, options?: { onDispatch?: () => void }) => {
    options?.onDispatch?.();
    return globalThis.fetch(input, init);
  },
}));
vi.mock('./models.js', () => ({
  resolvedOf: (...args: unknown[]) => state.resolve(...args),
}));
import { completeTranslation } from './translation-call.js';
import { mergeProviderUsage, UNKNOWN_TRANSLATION_USAGE } from './translation-call-logic.js';
const model: TranslationModelSnapshot = {
  provider: 'openai',
  model: 'test',
  baseUrl: 'https://example.com',
  configId: '00000000-0000-4000-8000-000000000001',
  credentialVersionId: '00000000-0000-4000-8000-000000000002',
};
beforeEach(() => {
  vi.restoreAllMocks();
  state.generate.mockReset();
  state.limits = { maxOutputTokens: 100, contextWindow: 10_000 };
  state.resolve.mockReset().mockImplementation(async (...args: unknown[]) => ({
    limits: state.limits,
    provider: 'openai',
    modelId: 'test',
    apiKey: 'secret',
    bound: {
      generate: (input: unknown) => state.generate(input, args[6]),
      stream: async function* (input: unknown) {
        yield { type: 'response.completed', response: await state.generate(input, args[6]) };
      },
    },
  }));
});
describe('raw provider translation usage', () => {
  it('does not invent zeroes for missing usage or missing counters', () => {
    expect(mergeProviderUsage(UNKNOWN_TRANSLATION_USAGE, {})).toEqual(UNKNOWN_TRANSLATION_USAGE);
    expect(mergeProviderUsage(UNKNOWN_TRANSLATION_USAGE, { usage: { prompt_tokens: 0 } })).toEqual({
      usageStatus: 'partial',
      inputTokens: 0,
      outputTokens: null,
      totalTokens: null,
    });
  });
  it('merges Anthropic message_start/message_delta preserving absent total', () => {
    const start = mergeProviderUsage(UNKNOWN_TRANSLATION_USAGE, {
      message: { usage: { input_tokens: 12, cache_read_input_tokens: 5 } },
    });
    expect(mergeProviderUsage(start, { usage: { output_tokens: 8 } })).toEqual({
      usageStatus: 'partial',
      inputTokens: 17,
      outputTokens: 8,
      totalTokens: null,
    });
  });
  it('never trusts the SDK synthesized zero usage', async () => {
    state.generate.mockResolvedValue({
      text: '译文',
      finishReason: 'stop',
      reasoningText: '',
      toolCalls: [],
    });
    expect(await completeTranslation(model, 'secret', 'source')).toMatchObject({
      status: 'succeeded',
      text: '译文',
      usageStatus: 'unknown',
      inputTokens: null,
    });
  });
  it('captures real SSE usage and retains it on truncation', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            'data: {"usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":11}}\n\n',
          ),
        ),
    );
    state.generate.mockImplementation(async (_input: unknown, fetchImpl: typeof fetch) => {
      await (await fetchImpl('https://example.com')).text();
      return { text: 'partial', finishReason: 'length', reasoningText: '', toolCalls: [] };
    });
    expect(await completeTranslation(model, 'secret', 'source')).toMatchObject({
      status: 'failed',
      errorCode: 'LLM_OUTPUT_TRUNCATED',
      usageStatus: 'known',
      inputTokens: 8,
      outputTokens: 3,
      totalTokens: 11,
    });
    vi.unstubAllGlobals();
  });
  it('blocks SDK automatic HTTP retries and treats outcome as unknown', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('network secret source'));
    vi.stubGlobal('fetch', fetch);
    state.generate.mockImplementation(async (_input: unknown, fetchImpl: typeof fetch) => {
      try {
        await fetchImpl('https://example.com');
      } catch {
        /* The first attempt reached the network. */
      }
      await fetchImpl('https://example.com');
      return { text: '', finishReason: 'stop', reasoningText: '', toolCalls: [] };
    });
    const result = await completeTranslation(model, 'secret', 'source');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'unknown', usageStatus: 'unknown' });
    expect(JSON.stringify(result)).not.toContain('secret');
    vi.unstubAllGlobals();
  });
  it('bounds output by available context and drops optional context instead of reducing it', async () => {
    state.limits = { maxOutputTokens: 10_000, contextWindow: 10_000 };
    state.generate.mockImplementation(async (input: { messages: { content: string }[]; maxOutputTokens?: number }) => {
      expect(input.maxOutputTokens).toBeGreaterThan(8192);
      expect(input.maxOutputTokens).toBeLessThan(10_000);
      const user = input.messages[input.messages.length - 1]!;
      expect(JSON.parse(user.content).context).toBe('');
      return { text: '译文', finishReason: 'stop', reasoningText: '', toolCalls: [] };
    });
    expect(
      await completeTranslation(model, 'secret', 'short source', 'neighbor'.repeat(100)),
    ).toMatchObject({ status: 'succeeded' });
  });
  it('accounts for JSON escapes before accepting input', async () => {
    state.limits = { maxOutputTokens: 8192, contextWindow: 1000 };
    expect(await completeTranslation(model, 'secret', '\u0000'.repeat(500))).toMatchObject({
      status: 'failed',
      errorCode: 'PDF_TRANSLATION_CONTEXT_TOO_LARGE',
    });
    expect(state.generate).not.toHaveBeenCalled();
  });
  it('rejects over-capacity input before any HTTP request', async () => {
    const result = await completeTranslation(model, 'secret', 'x'.repeat(50000));
    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'PDF_TRANSLATION_CONTEXT_TOO_LARGE',
    });
    expect(state.generate).not.toHaveBeenCalled();
  });
});
