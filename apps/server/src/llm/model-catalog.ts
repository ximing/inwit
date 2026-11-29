import type { ModelUsage } from '@soiljs/models';

/** Per-million USD prices copied from pi-ai 1.1.0 `anthropicProvider().getModels()`. */
export interface TokenPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ClaudeCatalogEntry {
  id: string;
  contextWindow: number;
  maxOutputTokens: number;
  price: TokenPrice;
}

/**
 * Snapshot order matches the installed pi-ai 1.1.0 catalog.
 * An unknown Claude id keeps the caller's model id and clones the first row, as pi did.
 */
export const CLAUDE_CATALOG: readonly ClaudeCatalogEntry[] = [
  { id: 'claude-fable-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 } },
  { id: 'claude-fable-5-1', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 } },
  { id: 'claude-haiku-4-5', contextWindow: 200_000, maxOutputTokens: 64_000, price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } },
  { id: 'claude-haiku-4-5-20251001', contextWindow: 200_000, maxOutputTokens: 64_000, price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } },
  { id: 'claude-haiku-5-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  { id: 'claude-opus-4-5', contextWindow: 200_000, maxOutputTokens: 64_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-4-5-20251101', contextWindow: 200_000, maxOutputTokens: 64_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-4-6', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-4-7', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-4-8', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { id: 'claude-opus-5-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  { id: 'claude-sonnet-4-5', contextWindow: 1_000_000, maxOutputTokens: 64_000, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  { id: 'claude-sonnet-4-5-20250929', contextWindow: 1_000_000, maxOutputTokens: 64_000, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  { id: 'claude-sonnet-4-6', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  { id: 'claude-sonnet-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } },
  { id: 'claude-sonnet-5-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } },
];

export const CLAUDE_BASE_URL = 'https://api.anthropic.com';

const ZERO_PRICE: TokenPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function claudeCatalogEntry(modelId: string): ClaudeCatalogEntry {
  const exact = CLAUDE_CATALOG.find((entry) => entry.id === modelId);
  if (exact) return exact;
  const first = CLAUDE_CATALOG[0];
  if (!first) {
    return { id: modelId, contextWindow: 200_000, maxOutputTokens: 8_192, price: ZERO_PRICE };
  }
  return { ...first, id: modelId };
}

/**
 * `inputTokens` already includes cache read and cache write.
 * Subtract only the subsets that are actually numbers. Null is not zero.
 * Generic compatible providers stay at zero; there is no daily monetary budget.
 */
export function estimateTokenCost(pricing: TokenPrice | null, usage: ModelUsage): number {
  if (!pricing) return 0;
  if (usage.inputTokens == null || usage.outputTokens == null) return 0;
  let fresh = usage.inputTokens;
  if (typeof usage.cacheReadTokens === 'number') fresh -= usage.cacheReadTokens;
  if (typeof usage.cacheWriteTokens === 'number') fresh -= usage.cacheWriteTokens;
  if (fresh < 0) fresh = 0;
  const dollars = (tokens: number, perMillion: number) => (tokens * perMillion) / 1_000_000;
  return (
    dollars(fresh, pricing.input) +
    dollars(usage.outputTokens, pricing.output) +
    (typeof usage.cacheReadTokens === 'number' ? dollars(usage.cacheReadTokens, pricing.cacheRead) : 0) +
    (typeof usage.cacheWriteTokens === 'number' ? dollars(usage.cacheWriteTokens, pricing.cacheWrite) : 0)
  );
}
