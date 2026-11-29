import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  ModelError,
  type BoundCallInput,
  type BoundModel,
  type ModelResult,
  type ModelStreamEvent,
  type ModelUsage,
} from '@soiljs/models';
import { AppError } from '../errors.js';
import { mapModelError, TransportAppError, type TransportStage } from './model-errors.js';
import {
  currentModelTrace,
  rememberedModelSecrets,
  serializeTraceError,
  type ModelTrace,
} from './observability.js';

const EMPTY_USAGE: ModelUsage = {
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  completeness: 'unknown',
};

export interface TrackedModelIdentity {
  provider: string;
  modelId: string;
  baseUrl: string;
}

/** Real fetch milestones. Preflight failures never set `dispatched`. */
export interface DispatchMark {
  dispatched: boolean;
  responseReceived: boolean;
  statusCode?: number;
}

const dispatchStorage = new AsyncLocalStorage<DispatchMark>();
const modelCalls = new Set<Promise<unknown>>();

export function activeModelCalls(): ReadonlySet<Promise<unknown>> {
  return modelCalls;
}

/** Called from the pinned fetch immediately before the socket attempt. */
export function noteTransportDispatch(): void {
  const mark = dispatchStorage.getStore();
  if (mark) mark.dispatched = true;
}

/** Called once a Response exists, including HTTP 4xx and 5xx. */
export function noteTransportResponse(status: number): void {
  const mark = dispatchStorage.getStore();
  if (!mark) return;
  mark.responseReceived = true;
  mark.statusCode = status;
}

function usagePayload(usage: ModelUsage | undefined) {
  const value = usage ?? EMPTY_USAGE;
  return {
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    cacheReadTokens: value.cacheReadTokens,
    cacheWriteTokens: value.cacheWriteTokens,
    completeness: value.completeness,
  };
}

function deliveryOf(mark: DispatchMark, ok: boolean): {
  requestStage: TransportStage;
  deliveryState: 'not-sent' | 'may-have-been-sent' | 'response-received';
  includeAttempt: boolean;
} {
  // Hyphenated values are the trace reporter's deliveryState enum. Underscores are dropped.
  if (ok || mark.responseReceived) {
    return { requestStage: 'response', deliveryState: 'response-received', includeAttempt: true };
  }
  if (mark.dispatched) {
    return { requestStage: 'dispatch', deliveryState: 'may-have-been-sent', includeAttempt: true };
  }
  return { requestStage: 'preflight', deliveryState: 'not-sent', includeAttempt: false };
}

function spanError(err: unknown, requestStage: TransportStage, statusCode: number | undefined) {
  const mapped = mapModelError(err);
  return serializeTraceError(
    {
      code: mapped.code,
      message: mapped.message,
      requestStage,
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(err instanceof ModelError ? { reason: err.code } : {}),
    },
    rememberedModelSecrets(),
  );
}

function attachTransport(err: unknown, mark: DispatchMark): AppError {
  const mapped = mapModelError(err);
  const stage = deliveryOf(mark, false);
  const statusCode =
    mark.statusCode ??
    (err instanceof ModelError
      ? err.statusCode
      : mapped instanceof TransportAppError
        ? mapped.statusCode
        : undefined);
  const modelErrorCode =
    err instanceof ModelError
      ? err.code
      : mapped instanceof TransportAppError
        ? mapped.modelErrorCode
        : undefined;
  return new TransportAppError(mapped.status, mapped.code, mapped.message, {
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(modelErrorCode !== undefined ? { modelErrorCode } : {}),
    uncertainDelivery: stage.deliveryState === 'may-have-been-sent',
    requestStage: stage.requestStage,
  });
}

function recordCall(
  identity: TrackedModelIdentity,
  callId: string,
  startedAt: string,
  mark: DispatchMark,
  outcome: { ok: true; result: ModelResult } | { ok: false; error: unknown },
  trace: ModelTrace | undefined = currentModelTrace(),
): void {
  // Abort listeners and their continuations lose AsyncLocalStorage. Stream
  // callers capture the trace at entry and pass it in; generate() still reads it here.
  if (!trace) return;
  const endedAt = new Date().toISOString();
  const usage = outcome.ok ? outcome.result.usage : EMPTY_USAGE;
  const stage = deliveryOf(mark, outcome.ok);
  const statusCode = outcome.ok
    ? mark.statusCode
    : (mark.statusCode ?? (outcome.error instanceof ModelError ? outcome.error.statusCode : undefined));
  trace.add({
    kind: 'generation',
    spanId: callId,
    name: `${identity.provider}/${identity.modelId}`,
    status: outcome.ok ? 'completed' : 'failed',
    startedAt,
    endedAt,
    ...(outcome.ok ? {} : { error: spanError(outcome.error, stage.requestStage, statusCode) }),
    attributes: {
      callId,
      providerId: identity.provider,
      modelId: identity.modelId,
      finishReason: outcome.ok ? outcome.result.finishReason : null,
      requestStage: stage.requestStage,
      deliveryState: stage.deliveryState,
      usage: usagePayload(usage),
      ...(stage.includeAttempt
        ? {
            physicalAttempts: [
              {
                // Cloud ingest rejects a 0 index. One span is one physical attempt.
                physicalAttemptIndex: 1,
                usage: usagePayload(usage),
              },
            ],
          }
        : {}),
    },
  });
}

