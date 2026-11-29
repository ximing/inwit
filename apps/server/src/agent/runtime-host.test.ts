import { Type } from '@sinclair/typebox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeModelCalls, trackModel } from '../llm/model-transport.js';
import { ModelTrace, resetObservabilityForTests, runWithModelTrace } from '../llm/observability.js';
import { fakeBoundModel } from '../testkit/fake-model.js';
import { ToolFeedbackError, type InwitTool } from './tool-adapter.js';
import {
  closeRuntime,
  cloudCommandDecision,
  committedPrelude,
  hostBookkeepingForTests,
  resetRuntimeForTests,
  runHostTurn,
  setRotationThresholdForTests,
  withBusinessRun,
  type HostTurnInput,
} from './runtime-host.js';

vi.mock('../config.js', () => ({
  config: {
    AF_CLOUD_ENABLED: 'false',
    AF_CLOUD_ENDPOINT: 'https://af.aimo.plus',
    JWT_SECRET: 'runtime-host-test-jwt-secret',
  },
}));

const emptyParams = Type.Object({});

function tool(name: string, execute: InwitTool['execute']): InwitTool {
  return { name, description: name, parameters: emptyParams, execute };
}

function input(
  partial: Omit<HostTurnInput, 'trace' | 'pricing' | 'provider' | 'modelId' | 'instructions'> & {
    instructions?: string;
    trace?: HostTurnInput['trace'];
  },
): HostTurnInput {
  const { trace, ...rest } = partial;
  return {
    provider: 'dashscope',
    modelId: 'fake-model',
    pricing: null,
    instructions: rest.instructions ?? '测试指令',
    ...rest,
    trace: trace ?? new ModelTrace('host-test', 'user-a', []),
  };
}

afterEach(async () => {
  await resetRuntimeForTests();
  resetObservabilityForTests();
});

