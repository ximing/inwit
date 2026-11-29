import { LLM_PROVIDERS, PROVIDER_BASE_URLS, PROVIDER_MODELS, type LlmProvider } from '@inwit/dto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeCatalogEntry } from './model-catalog.js';
import { resolveModelLimits } from './model-limits-logic.js';
import { bindProviderModel, resolvedOf } from './models.js';
import { aliasReasoningValue } from './reasoning-alias.js';

const ENV_KEYS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY'] as const;
const previousEnv = new Map<string, string | undefined>();

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ENV_KEYS) {
    const prior = previousEnv.get(key);
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  }
  previousEnv.clear();
});

function leakEnv(): void {
  for (const key of ENV_KEYS) {
    previousEnv.set(key, process.env[key]);
    process.env[key] = 'env-must-not-leak';
  }
}

function chatStream(delta: Record<string, unknown>) {
  const chunks = [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    },
  ];
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`).join('\n\n') + '\n\ndata: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

describe('provider binds', () => {
  it('routes all 13 providers and a custom base URL without reading vendor env keys', () => {
    leakEnv();
    for (const provider of LLM_PROVIDERS) {
      const baseUrl = provider === 'openai' ? 'https://llm.example/custom/v1' : PROVIDER_BASE_URLS[provider];
      const bound = bindProviderModel({
        provider,
        modelId: PROVIDER_MODELS[provider],
        apiKey: `explicit-${provider}`,
        baseUrl,
        maxOutputTokens: 64,
      });
      const encoded = bound.encode({ messages: [{ role: 'user', content: 'hi' }] });
      const headerBlob = JSON.stringify(encoded.headers);
      expect(headerBlob).toContain(`explicit-${provider}`);
      expect(headerBlob).not.toContain('env-must-not-leak');
      expect(encoded.body).not.toHaveProperty('stream_options');
      if (provider === 'claude') {
        expect(encoded.url).toBe(`${baseUrl.replace(/\/$/, '')}/v1/messages`);
        expect(encoded.headers['x-api-key']).toBe('explicit-claude');
        expect(encoded.url).not.toContain('chat/completions');
      } else {
        expect(encoded.url).toBe(`${baseUrl.replace(/\/$/, '')}/chat/completions`);
        expect(encoded.headers.authorization).toBe(`Bearer explicit-${provider}`);
      }
      if (provider === 'kimi') {
        expect(encoded.body.max_tokens).toBe(64);
        expect(encoded.body.max_completion_tokens).toBeUndefined();
      }
      if (provider === 'gemini') expect(encoded.url).toContain('/v1beta/openai/chat/completions');
    }
  });

  it('asks compatible streams for usage and aliases reasoning_text only when both siblings are absent', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return chatStream({ content: 'ok', reasoning_text: 'hidden thought' });
    });
    const bound = bindProviderModel({
      provider: 'kimi',
      modelId: 'kimi-k3',
      apiKey: 'explicit-kimi',
      baseUrl: 'https://api.moonshot.cn/v1',
      maxOutputTokens: 128,
      fetchImpl,
    });
    const events = [];
    for await (const event of bound.stream({ messages: [{ role: 'user', content: 'hi' }] })) events.push(event);
    expect(bodies[0]?.max_tokens).toBe(128);
    expect(bodies[0]?.max_completion_tokens).toBeUndefined();
    expect(bodies[0]?.stream).toBe(true);
    expect(bodies[0]?.stream_options).toEqual({ include_usage: true });
    const completed = events.find((event) => event.type === 'response.completed');
    expect(completed && completed.type === 'response.completed' ? completed.response.reasoningText : '').toBe(
      'hidden thought',
    );

    const kept = aliasReasoningValue({
      reasoning_text: 'alias-me',
      reasoning_content: 'already-there',
      reasoning: 'also-there',
    }) as { reasoning_content: string; reasoning_text: string };
    expect(kept.reasoning_content).toBe('already-there');
    expect(kept.reasoning_text).toBe('alias-me');
  });

  it('keeps catalog limits and refuses a private custom endpoint', async () => {
    expect(resolveModelLimits('kimi-k3').maxOutputTokens).toBe(131_072);
    expect(resolveModelLimits('glm-5.3-flash').contextWindow).toBe(1_048_576);
    expect(resolveModelLimits('qwen-plus').maxOutputTokens).toBe(32_768);
    expect(resolveModelLimits('qwen3.6-flash').maxOutputTokens).toBe(65_536);
    expect(resolveModelLimits('gpt-4o-mini')).toEqual({ contextWindow: 128_000, maxOutputTokens: 8_192 });
    const sonnet = claudeCatalogEntry('claude-sonnet-4-5');
    expect(sonnet.maxOutputTokens).toBe(64_000);
    expect(sonnet.price.input).toBe(3);
    const unknown = claudeCatalogEntry('claude-not-in-catalog');
    expect(unknown.id).toBe('claude-not-in-catalog');
    expect(unknown.price).toEqual(claudeCatalogEntry('claude-fable-5').price);
    expect(claudeCatalogEntry('claude-haiku-5-5').price.input).toBe(0.1);
    const providers: LlmProvider[] = [...LLM_PROVIDERS];
    expect(providers).toHaveLength(13);
    await expect(
      resolvedOf('openai', 'gpt-4o-mini', 'explicit-user', 'http://127.0.0.1:9/v1', 'user', 'cfg'),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
