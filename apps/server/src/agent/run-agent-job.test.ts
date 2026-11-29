import { readFileSync } from 'node:fs';
import { Type } from '@sinclair/typebox';
import type { BoundModel } from '@soiljs/models';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { failureDisposition } from '../jobs/queue-logic.js';
import { fakeResolvedModel, type FakeModelScript } from '../testkit/fake-model.js';
import { extractAssistantText } from './messages.js';
import { resetRuntimeForTests } from './runtime-host.js';
import { runAgentJob } from './run-agent-job.js';
import { AgentTerminalError } from './terminal-error.js';
import type { InwitTool } from './tool-adapter.js';

const holders = vi.hoisted(() => ({
  model: null as unknown,
  running: true,
  finishes: [] as Array<{ status: string; resultSummary: string | null; error?: string | null }>,
}));

vi.mock('../jobs/heartbeat.js', () => ({
  heartbeatJob: async () => undefined,
  isJobRunning: async () => holders.running,
}));

vi.mock('./executions.js', () => ({
  startExecution: async () => 'exec-1',
  finishExecution: async (input: { status: string; resultSummary: string | null; error?: string | null }) => {
    holders.finishes.push(input);
  },
  saveExecutionSteps: async () => undefined,
  saveExecutionTurns: async () => undefined,
  summarizeValue: () => 'summary',
  measureValue: () => 1,
}));

vi.mock('../llm/models.js', () => ({
  resolveModelFor: async () => {
    if (!holders.model) throw new Error('test model missing');
    return holders.model;
  },
  LlmConfigUnavailableError: class LlmConfigUnavailableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'LlmConfigUnavailableError';
    }
  },
  modelResponseError: (_reason: string, detail = '') => new AppError(502, 'LLM_UNAVAILABLE', detail || 'unavailable'),
}));

vi.mock('../llm/usage.js', () => ({
  logLlmUsage: async () => undefined,
}));

vi.mock('../llm/observability.js', () => ({
  ModelTrace: class ModelTrace {
    spans: Array<{ spanId: string; kind: string; attributes?: Record<string, unknown> }> = [];
    secrets: readonly string[];
    constructor(_name: string, _userId: string, secrets: readonly string[] = []) {
      this.secrets = secrets;
    }
    annotate() {}
    add(span: { spanId: string; kind: string; attributes?: Record<string, unknown> }) {
      this.spans.push(span);
    }
    finish() {}
  },
  runWithModelTrace: <T>(_trace: unknown, fn: () => T) => fn(),
  withTraceParent: <T>(_parent: string, fn: () => T) => fn(),
  scrub: <T>(value: T) => value,
  initializeObservability: () => undefined,
  flushObservability: async () => undefined,
  closeObservability: async () => undefined,
  rebindCloudConnector: async () => undefined,
  currentModelTrace: () => undefined,
  rememberModelSecret: () => undefined,
  resetObservabilityForTests: () => undefined,
}));

const job = {
  id: 'job-1',
  userId: 'user-1',
  type: 'chat',
  status: 'running',
  payload: {},
  runAt: new Date(),
  finishedAt: null,
  attempts: 0,
  lastError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as JobRow;

const readNote: InwitTool = {
  name: 'read_note',
  description: '读取笔记',
  parameters: Type.Object({}),
  execute: async () => ({ content: [{ type: 'text', text: 'noted-body' }] }),
};

function source(name: string): string {
  return readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
}

function useScript(script: FakeModelScript): void {
  holders.model = fakeResolvedModel(script);
}

function hangModel(): void {
  const base = fakeResolvedModel(() => ({ text: 'late' }));
  const bound: BoundModel = {
    ...base.bound,
    stream(request) {
      return {
        async *[Symbol.asyncIterator]() {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 30_000);
            const abort = () => {
              clearTimeout(timer);
              reject(request.signal?.reason ?? new Error('aborted'));
            };
            if (request.signal?.aborted) abort();
            else request.signal?.addEventListener('abort', abort, { once: true });
          });
          throw new Error('hanging model resumed without an abort');
        },
      };
    },
  };
  holders.model = { ...base, bound };
}

afterEach(async () => {
  holders.model = null;
  holders.running = true;
  holders.finishes = [];
  await resetRuntimeForTests();
});

