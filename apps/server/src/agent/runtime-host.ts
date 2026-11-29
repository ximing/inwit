import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  defineAgent,
  defineTool,
  isTerminalStepStatus,
  memoryStorage,
  openRuntime,
  type AgentDefinition,
  type ArtifactStore,
  type JsonValue,
  type Runtime,
  type Step,
  type ToolDefinition,
  type TurnOutcome,
} from '@soiljs/agent';
import type { BoundModel, DialogueMessage, ModelContinuation, ModelResult, ModelStreamEvent } from '@soiljs/models';
import { AppError } from '../errors.js';
import { estimateTokenCost, type TokenPrice } from '../llm/model-catalog.js';
import { activeModelCalls } from '../llm/model-transport.js';
import {
  clipTraceText,
  closeObservability,
  flushObservability,
  initializeObservability,
  rebindCloudConnector,
  scrub,
  withTraceParent,
  type ModelTrace,
} from '../llm/observability.js';
import type { HostAssistantMessage, HostEvent, HostStopReason } from './host-events.js';
import {
  effectFor,
  inwitTool,
  projectToolText,
  schemaVersion,
  standardSchema,
  ToolFeedbackError,
  toolSetId,
  type InwitTool,
} from './tool-adapter.js';

const ROTATE_AFTER_RUNS = 200;

interface Binding {
  model: BoundModel;
  instructions: string;
  tools: ReadonlyMap<string, InwitTool>;
  trace: ModelTrace;
  resume: <T>(fn: () => T) => T;
  onEvent?: ((event: HostEvent) => void) | undefined;
  provider: string;
  modelId: string;
  pricing: TokenPrice | null;
  signal?: AbortSignal | undefined;
  work: Set<Promise<unknown>>;
}

interface BusinessLease {
  sessions: Set<string>;
}

interface AgentPair {
  normal: AgentDefinition;
  resume: AgentDefinition;
}

const bindings = new Map<string, Binding>();
const preludes = new Map<string, DialogueMessage[]>();
const nudges = new Map<string, string>();
const shellCache = new Map<string, ToolDefinition>();
const agentCache = new Map<string, AgentPair>();
const active = new Set<Promise<unknown>>();
const inflightTools = new Set<Promise<unknown>>();
const inflightModels = new Set<Promise<unknown>>();
const leases = new Set<BusinessLease>();
const leaseStorage = new AsyncLocalStorage<BusinessLease>();
const bindingRegistry = new FinalizationRegistry((bindingId: string) => {
  bindings.delete(bindingId);
});

let runtimePromise: Promise<Runtime> | undefined;
let runtimeName: 'inwit-api' | 'inwit-worker' = 'inwit-api';
let stopping = false;
let rotating = false;
let completedRuns = 0;
let rotationThreshold = ROTATE_AFTER_RUNS;
let closePromise: Promise<void> | undefined;

function captureAls(): <T>(fn: () => T) => T {
  const storage = AsyncLocalStorage as typeof AsyncLocalStorage & {
    snapshot?: () => <T>(fn: () => T) => T;
  };
  if (typeof storage.snapshot === 'function') return storage.snapshot();
  return (fn) => fn();
}

function bindingOf(context: Readonly<Record<string, unknown>>): Binding {
  const id = typeof context.bindingId === 'string' ? context.bindingId : '';
  const value = bindings.get(id);
  if (!value) throw new Error('Turn binding expired');
  return value;
}