function trackPromise<T>(work: Promise<T>): Promise<T> {
  const tracked = work.finally(() => {
    modelCalls.delete(tracked);
  });
  modelCalls.add(tracked);
  return tracked;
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

/** One generation span per physical generate/stream. Does not alter the model payload. */
export function trackModel(inner: BoundModel, identity: TrackedModelIdentity): BoundModel {
  return {
    protocolId: inner.protocolId,
    model: inner.model,
    baseUrl: inner.baseUrl,
    meta: inner.meta,
    encode: (input) => inner.encode(input),
    replay: (continuation) => inner.replay(continuation),
    async generate(input: BoundCallInput): Promise<ModelResult> {
      const callId = randomUUID();
      const startedAt = new Date().toISOString();
      const mark: DispatchMark = { dispatched: false, responseReceived: false };
      let work: Promise<ModelResult>;
      try {
        work = dispatchStorage.run(mark, () => inner.generate(input));
      } catch (err) {
        recordCall(identity, callId, startedAt, mark, { ok: false, error: err });
        throw attachTransport(err, mark);
      }
      try {
        const result = await trackPromise(work);
        recordCall(identity, callId, startedAt, mark, { ok: true, result });
        return result;
      } catch (err) {
        recordCall(identity, callId, startedAt, mark, { ok: false, error: err });
        throw attachTransport(err, mark);
      }
    },
    stream(input: BoundCallInput) {
      // Soil races iterator.next() against cancel and never calls iterator.return().
      // Owning the iterator here is what lets the pull, the span, and activeModelCalls settle.
      const callId = randomUUID();
      const startedAt = new Date().toISOString();
      const trace = currentModelTrace();
      const mark: DispatchMark = { dispatched: false, responseReceived: false };
      const iterator = inner.stream(input)[Symbol.asyncIterator]();
      let completed: ModelResult | undefined;
      let failure: unknown;
      let recorded = false;
      let cancelled = false;
      let finished = false;
      let finalized = false;
      let pull: Promise<IteratorResult<ModelStreamEvent>> | undefined;
      let closing: Promise<void> | undefined;
      let detach: () => void = () => undefined;
      let release: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tracked = settled.finally(() => {
        modelCalls.delete(tracked);
      });
      modelCalls.add(tracked);
      const recordOnce = () => {
        if (recorded) return;
        recorded = true;
        if (failure !== undefined) recordCall(identity, callId, startedAt, mark, { ok: false, error: failure }, trace);
        else if (completed) recordCall(identity, callId, startedAt, mark, { ok: true, result: completed }, trace);
        else {
          recordCall(identity, callId, startedAt, mark, {
            ok: false,
            error: new ModelError({
              code: 'invalid_response',
              message: 'Model stream ended without a result',
              uncertainDelivery: mark.dispatched,
            }),
          }, trace);
        }
      };
      const shutdown = (): Promise<void> => {
        if (closing) return closing;
        const pending = pull;
        let returned: Promise<unknown> | undefined;
        if (!finished) {
          try {
            returned = iterator.return?.();
          } catch (err) {
            if (failure === undefined) failure = err;
          }
        }
        closing = (async () => {
          if (pending) {
            await pending.catch((err: unknown) => {
              if (failure === undefined) failure = err;
            });
          }
          if (returned) await Promise.resolve(returned).catch(() => undefined);
          if (finalized) return;
          finalized = true;
          recordOnce();
          detach();
          release();
        })();
        return closing;
      };
      detach = listenAbort(input.signal, () => {
        cancelled = true;
        void shutdown();
      });
      const cursor: AsyncIterator<ModelStreamEvent> = {
        async next() {
          if (cancelled || finalized) {
            await shutdown();
            return { done: true, value: undefined };
          }
          try {
            const pending = dispatchStorage.run(mark, () => iterator.next());
            pull = pending;
            const item = await pending;
            if (pull === pending) pull = undefined;
            if (cancelled) {
              await shutdown();
              return { done: true, value: undefined };
            }
            if (item.done) {
              finished = true;
              await shutdown();
              return { done: true, value: undefined };
            }
            if (item.value.type === 'response.completed') completed = item.value.response;
            return { done: false, value: item.value };
          } catch (err) {
            if (failure === undefined) failure = err;
            await shutdown();
            if (cancelled) return { done: true, value: undefined };
            throw attachTransport(err, mark);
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