describe('runAgentJob', () => {
  it('keeps each task on its own turn budget', () => {
    expect(source('digest.ts')).toContain('maxTurns: 72');
    expect(source('chat.ts')).toContain('maxTurns: 32');
    expect(source('evolve.ts')).toContain('maxTurns: 32');
    expect(source('analyze.ts')).toContain('maxTurns: 40');
    expect(source('weekly.ts')).toContain('const MAX_TURNS = 16');
    expect(source('conversation.ts')).toContain('maxTurns: 12');
    expect(source('selection.ts')).toContain('maxTurns: 1');
    expect(source('concept-practice.ts')).toContain('maxTurns: 6');
    expect(source('memory-organize.ts')).toContain('maxTurns: 24');
    expect(source('concept-extract.ts')).toContain('maxTurns: Math.max(8, shards.length * 3 + 4)');
    expect(source('run-agent-job.ts')).not.toContain('maxToolCalls:');
    expect(source('run-agent-job.ts')).not.toContain('maxModelCalls:');
  });

  it('stops at the host turn cap, then nudges with the committed tool history', async () => {
    let calls = 0;
    useScript(() => {
      calls += 1;
      return { toolCalls: [{ name: 'read_note', arguments: {} }] };
    });
    await runAgentJob({
      job,
      agentType: 'chat',
      systemPrompt: '系统',
      userPrompt: '只跑两轮',
      tools: [readNote],
      maxTurns: 2,
    });
    expect(calls).toBe(2);

    useScript((messages) => {
      const blob = JSON.stringify(messages);
      if (blob.includes('请补结论')) {
        if (!blob.includes('noted-body')) return { errorMessage: 'prelude dropped the tool result' };
        return { text: '结论已经补上' };
      }
      return { text: '先看笔记', toolCalls: [{ name: 'read_note', arguments: {} }] };
    });
    let seen = '';
    await runAgentJob({
      job,
      agentType: 'digest',
      systemPrompt: '系统',
      userPrompt: '整理',
      tools: [readNote],
      maxTurns: 1,
      verify: async ({ messages }) => {
        seen = extractAssistantText(messages);
        if (!seen.includes('结论已经补上')) throw new Error('还没有结论');
        return 'cards=1';
      },
      nudgePrompt: '请补结论',
    });
    expect(seen).toContain('先看笔记');
    expect(seen).toContain('结论已经补上');
    expect(holders.finishes.at(-1)).toMatchObject({ status: 'done', resultSummary: 'cards=1' });
  });

  it('salvages a timeout and does not salvage an explicit cancel', async () => {
    hangModel();
    await runAgentJob({
      job,
      agentType: 'chat',
      systemPrompt: '系统',
      userPrompt: '慢',
      tools: [],
      timeoutMs: 40,
      verify: async ({ salvaging }) => (salvaging ? 'kept' : null),
    });
    expect(holders.finishes.some((row) => row.status === 'done' && row.resultSummary?.includes('salvaged=1'))).toBe(
      true,
    );

    holders.finishes = [];
    holders.running = false;
    hangModel();
    await expect(
      runAgentJob({
        job,
        agentType: 'chat',
        systemPrompt: '系统',
        userPrompt: '取消',
        tools: [],
        timeoutMs: 10_000,
        verify: async () => {
          throw new Error('explicit cancel must not verify');
        },
      }),
    ).rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
    expect(holders.finishes.some((row) => row.status === 'done')).toBe(false);
    expect(holders.finishes.some((row) => row.status === 'failed')).toBe(true);
  }, 8_000);

  it('does not treat content filtering or an uncertain write as a successful verify', async () => {
    useScript(() => ({ text: '被拦住', finishReason: 'content_filter' }));
    await expect(
      runAgentJob({
        job,
        agentType: 'chat',
        systemPrompt: '系统',
        userPrompt: '问',
        tools: [],
        verify: async () => 'should-not-run',
      }),
    ).rejects.toBeInstanceOf(AppError);

    let writes = 0;
    const writeCard: InwitTool = {
      name: 'write_card',
      description: '写卡片',
      parameters: Type.Object({}),
      execute: async () => {
        writes += 1;
        throw new Error('failed to insert card');
      },
    };
    useScript(() => ({ toolCalls: [{ name: 'write_card', arguments: {} }] }));
    let caught: unknown;
    try {
      await runAgentJob({
        job,
        agentType: 'chat',
        systemPrompt: '系统',
        userPrompt: '写',
        tools: [writeCard],
        maxTurns: 2,
        verify: async () => 'should-not-run',
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AgentTerminalError);
    expect(failureDisposition(caught, 1, 4)).toBe('terminal');
    const summary = (caught as AgentTerminalError).resultSummary ?? '';
    expect(summary).toContain('status=waiting_resolution');
    expect(summary).toContain('executionId=exec-1');
    expect(summary).toContain('sessionId=');
    expect(summary).toContain('turnId=');
    expect(writes).toBe(1);
    expect(holders.finishes.some((row) => row.resultSummary?.includes('status=waiting_resolution'))).toBe(true);
    expect(holders.finishes.some((row) => row.status === 'done')).toBe(false);
  });
});