function stableShell(tool: InwitTool): ToolDefinition {
  const live = inwitTool(tool);
  const version = schemaVersion(live.parameters);
  const key = `${live.name}@${version}`;
  const cached = shellCache.get(key);
  if (cached) return cached;
  const effect = live.effect ?? effectFor(live.name);
  const shell = defineTool({
    name: live.name,
    version,
    description: live.description,
    effect,
    retryPolicy: { maxAttempts: 1 },
    inputSchema: standardSchema(live.parameters),
    modelInputSchema: JSON.parse(JSON.stringify(live.parameters)) as Record<string, unknown>,
    async execute(args, ctx) {
      const state = bindingOf(ctx.context);
      const current = state.tools.get(live.name);
      if (!current) throw new Error('Unknown turn tool');
      const liveEffect = current.effect ?? effectFor(current.name);
      const run = (async () => {
        if ((state.signal?.aborted || ctx.signal?.aborted) && liveEffect === 'external') {
          const cancelled = new Error('cancelled before mutation');
          cancelled.name = 'AbortError';
          throw cancelled;
        }
        state.onEvent?.({
          type: 'tool_execution_start',
          toolCallId: ctx.stepId,
          toolName: live.name,
          args,
        });
        const startedAt = new Date().toISOString();
        const record = (status: 'completed' | 'failed', output: unknown, error?: unknown) => {
          state.trace.add({
            kind: 'tool',
            spanId: ctx.stepId,
            name: live.name,
            startedAt,
            endedAt: new Date().toISOString(),
            status,
            ...(error !== undefined ? { error } : {}),
            attributes: {
              toolName: live.name,
              parsedArgs: args as JsonValue,
              businessData: output as JsonValue,
            },
          });
        };
        try {
          const output = await state.resume(() =>
            withTraceParent(ctx.stepId, () => current.execute(ctx.stepId, args as never, ctx.signal)),
          );
          const isError = Boolean(output && typeof output === 'object' && 'isError' in output && output.isError);
          state.onEvent?.({
            type: 'tool_execution_end',
            toolCallId: ctx.stepId,
            toolName: live.name,
            result: output,
            isError,
          });
          record(isError ? 'failed' : 'completed', output);
          return output;
        } catch (error) {
          if (liveEffect === 'none' || error instanceof ToolFeedbackError) {
            const message = error instanceof Error ? error.message : String(error);
            const output = {
              content: [{ type: 'text' as const, text: `Error: ${message}` }],
              details: { error: message },
              isError: true,
            };
            state.onEvent?.({
              type: 'tool_execution_end',
              toolCallId: ctx.stepId,
              toolName: live.name,
              result: output,
              isError: true,
            });
            record('failed', output, error);
            return output;
          }
          state.onEvent?.({
            type: 'tool_execution_end',
            toolCallId: ctx.stepId,
            toolName: live.name,
            result: { error: error instanceof Error ? error.message : String(error) },
            isError: true,
          });
          record('failed', null, error);
          throw error;
        }
      })();
      const tracked = run.finally(() => {
        inflightTools.delete(tracked);
        state.work.delete(tracked);
      });
      inflightTools.add(tracked);
      state.work.add(tracked);
      return tracked;
    },
    toModelResult(output, ctx) {
      const text = projectToolText(output);
      const state = bindingOf(ctx.context);
      const span = state.trace.spans.find((item) => item.spanId === ctx.stepId);
      if (span?.kind === 'tool') {
        span.attributes = {
          ...span.attributes,
          modelPresentation: clipTraceText(scrub(text, state.trace.secrets)),
        };
      }
      return text;
    },
  });
  shellCache.set(key, shell);
  return shell;
}

function projectSteps(steps: readonly Step[]): DialogueMessage[] {
  const messages: DialogueMessage[] = [];
  for (const step of steps) {
    if (!isTerminalStepStatus(step.status)) continue;
    if (step.kind === 'model_call' && step.status === 'completed') {
      const response = step.output as ModelResult;
      const calls = response.toolCalls ?? [];
      messages.push({
        role: 'assistant',
        content: calls.length
          ? [
              ...(response.text ? [{ type: 'text' as const, text: response.text }] : []),
              ...calls.map((call) => ({ type: 'tool_call' as const, ...call })),
            ]
          : (response.text ?? ''),
        ...(step.continuation ? { continuation: step.continuation as ModelContinuation } : {}),
      });
      for (const call of calls) {
        const result = steps.find((item) => item.toolCallId === call.id && item.iteration === step.iteration);
        if (!result || !isTerminalStepStatus(result.status)) {
          throw new Error(`Missing terminal tool result for ${call.id}.`);
        }
        const raw = result.modelOutput !== undefined ? result.modelOutput : (result.output ?? { status: result.status, error: result.error });
        messages.push({
          role: 'tool',
          content: [
            {
              type: 'tool_result',
              toolCallId: call.id,
              name: call.name,
              output: JSON.parse(JSON.stringify(raw ?? null)) as JsonValue,
              isError: result.status !== 'completed',
            },
          ],
        });
      }
    }
  }
  return messages;
}

