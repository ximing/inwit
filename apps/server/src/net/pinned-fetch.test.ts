import { ModelError } from '@soiljs/models';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import { pinnedConnectLookup, pinnedFetch } from './pinned-fetch.js';

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pinnedFetch', () => {
  it('rejects a private address returned by DNS before any socket', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      pinnedFetch('https://example.com/v1/chat', undefined, {
        lookup: async () => [{ address: '10.0.0.1', family: 4 }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', uncertainDelivery: false });
    try {
      await pinnedFetch('https://10.0.0.1/v1', undefined, { lookup: async () => PUBLIC });
      throw new Error('literal private host should fail');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelError);
      expect((err as ModelError).cause).toBeInstanceOf(AppError);
      expect((err as ModelError).code).toBe('invalid_request');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('pins the checked address and keeps the original hostname for TLS', async () => {
    const fetch = vi.fn(async (input: string | URL) => {
      const url = input instanceof URL ? input : new URL(String(input));
      expect(url.hostname).toBe('example.com');
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetch);
    const response = await pinnedFetch('https://example.com/v1/chat/completions', undefined, {
      lookup: async () => PUBLIC,
    });
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    const lookup = pinnedConnectLookup('93.184.216.34', 4);
    await new Promise<void>((resolve, reject) => {
      lookup('example.com', {}, (err, address, family) => {
        try {
          expect(err).toBeNull();
          expect(address).toBe('93.184.216.34');
          expect(family).toBe(4);
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      lookup('example.com', { all: true }, (err, address) => {
        try {
          expect(err).toBeNull();
          expect(address).toEqual([{ address: '93.184.216.34', family: 4 }]);
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
  });

  it('refuses redirects and an already aborted signal', async () => {
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/next' } });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(
      pinnedFetch('https://example.com/v1', undefined, { lookup: async () => PUBLIC }),
    ).rejects.toMatchObject({ code: 'http_error', statusCode: 302, uncertainDelivery: false });

    const aborted = AbortSignal.abort();
    await expect(
      pinnedFetch('https://example.com/v1', { signal: aborted }, { lookup: async () => PUBLIC }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
