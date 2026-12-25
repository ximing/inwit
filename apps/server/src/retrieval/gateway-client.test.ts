import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createEmbeddingClient } from './embedding.js';
import { createRerankClient } from './rerank.js';

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('inwit retrieval via New API', () => {
  it('posts embeddings to the gateway and checks the configured dimension', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        data: [{ index: 0, embedding: [1, 2, 3] }],
        usage: { prompt_tokens: 4, input_tokens: 0, total_tokens: 4 },
      }),
    );
    const client = createEmbeddingClient({
      apiKey: 'gw-test',
      baseUrl: 'https://llm-api.aimo.plus/v1/',
      model: 'qwen3-vl-embedding',
      dimensions: 3,
    });
    await expect(client.embedTexts(['ping'])).resolves.toEqual([[1, 2, 3]]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://llm-api.aimo.plus/v1/embeddings');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'qwen3-vl-embedding',
      input: ['ping'],
      dimensions: 3,
    });
  });

  it('keeps the native DashScope embedding path for other hosts', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        output: { embeddings: [{ index: 0, embedding: [1, 2, 3], type: 'text' }] },
        usage: { input_tokens: 7 },
      }),
    );
    const client = createEmbeddingClient({
      apiKey: 'sk-test',
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      model: 'qwen3-vl-embedding',
      dimensions: 3,
    });
    await expect(client.embedTexts(['ping'])).resolves.toEqual([[1, 2, 3]]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding',
    );
  });

  it('posts rerank to the gateway and reads top-level results', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        results: [{ index: 1, relevance_score: 0.2 }, { index: 0, relevance_score: 0.8 }],
        usage: { prompt_tokens: 9 },
      }),
    );
    const client = createRerankClient({
      apiKey: 'gw-test',
      baseUrl: 'https://llm-api.aimo.plus/v1',
      model: 'qwen3.7-text-rerank',
    });
    await expect(client.rerankTexts('ping', ['a', 'b'], 2)).resolves.toEqual([
      { index: 1, score: 0.2 },
      { index: 0, score: 0.8 },
    ]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://llm-api.aimo.plus/v1/rerank');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'qwen3.7-text-rerank',
      query: 'ping',
      documents: ['a', 'b'],
      top_n: 2,
    });
  });
});
