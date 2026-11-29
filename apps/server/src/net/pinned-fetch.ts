import { isIP } from 'node:net';
import { ModelError } from '@soiljs/models';
import { Agent } from 'undici';
import { AppError } from '../errors.js';
import { noteTransportDispatch, noteTransportResponse } from '../llm/model-transport.js';
import {
  REQUEST_ENDPOINT_CODES,
  assertPublicHttpUrl,
  assertResolvedPublic,
  type PublicLookup,
  type ResolvedAddress,
} from './public-url.js';

type LookupOptions = { all?: boolean };
type ConnectLookup = (
  hostname: string,
  options: LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | { address: string; family: number }[],
    family?: number,
  ) => void,
) => void;

type FetchInput = string | URL | { url: string };

export interface PinnedFetchOptions {
  /** Test seam. Production calls use the public-url resolver. */
  lookup?: PublicLookup;
  /** Fires once, immediately before the socket attempt. Policy failures happen before this. */
  onDispatch?: () => void;
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason: unknown = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  throw error;
}

function familyOf(address: string): 4 | 6 {
  return isIP(address) === 6 ? 6 : 4;
}

/** undici `connect.lookup` that returns only the address already checked by public-url. */
export function pinnedConnectLookup(address: string, family: 4 | 6): ConnectLookup {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

function policyFailure(err: AppError): never {
  throw new ModelError({
    code: 'invalid_request',
    message: err.message,
    uncertainDelivery: false,
    cause: err,
  });
}

function requestUrl(input: FetchInput): URL {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return assertPublicHttpUrl(raw, REQUEST_ENDPOINT_CODES);
  } catch (err) {
    if (err instanceof AppError) policyFailure(err);
    throw err;
  }
}

/**
 * One DNS lookup via the public-url policy, then a direct connection to that address.
 * The URL hostname stays in place so TLS uses the original server name.
 * Redirects are refused. There is no private-host exception.
 */
export async function pinnedFetch(
  input: FetchInput,
  init?: RequestInit,
  options?: PinnedFetchOptions,
): Promise<Response> {
  const signal = init?.signal ?? undefined;
  throwIfAborted(signal);
  const url = requestUrl(input);
  let records: readonly ResolvedAddress[];
  try {
    records = await assertResolvedPublic(url.hostname, {
      codes: REQUEST_ENDPOINT_CODES,
      ...(options?.lookup ? { lookup: options.lookup } : {}),
    });
  } catch (err) {
    if (err instanceof AppError) policyFailure(err);
    throw err;
  }
  throwIfAborted(signal);
  const chosen: ResolvedAddress | undefined = records[0];
  if (!chosen || isIP(chosen.address) === 0) {
    policyFailure(AppError.of(400, REQUEST_ENDPOINT_CODES.blocked));
  }
  const family = familyOf(chosen.address);
  const dispatcher = new Agent({
    connect: { lookup: pinnedConnectLookup(chosen.address, family) as never },
  });
  let handedOff = false;
  try {
    options?.onDispatch?.();
    noteTransportDispatch();
    const response = await globalThis.fetch(url, {
      ...(init ?? {}),
      redirect: 'error',
      // undici-only. Node's global fetch is undici and accepts the dispatcher.
      ...({ dispatcher } as unknown as RequestInit),
    });
    noteTransportResponse(response.status);
    if (REDIRECT_STATUS.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const blocked = AppError.of(400, REQUEST_ENDPOINT_CODES.blocked);
      throw new ModelError({
        code: 'http_error',
        message: blocked.message,
        statusCode: response.status,
        uncertainDelivery: false,
        cause: blocked,
      });
    }
    handedOff = true;
    return response;
  } finally {
    // close() waits for the body. Awaiting it before the caller reads deadlocks.
    if (handedOff) void dispatcher.close();
    else await dispatcher.close();
  }
}
