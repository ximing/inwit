import { describe, expect, it } from 'vitest';
import { aliasReasoningResponse, aliasReasoningValue } from './reasoning-alias.js';

describe('reasoning alias', () => {
  it('aliases an empty sibling and leaves a real sibling in place', () => {
    const fromNull = aliasReasoningValue({ reasoning_text: 'think', reasoning_content: null }) as {
      reasoning_content: string;
      reasoning_text: string;
    };
    expect(fromNull.reasoning_content).toBe('think');
    expect(fromNull.reasoning_text).toBe('think');
    const fromEmpty = aliasReasoningValue({ reasoning_text: 'think', reasoning_content: '' }) as {
      reasoning_content: string;
      reasoning_text: string;
    };
    expect(fromEmpty.reasoning_content).toBe('think');
    const kept = aliasReasoningValue({
      reasoning_text: 'think',
      reasoning_content: 'already',
    }) as { reasoning_content: string; reasoning_text: string };
    expect(kept.reasoning_content).toBe('already');
    expect(kept.reasoning_text).toBe('think');
  });

  it('emits the first CRLF event before the stream closes', async () => {
    let closeStream!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"reasoning_text":"early"}\r\n\r\n'));
        closeStream = () => {
          controller.close();
        };
      },
    });
    const response = aliasReasoningResponse(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const reader = response.body?.getReader();
    if (!reader) throw new Error('missing body');
    const first = await reader.read();
    const text = new TextDecoder().decode(first.value);
    expect(first.done).toBe(false);
    expect(text).toContain('"reasoning_content":"early"');
    closeStream();
    await reader.read();
    await reader.cancel();
  });

  it('assembles a delimiter split across chunks', async () => {
    let enqueue!: (value: string) => void;
    let closeStream!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        enqueue = (value) => controller.enqueue(encoder.encode(value));
        closeStream = () => controller.close();
      },
    });
    const response = aliasReasoningResponse(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const reader = response.body?.getReader();
    if (!reader) throw new Error('missing body');
    enqueue('data: {"reasoning_text":"split"}\r');
    const pending = reader.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    enqueue('\n\r\n');
    closeStream();
    const first = await pending;
    expect(new TextDecoder().decode(first.value)).toContain('"reasoning_content":"split"');
    await reader.cancel();
  });
});
