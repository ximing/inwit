import type { ModelUsage } from '@soiljs/models';
import { describe, expect, it } from 'vitest';
import { claudeCatalogEntry, estimateTokenCost } from './model-catalog.js';
import { usageLogNumbers } from './usage.js';

function usage(partial: Partial<ModelUsage>): ModelUsage {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    completeness: 'complete',
    ...partial,
  };
}

describe('usage accounting', () => {
  it('stores omitted counts as zero and keeps an explicit null', () => {
    expect(usageLogNumbers({})).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costEstimate: 0,
      usageStatus: 'known',
    });
    expect(
      usageLogNumbers({
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        usageStatus: 'unknown',
      }),
    ).toEqual({
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      costEstimate: 0,
      usageStatus: 'unknown',
    });
    expect(usageLogNumbers({ promptTokens: 0, usageStatus: 'partial' }).promptTokens).toBe(0);
    expect(usageLogNumbers({ promptTokens: 0, usageStatus: 'partial' }).usageStatus).toBe('partial');
  });

  it('prices Claude from cache-inclusive input without adding the cache subsets again', () => {
    const price = claudeCatalogEntry('claude-sonnet-4-5').price;
    expect(price).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
    const counted = estimateTokenCost(
      price,
      usage({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 200, cacheWriteTokens: 100 }),
    );
    // fresh = 1000 - 200 - 100; do not bill 1000 + 200 + 100 as input.
    expect(counted).toBeCloseTo((700 * 3 + 50 * 15 + 200 * 0.3 + 100 * 3.75) / 1_000_000, 10);
    const nullCache = estimateTokenCost(
      price,
      usage({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null }),
    );
    expect(nullCache).toBeCloseTo((1000 * 3 + 50 * 15) / 1_000_000, 10);
    expect(estimateTokenCost(price, usage({ inputTokens: null, outputTokens: 50 }))).toBe(0);
    expect(estimateTokenCost(null, usage({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 200 }))).toBe(0);
  });
});
