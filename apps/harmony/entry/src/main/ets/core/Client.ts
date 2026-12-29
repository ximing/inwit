// The application installs its native HTTP transport at startup. No DOM,
// global cookie store, React Native or credentials inside the document engine.
import type { AuthTokens } from '../generated/models.js';

export const API_BASE = 'https://inwit.aimo.plus';
export interface RequestInit {
  method?: string;
  body?: string;
  skipAuth?: boolean;
  skipAuthRefresh?: boolean;
}

export interface Reply {
  status: number;
  body: string;
}
export type Transport = (path: string, method: string, body: string | undefined, token: string, cookie: string) => Promise<Reply>;

export class Query {
  private readonly params: string[] = [];

  set(key: string, value: string): Query {
    this.params.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    return this;
  }

  toString(): string {
    return this.params.join('&');
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

let transport: Transport;
let current = '';
let handoff = '';
let generation = 0;
const pendingReads = new Map<string, Promise<Reply>>();

// The badge, visible page and foreground hooks frequently request the same
// list at once. Keep only the in-flight bytes, never auth or editing requests.
// Each caller parses its own copy. Mutations and sync events break sharing.
export function invalidateReads(): void {
  pendingReads.clear();
}

function shareable(path: string): boolean {
  const endpoint = path.split('?')[0];
  return endpoint === '/api/review/today' || endpoint === '/api/review/stats' ||
    endpoint === '/api/review/stats/topics' || endpoint === '/api/topics' ||
    endpoint === '/api/documents' || endpoint === '/api/jobs' || endpoint === '/api/jobs/queue';
}
let unauthorized: () => void = () => {};

export function installTransport(send: Transport, expired: () => void): void {
  invalidateReads();
  transport = send;
  unauthorized = expired;
}

export function sessionFence(): () => void {
  const initial = generation;
  return () => {
    if (initial !== generation || !current) throw new Error('账号已切换，请重新打开');
  };
}

export function setSession(token: string): void {
  generation++;
  invalidateReads();
  current = token;
  handoff = '';
}

// This first-party cookie is scoped to the one-time browser sign-in, and
// cannot authorize any application endpoint outside the handoff.
export function beginOidc(header: string): void {
  const cookie = header.split(';').map(part => part.trim()).find(part => /^inwit_at=[^\s;]+$/.test(part));
  if (!cookie) throw new Error('统一登录未完成，请再试一次');
  setSession('');
  handoff = cookie;
}

function signInEndpoint(path: string, method: string): boolean {
  if (method === 'GET') return path === '/api/auth/me' || path === '/api/me/access-tokens';
  return method === 'POST' && /^\/api\/me\/access-tokens(?:\/[a-zA-Z0-9-]+\/reveal)?$/.test(path);
}

export async function persistAuth(tokens: AuthTokens | undefined): Promise<void> {
  if (!tokens?.accessToken) throw new Error('未取得登录凭据');
  setSession(tokens.accessToken);
}

export const tokenStore = { async clear(): Promise<void> { setSession(''); } };

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/api/')) throw new Error('无效的服务地址');
  const version = generation;
  const anonymous = Boolean(options.skipAuth);
  const token = anonymous ? '' : current;
  const method = options.method ?? 'GET';
  const cookie = !anonymous && signInEndpoint(path, method) ? handoff : '';
  if (!anonymous && !token && !cookie) throw new Error('请重新登录');
  const write = method !== 'GET';
  const join = !write && !!token && options.body === undefined && shareable(path);
  if (write) invalidateReads();
  const pending = (join ? pendingReads.get(path) : undefined) ?? transport(path, method, options.body, token, cookie);
  if (join) pendingReads.set(path, pending);
  let response: Reply;
  try {
    response = await pending;
  } finally {
    if (join && pendingReads.get(path) === pending) pendingReads.delete(path);
    if (write && generation === version) invalidateReads();
  }
  if (generation !== version) throw new Error('已切换账号');
  let data;
  if (response.body) {
    try {
      data = JSON.parse(response.body);
    } catch {
      if (response.status < 400) throw new Error('服务器返回内容异常');
    }
  }
  if (response.status < 200 || response.status >= 300) {
    const code = data?.error?.code || 'HTTP_' + response.status;
    if (!anonymous && (response.status === 401 || code === 'INVALID_TOKEN')) {
      setSession('');
      unauthorized();
    }
    throw new ApiError(response.status, code, data?.error?.message || '请求失败（' + response.status + '）');
  }
  return data as T;
}
