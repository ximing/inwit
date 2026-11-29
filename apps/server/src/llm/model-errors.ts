import { ModelError } from '@soiljs/models';
import { AppError } from '../errors.js';

export type TransportStage = 'preflight' | 'dispatch' | 'response';

/** AppError that still carries the transport facts translation and traces classify on. */
export class TransportAppError extends AppError {
  readonly statusCode?: number;
  readonly modelErrorCode?: string;
  readonly uncertainDelivery?: boolean;
  readonly requestStage?: TransportStage;

  constructor(
    status: number,
    code: string,
    message: string,
    meta: {
      statusCode?: number | undefined;
      modelErrorCode?: string | undefined;
      uncertainDelivery?: boolean | undefined;
      requestStage?: TransportStage | undefined;
    } = {},
  ) {
    super(status, code, message);
    this.name = 'TransportAppError';
    if (meta.statusCode !== undefined) this.statusCode = meta.statusCode;
    if (meta.modelErrorCode !== undefined) this.modelErrorCode = meta.modelErrorCode;
    if (meta.uncertainDelivery !== undefined) this.uncertainDelivery = meta.uncertainDelivery;
    if (meta.requestStage !== undefined) this.requestStage = meta.requestStage;
  }
}

/** Map a Soil transport failure onto the existing Inwit LLM error codes. */
export function mapModelError(err: unknown): AppError {
  if (err instanceof TransportAppError) return err;
  if (err instanceof AppError) return err;
  if (err instanceof ModelError) {
    const cause = err.cause;
    const base =
      cause instanceof AppError && err.uncertainDelivery === false
        ? cause
        : err.code === 'timeout' || err.code === 'aborted'
          ? AppError.of(504, 'LLM_TIMEOUT', err.message)
          : err.statusCode === 401 || err.statusCode === 403
            ? AppError.of(401, 'LLM_AUTH_FAILED', err.message)
            : err.statusCode === 400 || err.code === 'invalid_request'
              ? AppError.of(400, 'LLM_REQUEST_INVALID', err.message)
              : AppError.of(502, 'LLM_UNAVAILABLE', err.message);
    return new TransportAppError(base.status, base.code, base.message, {
      ...(typeof err.statusCode === 'number' ? { statusCode: err.statusCode } : {}),
      modelErrorCode: err.code,
      uncertainDelivery: err.uncertainDelivery,
      requestStage: typeof err.statusCode === 'number' ? 'response' : err.uncertainDelivery ? 'dispatch' : 'preflight',
    });
  }
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return AppError.of(504, 'LLM_TIMEOUT');
  }
  const detail = err instanceof Error ? err.message : undefined;
  return AppError.of(502, 'LLM_UNAVAILABLE', detail);
}

export function isUncertainModelError(err: unknown): boolean {
  return err instanceof ModelError && err.uncertainDelivery === true;
}

/** Stop reasons that standalone completion refuses. Agent jobs still salvage `length`. */
export function modelStopError(finishReason: string, detail = ''): AppError | null {
  if (finishReason === 'aborted') return AppError.of(504, 'LLM_TIMEOUT');
  if (finishReason === 'length') return AppError.of(502, 'LLM_OUTPUT_TRUNCATED');
  if (finishReason === 'content_filter') return AppError.of(502, 'LLM_UNAVAILABLE', detail || 'content_filter');
  if (finishReason === 'error') return mapModelError(new Error(detail));
  return null;
}
