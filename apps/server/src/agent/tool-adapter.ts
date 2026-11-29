import { createHash } from 'node:crypto';
import { type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { StandardSchemaV1 } from '@soiljs/agent';

export interface InwitToolResult {
  content: Array<{ type: 'text'; text: string }>;
  details?: unknown;
  isError?: boolean;
}

export interface InwitTool<T extends TSchema = any> {
  name: string;
  label?: string | undefined;
  description: string;
  parameters: T;
  effect?: 'none' | 'external' | undefined;
  execute: (
    toolCallId: string,
    params: Static<T>,
    signal?: AbortSignal | undefined,
    onUpdate?: ((update: unknown) => void) | undefined,
  ) => Promise<InwitToolResult>;
}

/** Validation the model can correct. External side effects must not use this. */
export class ToolFeedbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolFeedbackError';
  }
}

const READ_ONLY = /^(read_|search_|find_|list_|load_)/;
const MUTATING =
  /^(write_|update_|create_|apply_|place_|link_|split_|attribute_|adjust_|set_document_meta|propose_|submit_)/;

/** Read-only tools stay effect none. Mutating tools are external and are not retried. */
export function effectFor(name: string): 'none' | 'external' {
  if (READ_ONLY.test(name)) return 'none';
  if (MUTATING.test(name)) return 'external';
  return 'external';
}

export function inwitTool<T extends TSchema>(tool: InwitTool<T>): InwitTool<T> {
  return { ...tool, effect: tool.effect ?? effectFor(tool.name) };
}

export function schemaVersion(schema: TSchema): string {
  const canonical = JSON.stringify(JSON.parse(JSON.stringify(schema)) as unknown);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

export function toolSetId(tools: readonly { name: string; version: string }[]): string {
  const fingerprint = [...tools]
    .map((tool) => `${tool.name}@${tool.version}`)
    .sort()
    .join('|');
  return createHash('sha256').update(fingerprint).digest('hex').slice(0, 16);
}

export function standardSchema(schema: TSchema): StandardSchemaV1 {
  return {
    '~standard': {
      version: 1,
      vendor: 'inwit',
      validate(value: unknown) {
        if (Value.Check(schema, value)) return { value };
        const issues = [...Value.Errors(schema, value)].map((issue) => ({
          message: `${issue.path || '/'}: ${issue.message}`,
        }));
        return { issues: issues.length > 0 ? issues : [{ message: 'Invalid tool input' }] };
      },
    },
  };
}

/** Model-visible text. Business details stay on the host result and are not sent raw. */
export function projectToolText(output: unknown): string {
  if (output && typeof output === 'object' && 'content' in output) {
    const content = (output as { content?: unknown }).content;
    if (Array.isArray(content)) {
      return content
        .map((block) => {
          if (!block || typeof block !== 'object' || !('text' in block)) return '';
          return typeof block.text === 'string' ? block.text : '';
        })
        .filter((text) => text.length > 0)
        .join('\n');
    }
  }
  if (typeof output === 'string') return output;
  try {
    return JSON.stringify(output ?? null);
  } catch {
    return String(output);
  }
}