async function hydrateSteps(steps: readonly Step[], artifacts: ArtifactStore): Promise<Step[]> {
  return Promise.all(
    steps.map(async (step) => {
      if (!step.continuationArtifact) return step;
      if (step.continuation !== undefined) throw new Error('Ambiguous continuation storage.');
      const bytes = await artifacts.get(step.continuationArtifact);
      if (!bytes) throw new Error('Missing continuation artifact.');
      return { ...step, continuation: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
    }),
  );
}

function definitionsFor(tools: readonly InwitTool[]): AgentPair {
  const shells = tools.map((tool) => stableShell(tool));
  const id = `inwit-${toolSetId(shells)}`;
  const cached = agentCache.get(id);
  if (cached) return cached;
  const shared = {
    version: '1',
    toolExecution: 'sequential' as const,
    onMaxTokens: 'complete' as const,
    resolveModel: (ctx: { turnContext: Readonly<Record<string, unknown>> }) =>
      observeModel(bindingOf(ctx.turnContext)),
    resolveInstructions: (ctx: { turnContext: Readonly<Record<string, unknown>> }) =>
      bindingOf(ctx.turnContext).instructions,
    tools: shells,
  };
  const pair: AgentPair = {
    normal: defineAgent({ ...shared, id }),
    resume: defineAgent({
      ...shared,
      id: `${id}-resume`,
      contextStrategy: {
        id: 'inwit-resume',
        version: '1',
        shouldCompact: () => false,
        compact: () => Promise.reject(new Error('Inwit resume does not compact')),
        project(view) {
          const prior = preludes.get(view.sessionId) ?? [];
          const nudge = nudges.get(view.sessionId) ?? '';
          return [
            { role: 'system', content: view.systemPrompt },
            ...prior,
            { role: 'user', content: nudge },
            ...projectSteps(view.uncompactedSteps),
          ];
        },
      },
    }),
  };
  agentCache.set(id, pair);
  return pair;
}

function hostStop(reason: ModelResult['finishReason']): HostStopReason {
  if (reason === 'stop') return 'stop';
  if (reason === 'length') return 'length';
  if (reason === 'tool_calls') return 'toolUse';
  if (reason === 'content_filter') return 'content_filter';
  return 'error';
}

function listenAbort(signal: AbortSignal | undefined, onAbort: () => void): () => void {
  if (!signal) return () => undefined;
  if (signal.aborted) {
    onAbort();
    return () => undefined;
  }
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

function retainModel(state: Binding, work: Promise<unknown>): Promise<unknown> {
  const tracked = work.finally(() => {
    inflightModels.delete(tracked);
    state.work.delete(tracked);
  });
  inflightModels.add(tracked);
  state.work.add(tracked);
  return tracked;
}

function observeModel(state: Binding): BoundModel {
  const inner = state.model;
  return {
    protocolId: inner.protocolId,
    model: inner.model,
    baseUrl: inner.baseUrl,
    meta: inner.meta,
    encode: (input) => inner.encode(input),
    replay: (continuation) => inner.replay(continuation),
    generate: (input) => retainModel(state, inner.generate(input)) as Promise<ModelResult>,
    stream(input) {
      // Same Soil cancel race as trackModel: the consumer drops next() and never calls return().
      const iterator = inner.stream(input)[Symbol.asyncIterator]();
      let cancelled = false;
      let finished = false;
      let pull: Promise<IteratorResult<ModelStreamEvent>> | undefined;
      let closing: Promise<void> | undefined;
      let detachRun: () => void = () => undefined;
      let detachCall: () => void = () => undefined;
      let release: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      void retainModel(state, settled);
      const publish = (event: ModelStreamEvent) => {
        if (event.type === 'text.delta') state.onEvent?.({ type: 'text_delta', delta: event.delta });
        else if (event.type === 'reasoning.delta') state.onEvent?.({ type: 'thinking_delta', delta: event.delta });
        else if (event.type === 'response.completed') {
          state.onEvent?.({ type: 'message_end', message: hostMessage(event.response, state) });
        }
      };
      const shutdown = (): Promise<void> => {
        if (closing) return closing;
        const pending = pull;
        let returned: Promise<unknown> | undefined;
        if (!finished) {
          try {
            returned = iterator.return?.();
          } catch {
            returned = undefined;
          }
        }
        closing = (async () => {
          if (pending) await pending.catch(() => undefined);
          if (returned) await Promise.resolve(returned).catch(() => undefined);
          detachRun();
          detachCall();
          release();
        })();
        return closing;
      };
      const abandon = () => {
        cancelled = true;
        void shutdown();
      };
      detachRun = listenAbort(state.signal, abandon);
      detachCall = listenAbort(input.signal, abandon);
      const cursor: AsyncIterator<ModelStreamEvent> = {
        async next() {
          if (cancelled) {
            await shutdown();
            return { done: true, value: undefined };
          }
          try {
            const pending = iterator.next();
            pull = pending;
            const item = await pending;
            if (pull === pending) pull = undefined;
            if (cancelled || item.done) {
              if (item.done) finished = true;
              await shutdown();
              return { done: true, value: undefined };
            }
            publish(item.value);
            return { done: false, value: item.value };
          } catch (err) {
            await shutdown();
            if (cancelled) return { done: true, value: undefined };
            throw err;
          }
        },
        async return() {
          cancelled = true;
          await shutdown();
          return { done: true, value: undefined };
        },
      };
      return {
        [Symbol.asyncIterator]() {
          return cursor;
        },
      };
    },
  };
}

function hostMessage(response: ModelResult, state: Binding): HostAssistantMessage {
  const usage = response.usage;
  const prompt = usage.inputTokens;
  const completion = usage.outputTokens;
  const usageStatus =
    usage.completeness === 'complete' ? 'known' : usage.completeness === 'partial' ? 'partial' : 'unknown';
  return {
    role: 'assistant',
    provider: state.provider,
    model: state.modelId,
    stopReason: hostStop(response.finishReason),
    usageStatus,
    usage: {
      input: prompt,
      output: completion,
      cacheRead: usage.cacheReadTokens,
      cacheWrite: usage.cacheWriteTokens,
      totalTokens: prompt != null && completion != null ? prompt + completion : null,
      cost: { total: estimateTokenCost(state.pricing, usage) },
    },
    content: [
      ...(response.reasoningText ? [{ type: 'thinking' as const, thinking: response.reasoningText }] : []),
      ...(response.text ? [{ type: 'text' as const, text: response.text }] : []),
      ...response.toolCalls.map((call) => ({
        type: 'toolCall' as const,
        id: call.id,
        name: call.name,
        arguments: call.input,
      })),
    ],
  };
}

/** Cloud console commands stay off even if a connector is attached. */
export function cloudCommandDecision(source: string): { allowed: boolean; reason?: string } {
  return source === 'cloud_console'
    ? { allowed: false, reason: 'cloud console commands are disabled' }
    : { allowed: true };
}

async function openMemoryRuntime(): Promise<Runtime> {
  const cloud = initializeObservability(runtimeName);
  return openRuntime({
    storage: memoryStorage(),
    recovery: 'manual',
    authorizeCommand: (command) => Promise.resolve(cloudCommandDecision(command.actor.source)),
    ...(cloud ? { cloud } : {}),
  });
}

export async function initializeRuntime(name: 'inwit-api' | 'inwit-worker' = 'inwit-api'): Promise<Runtime> {
  runtimeName = name;
  if (rotating) {
    while (rotating) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  runtimePromise ??= openMemoryRuntime();
  return runtimePromise;
}

function rotationBlocked(): boolean {
  return (
    rotating ||
    stopping ||
    active.size > 0 ||
    inflightTools.size > 0 ||
    inflightModels.size > 0 ||
    activeModelCalls().size > 0 ||
    leases.size > 0 ||
    completedRuns < rotationThreshold ||
    !runtimePromise
  );
}

async function maybeRotate(): Promise<void> {
  if (rotationBlocked()) return;
  const previousPromise = runtimePromise;
  if (!previousPromise) return;
  rotating = true;
  runtimePromise = undefined;
  try {
    const previous = await previousPromise;
    if (
      active.size > 0 ||
      inflightTools.size > 0 ||
      inflightModels.size > 0 ||
      activeModelCalls().size > 0 ||
      leases.size > 0 ||
      stopping
    ) {
      runtimePromise = Promise.resolve(previous);
      return;
    }
    completedRuns = 0;
    preludes.clear();
    nudges.clear();
    await flushObservability(3000);
    await previous.close();
    await rebindCloudConnector(runtimeName);
  } finally {
    rotating = false;
  }
}

/** Holds the runtime across the initial turn, verify, and an optional nudge. */
export async function withBusinessRun<T>(fn: () => Promise<T>): Promise<T> {
  const lease: BusinessLease = { sessions: new Set() };
  leases.add(lease);
  try {
    return await leaseStorage.run(lease, fn);
  } finally {
    leases.delete(lease);
    for (const sessionId of lease.sessions) {
      preludes.delete(sessionId);
      nudges.delete(sessionId);
    }
    await maybeRotate();
  }
}

function noteSession(sessionId: string): void {
  leaseStorage.getStore()?.sessions.add(sessionId);
}

export function setRotationThresholdForTests(value: number): void {
  rotationThreshold = value;
}

export function hostBookkeepingForTests(): {
  preludes: number;
  nudges: number;
  leases: number;
  inflightTools: number;
  inflightModels: number;
} {
  return {
    preludes: preludes.size,
    nudges: nudges.size,
    leases: leases.size,
    inflightTools: inflightTools.size,
    inflightModels: inflightModels.size,
  };
}

export interface HostTurnInput {
  model: BoundModel;
  provider: string;
  modelId: string;
  pricing: TokenPrice | null;
  instructions: string;
  prompt: string;
  tools: readonly InwitTool[];
  maxIterations: number;
  signal?: AbortSignal;
  onEvent?: (event: HostEvent) => void;
  trace: ModelTrace;
  pending?: Promise<unknown>[];
  /** Continue a completed turn on the same session. */
  sessionId?: string;
  /** Prior dialogue, including continuations, for a cap-failed turn. */
  resumePrelude?: readonly DialogueMessage[];
}

export interface HostTurnResult {
  outcome: TurnOutcome;
  messages: HostAssistantMessage[];
  modelCalls: number;
  capped: boolean;
  sessionId: string;
  turnId: string;
}

export async function runHostTurn(input: HostTurnInput): Promise<HostTurnResult> {
  if (stopping) throw AppError.of(503, 'LLM_UNAVAILABLE');
  const task = executeTurn(input);
  active.add(task);
  try {
    return await task;
  } finally {
    active.delete(task);
    completedRuns += 1;
    if (leases.size === 0) await maybeRotate();
  }
}

async function executeTurn(input: HostTurnInput): Promise<HostTurnResult> {
  const runtime = await initializeRuntime(runtimeName);
  const bindingId = randomUUID();
  const token = {};
  const messages: HostAssistantMessage[] = [];
  const onEvent = (event: HostEvent) => {
    if (event.type === 'message_end') messages.push(event.message);
    input.onEvent?.(event);
  };
  const binding: Binding = {
    model: input.model,
    instructions: input.instructions,
    tools: new Map(input.tools.map((tool) => [tool.name, inwitTool(tool)])),
    trace: input.trace,
    resume: captureAls(),
    onEvent,
    provider: input.provider,
    modelId: input.modelId,
    pricing: input.pricing,
    ...(input.signal ? { signal: input.signal } : {}),
    work: new Set(),
  };
  bindings.set(bindingId, binding);
  bindingRegistry.register(token, bindingId);
  const pair = definitionsFor(input.tools);
  const limits = { maxIterations: Math.max(1, input.maxIterations) };
  try {
    const resume = input.resumePrelude !== undefined;
    const session = resume
      ? await runtime.openSession(pair.resume)
      : input.sessionId
        ? await runtime.getSession(input.sessionId)
        : await runtime.openSession(pair.normal);
    noteSession(session.id);
    if (resume) {
      preludes.set(session.id, [...input.resumePrelude!]);
      nudges.set(session.id, input.prompt);
    }
    input.trace.annotate({ hostSessionId: session.id });
    const handle = await (resume || !input.sessionId
      ? session.send(input.prompt, { context: { bindingId }, limits })
      : session.followUp(input.prompt, { context: { bindingId }, limits }));
    const abort = () => {
      void handle.cancel().catch(() => undefined);
    };
    if (input.signal) {
      if (input.signal.aborted) abort();
      else input.signal.addEventListener('abort', abort, { once: true });
    }
    let outcome: TurnOutcome;
    try {
      outcome = await handle.wait();
    } finally {
      input.signal?.removeEventListener('abort', abort);
    }
    const capped =
      outcome.status === 'failed' &&
      (outcome.stopReason === 'max_iterations' ||
        outcome.stopReason === 'max_model_calls' ||
        outcome.error?.code === 'MAX_ITERATIONS' ||
        outcome.error?.code === 'MAX_MODEL_CALLS');
    return { outcome, messages, modelCalls: messages.length, capped, sessionId: session.id, turnId: handle.id };
  } finally {
    await Promise.allSettled([...binding.work]);
    if (input.pending && input.pending.length > 0) await Promise.allSettled(input.pending.splice(0));
    if (binding.work.size > 0) await Promise.allSettled([...binding.work]);
    bindings.delete(bindingId);
    bindingRegistry.unregister(token);
  }
}

/** Dialogue the resume agent must replay after a capped turn. Includes continuations. */
export async function committedPrelude(turnId: string): Promise<DialogueMessage[]> {
  const runtime = await initializeRuntime(runtimeName);
  const snapshot = await runtime.storage.ledger.getTurnSnapshot(turnId);
  if (!snapshot) return [];
  const steps = await hydrateSteps(snapshot.steps, runtime.storage.artifacts);
  return [{ role: 'user', content: snapshot.turn.input }, ...projectSteps(steps)];
}

export async function closeRuntime(): Promise<void> {
  if (closePromise) return closePromise;
  stopping = true;
  closePromise = (async () => {
    const deadline = Date.now() + 20_000;
    const pending = () =>
      active.size + inflightTools.size + inflightModels.size + activeModelCalls().size;
    while (pending() > 0 && Date.now() < deadline) {
      await Promise.race([
        Promise.allSettled([...active, ...inflightTools, ...inflightModels, ...activeModelCalls()]),
        new Promise((resolve) => setTimeout(resolve, 200)),
      ]);
    }
    await flushObservability(3000);
    const runtime = runtimePromise ? await runtimePromise.catch(() => undefined) : undefined;
    await runtime?.close();
    await closeObservability();
    runtimePromise = undefined;
  })();
  return closePromise;
}

/** Test seam. Drops the process runtime without flushing a live cloud socket. */
export async function resetRuntimeForTests(): Promise<void> {
  stopping = false;
  completedRuns = 0;
  rotationThreshold = ROTATE_AFTER_RUNS;
  leases.clear();
  inflightTools.clear();
  inflightModels.clear();
  closePromise = undefined;
  const runtime = runtimePromise ? await runtimePromise.catch(() => undefined) : undefined;
  runtimePromise = undefined;
  await runtime?.close().catch(() => undefined);
  bindings.clear();
  preludes.clear();
  nudges.clear();
  agentCache.clear();
  shellCache.clear();
}
