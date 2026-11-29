import {
  LLM_PROVIDERS,
  PROVIDER_BASE_URLS,
  PROVIDER_LABELS,
  PROVIDER_MODEL_OPTIONS,
  PROVIDER_MODELS,
} from '@inwit/dto';
import { describe, expect, it } from 'vitest';
import { DASHSCOPE_COMPATIBLE_BASE_URL, bindProviderModel } from './models.js';

describe('llm provider catalog', () => {
  it('gives every provider a label, official URL, and a default model that is also a suggestion', () => {
    for (const provider of LLM_PROVIDERS) {
      expect(PROVIDER_LABELS[provider].length).toBeGreaterThan(0);
      expect(PROVIDER_BASE_URLS[provider].startsWith('https://')).toBe(true);
      expect(PROVIDER_MODEL_OPTIONS[provider]).toContain(PROVIDER_MODELS[provider]);
    }
    expect(PROVIDER_BASE_URLS.dashscope).toBe(DASHSCOPE_COMPATIBLE_BASE_URL);
    expect(PROVIDER_BASE_URLS.kimi).toBe('https://api.moonshot.cn/v1');
    expect(PROVIDER_BASE_URLS.gemini).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
    expect(PROVIDER_LABELS.xai).toBe('Grok');
    expect(PROVIDER_LABELS.doubao).toBe('豆包');
  });

  it('sends Kimi max_tokens on a custom base URL', () => {
    const bound = bindProviderModel({
      provider: 'kimi',
      modelId: 'kimi-k3',
      apiKey: 'test-key',
      baseUrl: 'https://proxy.example/v1',
      maxOutputTokens: 128,
    });
    const encoded = bound.encode({ messages: [{ role: 'user', content: 'hi' }] });
    expect(encoded.url).toBe('https://proxy.example/v1/chat/completions');
    expect(encoded.body.max_tokens).toBe(128);
    expect(encoded.body.max_completion_tokens).toBeUndefined();
    expect(bound.model).toBe('kimi-k3');
  });

  it('keeps DashScope and Gemini on the OpenAI-compatible route', () => {
    const dashscope = bindProviderModel({
      provider: 'dashscope',
      modelId: 'qwen-plus',
      apiKey: 'test-key',
      baseUrl: DASHSCOPE_COMPATIBLE_BASE_URL,
      maxOutputTokens: 64,
    });
    const gemini = bindProviderModel({
      provider: 'gemini',
      modelId: 'gemini-2.5-flash',
      apiKey: 'test-key',
      baseUrl: PROVIDER_BASE_URLS.gemini,
      maxOutputTokens: 64,
    });
    expect(dashscope.encode({ messages: [{ role: 'user', content: 'hi' }] }).url).toContain(
      '/compatible-mode/v1/chat/completions',
    );
    expect(gemini.encode({ messages: [{ role: 'user', content: 'hi' }] }).url).toContain('/v1beta/openai');
    expect(gemini.model).toBe('gemini-2.5-flash');
  });
});
