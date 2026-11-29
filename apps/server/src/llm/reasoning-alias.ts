/**
 * `@soiljs/models` reads `reasoning_content ?? reasoning` and drops `reasoning_text`.
 * Copy `reasoning_text` onto `reasoning_content` only when both of those are absent.
 * Existing fields and every other property stay in place.
 */
function hasReasoning(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0;
}

export function aliasReasoningValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => aliasReasoningValue(item));
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) next[key] = aliasReasoningValue(child);
  if (
    hasReasoning(next.reasoning_text) &&
    !hasReasoning(next.reasoning_content) &&
    !hasReasoning(next.reasoning)
  ) {
    next.reasoning_content = next.reasoning_text;
  }
  return next;
}

function aliasJsonText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed === '[DONE]') return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') return text;
    return JSON.stringify(aliasReasoningValue(parsed));
  } catch {
    return text;
  }
}

function aliasSseBlock(block: string): string {
  const lines = block.split(/\r\n|\n|\r/);
  let changed = false;
  const next = lines.map((line) => {
    if (!line.startsWith('data:')) return line;
    const raw = line.slice(5).trim();
    const aliased = aliasJsonText(raw);
    if (aliased === raw) return line;
    changed = true;
    return `data: ${aliased}`;
  });
  return changed ? next.join('\n') : block;
}

const EVENT_DELIMITERS = ['\r\n\r\n', '\n\r\n', '\r\n\n', '\n\n', '\r\r'] as const;

/** Earliest delimiter wins. At the same index the longer delimiter wins. */
function findEventBoundary(buffer: string): { index: number; length: number } | null {
  let best: { index: number; length: number } | null = null;
  for (const delimiter of EVENT_DELIMITERS) {
    const index = buffer.indexOf(delimiter);
    if (index < 0) continue;
    if (!best || index < best.index || (index === best.index && delimiter.length > best.length)) {
      best = { index, length: delimiter.length };
    }
  }
  return best;
}

/** Lossless JSON/SSE body adapter. Non-JSON lines pass through unchanged. */
export function aliasReasoningResponse(response: Response): Response {
  if (!response.body) return response;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType && !/json|event-stream|text\//i.test(contentType)) return response;
  let pending = '';
  const decoder = new TextDecoder();
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        const sse = /event-stream/i.test(contentType) || pending.includes('data:');
        if (!sse) return;
        for (;;) {
          const boundary = findEventBoundary(pending);
          if (!boundary) return;
          const block = pending.slice(0, boundary.index);
          pending = pending.slice(boundary.index + boundary.length);
          controller.enqueue(new TextEncoder().encode(`${aliasSseBlock(block)}\n\n`));
        }
      },
      flush(controller) {
        pending += decoder.decode();
        if (!pending) return;
        const sse = /event-stream/i.test(contentType) || pending.includes('data:');
        const text = sse ? aliasSseBlock(pending) : aliasJsonText(pending);
        controller.enqueue(new TextEncoder().encode(text));
      },
    }),
  );
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Fetch wrapper used by OpenAI-compatible binds. Runs after the caller has seen the raw bytes. */
export function aliasReasoningFetch(inner: typeof fetch): typeof fetch {
  return async (input, init) => aliasReasoningResponse(await inner(input, init));
}
