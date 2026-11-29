/** Host-facing events. Soil durable events omit tool arguments and model text. */

export interface HostTextBlock {
  type: 'text';
  text: string;
}

export interface HostThinkingBlock {
  type: 'thinking';
  thinking: string;
}

export interface HostToolCallBlock {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: unknown;
}

export type HostContentBlock = HostTextBlock | HostThinkingBlock | HostToolCallBlock;

export type HostStopReason = 'stop' | 'length' | 'toolUse' | 'error' | 'aborted' | 'content_filter';

export interface HostUsage {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning?: number | null;
  totalTokens: number | null;
  cost: { total: number };
}

export interface HostAssistantMessage {
  role: 'assistant';
  content: HostContentBlock[];
  stopReason: HostStopReason;
  errorMessage?: string;
  usage: HostUsage;
  usageStatus: 'known' | 'partial' | 'unknown';
  provider: string;
  model: string;
}

export type HostEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'message_end'; message: HostAssistantMessage }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | {
      type: 'tool_execution_end';
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
    };
