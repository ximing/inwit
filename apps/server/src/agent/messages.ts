import type { HostAssistantMessage } from './host-events.js';

export function isAssistantMessage(message: unknown): message is HostAssistantMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'role' in message &&
    (message as { role?: unknown }).role === 'assistant' &&
    'usage' in message &&
    'content' in message
  );
}

/** Concatenate nonempty assistant text across the run and its nudge. Thinking is omitted. */
export function extractAssistantText(messages: readonly unknown[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (!isAssistantMessage(message)) continue;
    const text = message.content
      .filter((block) => block.type === 'text' && block.text.trim().length > 0)
      .map((block) => (block.type === 'text' ? block.text.trim() : ''))
      .join('\n')
      .trim();
    if (text.length > 0) parts.push(text);
  }
  return parts.join('\n\n').trim();
}