describe('runtime host', () => {
  it('rejects cloud console commands and runs tools one at a time', async () => {
    expect(cloudCommandDecision('cloud_console')).toEqual({
      allowed: false,
      reason: 'cloud console commands are disabled',
    });
    expect(cloudCommandDecision('local_api')).toEqual({ allowed: true });
    const order: string[] = [];
    let releaseA: (() => void) | undefined;
    let startedA: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const started = new Promise<void>((resolve) => {
      startedA = resolve;
    });
    const pending = runHostTurn(
      input({
        prompt: 'read both',
        maxIterations: 4,
        tools: [
          tool('read_a', async () => {
            order.push('start-a');
            startedA?.();
            await gate;
            order.push('end-a');
            return { content: [{ type: 'text', text: 'alpha' }] };
          }),
          tool('read_b', async () => {
            order.push('b');
            return { content: [{ type: 'text', text: 'beta' }] };
          }),
        ],
        model: fakeBoundModel((messages) => {
          const blob = JSON.stringify(messages);
          if (!blob.includes('alpha')) return { toolCalls: [{ name: 'read_a', arguments: {} }] };
          if (!blob.includes('beta')) return { toolCalls: [{ name: 'read_b', arguments: {} }] };
          return { text: 'both done' };
        }),
      }),
    );
    await started;
    expect(order).toEqual(['start-a']);
    releaseA?.();
    const result = await pending;
    expect(order).toEqual(['start-a', 'end-a', 'b']);
    expect(result.outcome.status).toBe('completed');
    expect(result.messages.map((message) => message.content.find((block) => block.type === 'text'))).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: 'both done' })]),
    );
  });

  it('replays a capped turn into a fresh nudge session and keeps every assistant text', async () => {
    const shared = {
      tools: [
        tool('read_note', async () => ({ content: [{ type: 'text', text: 'noted-body' }] })),
      ],
      model: fakeBoundModel((messages) => {
        const blob = JSON.stringify(messages);
        if (blob.includes('请补结论')) {
          if (!blob.includes('noted-body')) return { errorMessage: 'prelude dropped the tool result' };
          return { text: '结论已经补上' };
        }
        return { text: '先看笔记', toolCalls: [{ name: 'read_note', arguments: {} }] };
      }),
    };
    const first = await runHostTurn(input({ prompt: '整理笔记', maxIterations: 1, ...shared }));
    expect(first.capped).toBe(true);
    expect(first.outcome.status).toBe('failed');
    expect(first.outcome.stopReason).toBe('max_iterations');
    const prelude = await committedPrelude(first.turnId);
    expect(JSON.stringify(prelude)).toContain('noted-body');
    const nudge = await runHostTurn(
      input({ prompt: '请补结论', maxIterations: 1, resumePrelude: prelude, ...shared }),
    );
    expect(nudge.outcome.status).toBe('completed');
    expect(nudge.sessionId).not.toBe(first.sessionId);
    const texts = [...first.messages, ...nudge.messages]
      .flatMap((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text));
    expect(texts).toEqual(expect.arrayContaining(['先看笔记', '结论已经补上']));
  });

  it('keeps truncated prose and does not run the tool call that arrived with it', async () => {
    let ran = false;
    const result = await runHostTurn(
      input({
        prompt: '写一段',
        maxIterations: 4,
        tools: [
          tool('write_note', async () => {
            ran = true;
            return { content: [{ type: 'text', text: 'wrote' }] };
          }),
        ],
        model: fakeBoundModel(() => ({
          text: '半截正文',
          finishReason: 'length',
          toolCalls: [{ name: 'write_note', arguments: {} }],
        })),
      }),
    );
    expect(ran).toBe(false);
    expect(result.outcome.status).toBe('completed');
    expect(result.outcome.stopReason).toBe('max_tokens');
    expect(result.messages[0]?.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'text', text: '半截正文' })]),
    );
  });

  it('shows a not-found tool error to the model and pauses on an uncertain external write', async () => {
    const recovered = await runHostTurn(
      input({
        prompt: '找文档',
        maxIterations: 3,
        tools: [
          tool('read_doc', async () => {
            throw new Error('document not found');
          }),
        ],
        model: fakeBoundModel((messages) => {
          if (JSON.stringify(messages).includes('Error: document not found')) return { text: '改去问别的' };
          return { toolCalls: [{ name: 'read_doc', arguments: {} }] };
        }),
      }),
    );
    expect(recovered.outcome.status).toBe('completed');
    expect(JSON.stringify(recovered.messages)).toContain('改去问别的');

    const paused = await runHostTurn(
      input({
        prompt: '写卡片',
        maxIterations: 2,
        tools: [
          tool('write_card', async () => {
            throw new Error('failed to insert card');
          }),
        ],
        model: fakeBoundModel(() => ({ toolCalls: [{ name: 'write_card', arguments: {} }] })),
      }),
    );
    expect(paused.outcome.status).toBe('waiting_resolution');
  });

  it('cancels a turn that is already aborted and keeps two users apart', async () => {
    const cancelled = await runHostTurn(
      input({
        prompt: '停',
        maxIterations: 2,
        signal: AbortSignal.abort(),
        tools: [],
        model: fakeBoundModel(() => ({ text: 'should not land' })),
      }),
    );
    expect(cancelled.outcome.status).toBe('cancelled');

    const [alpha, beta] = await Promise.all([
      runHostTurn(
        input({
          prompt: 'alpha-only',
          maxIterations: 1,
          tools: [],
          model: fakeBoundModel((messages) => ({
            text: JSON.stringify(messages).includes('beta-only') ? 'leaked-beta' : 'done-alpha',
          })),
        }),
      ),
      runHostTurn(
        input({
          prompt: 'beta-only',
          maxIterations: 1,
          tools: [],
          model: fakeBoundModel((messages) => ({
            text: JSON.stringify(messages).includes('alpha-only') ? 'leaked-alpha' : 'done-beta',
          })),
        }),
      ),
    ]);
    expect(JSON.stringify(alpha.messages)).toContain('done-alpha');
    expect(JSON.stringify(alpha.messages)).not.toContain('leaked-beta');
    expect(JSON.stringify(beta.messages)).toContain('done-beta');
    expect(JSON.stringify(beta.messages)).not.toContain('leaked-alpha');
  });

  it('keeps a capped turn prelude across the rotation boundary until the business run settles', async () => {
    setRotationThresholdForTests(1);
    const shared = {
      tools: [tool('read_note', async () => ({ content: [{ type: 'text', text: 'noted-body' }] }))],
      model: fakeBoundModel((messages) => {
        const blob = JSON.stringify(messages);
        if (blob.includes('请补结论')) {
          if (!blob.includes('noted-body')) return { errorMessage: 'prelude dropped the tool result' };
          return { text: '结论已经补上' };
        }
        return { text: '先看笔记', toolCalls: [{ name: 'read_note', arguments: {} }] };
      }),
    };
    await withBusinessRun(async () => {
      const first = await runHostTurn(input({ prompt: '整理笔记', maxIterations: 1, ...shared }));
      expect(first.capped).toBe(true);
      const prelude = await committedPrelude(first.turnId);
      expect(JSON.stringify(prelude)).toContain('noted-body');
      const nudge = await runHostTurn(
        input({ prompt: '请补结论', maxIterations: 1, resumePrelude: prelude, ...shared }),
      );
      expect(nudge.outcome.status).toBe('completed');
      expect(JSON.stringify(nudge.messages)).toContain('结论已经补上');
      expect(hostBookkeepingForTests().preludes).toBeGreaterThan(0);
    });
    expect(hostBookkeepingForTests()).toMatchObject({ preludes: 0, nudges: 0, leases: 0 });
  });

  it('does not settle a cancelled turn before the in-flight write handler finishes', async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const startedP = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finished = false;
    let writes = 0;
    const controller = new AbortController();
    const pending = runHostTurn(
      input({
        prompt: '写',
        maxIterations: 2,
        signal: controller.signal,
        tools: [
          tool('write_card', async () => {
            started();
            await gate;
            finished = true;
            writes += 1;
            return { content: [{ type: 'text', text: 'wrote' }] };
          }),
        ],
        model: fakeBoundModel(() => ({ toolCalls: [{ name: 'write_card', arguments: {} }] })),
      }),
    );
    await startedP;
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 40));
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(finished).toBe(false);
    expect(writes).toBe(0);
    release();
    await pending;
    expect(finished).toBe(true);
    expect(writes).toBe(1);
    expect(settled).toBe(true);
  });

  it('feeds a pre-write ToolFeedbackError back and stops a plain external throw', async () => {
    const corrected = await runHostTurn(
      input({
        prompt: '出题',
        maxIterations: 3,
        tools: [
          tool('write_questions', async () => {
            throw new ToolFeedbackError('新题型必须和已有题不同');
          }),
        ],
        model: fakeBoundModel((messages) => {
          if (JSON.stringify(messages).includes('新题型必须和已有题不同')) return { text: '已改正' };
          return { toolCalls: [{ name: 'write_questions', arguments: {} }] };
        }),
      }),
    );
    expect(corrected.outcome.status).toBe('completed');
    expect(JSON.stringify(corrected.messages)).toContain('已改正');

    const paused = await runHostTurn(
      input({
        prompt: '写卡片',
        maxIterations: 2,
        tools: [
          tool('write_card', async () => {
            throw new Error('card not found');
          }),
        ],
        model: fakeBoundModel((messages) => {
          if (JSON.stringify(messages).includes('card not found')) return { text: 'should-not-continue' };
          return { toolCalls: [{ name: 'write_card', arguments: {} }] };
        }),
      }),
    );
    expect(paused.outcome.status).toBe('waiting_resolution');
    expect(JSON.stringify(paused.messages)).not.toContain('should-not-continue');
  });

  it('settles a cancelled model stream without leaking the late delta', async () => {
    let release!: () => void;
    let blocked!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blockedP = new Promise<void>((resolve) => {
      blocked = resolve;
    });
    const gated = fakeBoundModel(() => ({ text: 'unused' }));
    gated.stream = () => ({
      [Symbol.asyncIterator]() {
        let opened = false;
        return {
          async next() {
            if (opened) return { done: true as const, value: undefined };
            opened = true;
            blocked();
            await gate;
            return { done: false as const, value: { type: 'text.delta' as const, delta: 'LATE-DELTA' } };
          },
          async return() {
            return { done: true as const, value: undefined };
          },
        };
      },
    });
    const trace = new ModelTrace('cancel-stream', 'user-a', [], true);
    const deltas: string[] = [];
    const controller = new AbortController();
    const pending = runWithModelTrace(trace, () =>
      runHostTurn(
        input({
          trace,
          prompt: '说',
          maxIterations: 1,
          signal: controller.signal,
          tools: [],
          model: trackModel(gated, {
            provider: 'dashscope',
            modelId: 'fake-model',
            baseUrl: 'https://example.test/v1',
          }),
          onEvent(event) {
            if (event.type === 'text_delta') deltas.push(event.delta);
          },
        }),
      ),
    );
    await blockedP;
    controller.abort();
    release();
    const result = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('runHostTurn hung after the model stream was cancelled')), 2000);
      }),
    ]);
    expect(result.outcome.status).toBe('cancelled');
    expect(deltas).not.toContain('LATE-DELTA');
    expect(hostBookkeepingForTests().inflightModels).toBe(0);
    expect(activeModelCalls().size).toBe(0);
    expect(trace.spans.filter((span) => span.kind === 'generation')).toHaveLength(1);
    await Promise.race([
      closeRuntime(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('runtime shutdown hung after the cancelled stream')), 3000);
      }),
    ]);
    expect(hostBookkeepingForTests().inflightModels).toBe(0);
    expect(activeModelCalls().size).toBe(0);
  });
});
