import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { Type } from '@sinclair/typebox';
import { ModelError, openaiCompatibleChat } from '@soiljs/models';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  cloudCommandDecision,
  initializeRuntime,
  resetRuntimeForTests,
  runHostTurn,
  setRotationThresholdForTests,
} from '../agent/runtime-host.js';
import { AppError } from '../errors.js';
import { fakeBoundModel, fakeResolvedModel } from '../testkit/fake-model.js';
import { activeModelCalls, noteTransportDispatch, trackModel } from './model-transport.js';
import { completeChat } from './usage.js';
import { completeTranslation } from './translation-call.js';

vi.mock('../net/public-url.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../net/public-url.js')>()),
  assertResolvedPublic: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));
import {
  ModelTrace,
  closeObservability,
  droppedTraceCount,
  flushObservability,
  initializeObservability,
  pseudonym,
  rememberModelSecret,
  resetObservabilityForTests,
  runWithModelTrace,
  serializeTraceError,
  traceReporterInstalled,
  withTraceParent,
} from './observability.js';

const cloud = vi.hoisted(() => ({
  enabled: 'false',
  endpoint: 'http://127.0.0.1:9',
  runtimeToken: '' as string | undefined,
  ingestToken: '' as string | undefined,
  userHash: '' as string | undefined,
  jwt: 'observability-test-jwt-secret',
}));

vi.mock('../config.js', () => ({
  config: {
    get AF_CLOUD_ENABLED() {
      return cloud.enabled;
    },
    get AF_CLOUD_ENDPOINT() {
      return cloud.endpoint;
    },
    get AF_CLOUD_RUNTIME_TOKEN() {
      return cloud.runtimeToken || undefined;
    },
    get AF_CLOUD_INGEST_TOKEN() {
      return cloud.ingestToken || undefined;
    },
    get AF_CLOUD_USER_HASH_SECRET() {
      return cloud.userHash || undefined;
    },
    get JWT_SECRET() {
      return cloud.jwt;
    },
  },
}));

interface PostedTrace {
  authorization: string | undefined;
  url: string | undefined;
  body: {
    producer?: string;
    runtimeId?: string;
    instanceId?: string;
    toSeq?: number;
    items?: Array<{ updateId?: string; metadata?: { userId?: string }; input?: unknown; error?: unknown; spans?: unknown }>;
  };
}

interface ProtocolFrame {
  type?: string;
  runtimeId?: string;
  instanceId?: string;
  runtimeName?: string;
  protocolVersion?: string;
}

const posted: PostedTrace[] = [];
const upgrades: string[] = [];
const hellos: string[] = [];
const frames: ProtocolFrame[] = [];
const sockets = new Set<Socket>();
const socketBuffers = new WeakMap<Socket, Buffer>();
let server: Server;
let port = 0;

function takeTextFrames(socket: Socket, chunk: Buffer): string[] {
  const pending = Buffer.concat([socketBuffers.get(socket) ?? Buffer.alloc(0), chunk]);
  const texts: string[] = [];
  let offset = 0;
  while (offset + 2 <= pending.length) {
    const opcode = (pending[offset] ?? 0) & 0x0f;
    const header = pending[offset + 1];
    if (header === undefined) break;
    const lengthCode = header & 0x7f;
    let headerSize = 2;
    let payloadLength = lengthCode;
    if (lengthCode === 126) {
      if (pending.length < offset + 4) break;
      payloadLength = pending.readUInt16BE(offset + 2);
      headerSize = 4;
    } else if (lengthCode === 127) {
      if (pending.length < offset + 10) break;
      payloadLength = Number(pending.readBigUInt64BE(offset + 2));
      headerSize = 10;
    }
    const masked = (header & 0x80) !== 0;
    const maskSize = masked ? 4 : 0;
    const start = offset + headerSize + maskSize;
    if (pending.length < start + payloadLength) break;
    const mask = masked ? pending.subarray(offset + headerSize, start) : null;
    const payload = Buffer.alloc(payloadLength);
    for (let i = 0; i < payloadLength; i += 1) {
      const byte = pending[start + i] ?? 0;
      payload[i] = mask ? byte ^ (mask[i % 4] ?? 0) : byte;
    }
    if (opcode === 0x1) texts.push(payload.toString('utf8'));
    offset = start + payloadLength;
  }
  socketBuffers.set(socket, pending.subarray(offset));
  return texts;
}

function acceptSocket(req: IncomingMessage, socket: Socket): void {
  upgrades.push(req.url ?? '');
  const key = req.headers['sec-websocket-key'];
  const accept = createHash('sha1')
    .update(`${String(key)}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.on('data', (chunk: Buffer) => {
    for (const text of takeTextFrames(socket, chunk)) {
      let frame: ProtocolFrame;
      try {
        frame = JSON.parse(text) as ProtocolFrame;
      } catch {
        continue;
      }
      frames.push(frame);
      if (frame.type !== 'runtime.hello') continue;
      hellos.push(text);
      const ack = Buffer.from(JSON.stringify({ type: 'runtime.hello_ack', protocolVersion: '1' }));
      socket.write(Buffer.concat([Buffer.from([0x81, ack.length]), ack]));
    }
  });
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        let rawBuf = Buffer.concat(chunks);
        if (req.headers['content-encoding'] === 'gzip') rawBuf = gunzipSync(rawBuf);
        const raw = rawBuf.toString('utf8');
        const body = raw ? (JSON.parse(raw) as PostedTrace['body']) : {};
        posted.push({
          authorization: req.headers.authorization,
          url: req.url,
          body,
        });
        if ((req.url ?? '').startsWith('/v1/ingest/events')) {
          const ackedUpToSeq = typeof body.toSeq === 'number' ? body.toSeq : 0;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ackedUpToSeq }));
          return;
        }
        const items = (body.items ?? []).map((item, index) => ({
          index,
          updateId: item.updateId,
          status: 'accepted',
          id: '11111111-1111-4111-8111-111111111111',
          revision: 1,
          duplicate: false,
        }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items }));
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', acceptSocket);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  port = address && typeof address === 'object' ? address.port : 0;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

afterEach(async () => {
  posted.length = 0;
  upgrades.length = 0;
  hellos.length = 0;
  frames.length = 0;
  cloud.enabled = 'false';
  cloud.runtimeToken = '';
  cloud.ingestToken = '';
  cloud.userHash = '';
  await resetRuntimeForTests();
  await closeObservability();
  resetObservabilityForTests();
  for (const socket of sockets) socket.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function arm(channel: 'a' | 'b' | 'both' | 'off'): void {
  cloud.enabled = channel === 'off' ? 'false' : 'true';
  cloud.endpoint = `http://127.0.0.1:${String(port)}`;
  cloud.runtimeToken = channel === 'a' || channel === 'both' ? 'runtime-token' : '';
  cloud.ingestToken = channel === 'b' || channel === 'both' ? 'soil_ing_test' : '';
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function helloAt(index: number): ProtocolFrame {
  const raw = hellos[index];
  if (!raw) throw new Error(`missing runtime.hello ${String(index)}`);
  return JSON.parse(raw) as ProtocolFrame;
}

describe('dual-channel observability', () => {
  it('opens channel A and channel B independently on the exact endpoints', async () => {
    arm('b');
    expect(initializeObservability('inwit-api')).toBeUndefined();
    expect(traceReporterInstalled()).toBe(true);
    const trace = new ModelTrace('completeChat', 'user-42', ['sk-live-secret-value-123']);
    trace.finish('completed', { output: 'ok' });
    await flushObservability(1500);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe('/api/ingest/traces');
    expect(posted[0]?.authorization).toBe('Bearer soil_ing_test');
    expect(posted[0]?.body.producer).toBe('inwit');
    expect(upgrades).toHaveLength(0);

    await closeObservability();
    resetObservabilityForTests();
    posted.length = 0;
    arm('a');
    await initializeRuntime('inwit-worker');
    await waitFor(
      () => upgrades.length > 0 && hellos.length > 0 && frames.some((frame) => frame.type === 'commands.pull_pending'),
    );
    expect(upgrades[0]).toBe('/v1/connect');
    expect(hellos[0]).toContain('"allowRemoteApproval":false');
    expect(hellos[0]).toContain('"allowRemoteCancel":false');
    expect(hellos[0]).toContain('"allowRemoteSteer":false');
    expect(hellos[0]).toContain('"allowRemoteResume":false');
    const hello = helloAt(0);
    expect(hello.runtimeId).toBe('inwit-worker');
    expect(hello.runtimeName).toBe('inwit-worker');
    expect(hello.instanceId).toEqual(expect.any(String));
    expect(hello.instanceId?.length).toBeGreaterThan(0);
    expect(frames.find((frame) => frame.type === 'commands.pull_pending')).toMatchObject({
      runtimeId: 'inwit-worker',
      instanceId: hello.instanceId,
    });
    expect(traceReporterInstalled()).toBe(false);
    expect(posted).toHaveLength(0);
    expect(cloudCommandDecision('cloud_console')).toEqual({
      allowed: false,
      reason: 'cloud console commands are disabled',
    });
  });

  it('pseudonymizes users and scrubs key values without mutating the caller payload', async () => {
    arm('b');
    cloud.userHash = 'hash-salt';
    initializeObservability('inwit-api');
    const secret = 'sk-live-secret-value-123';
    rememberModelSecret(secret);
    const input = { apiKey: secret, note: `token ${secret}`, password: 'other-password', email: 'person@example.com' };
    const trace = new ModelTrace('completeChat', 'user-42', [secret]);
    trace.annotate({ input });
    trace.finish('failed', {
      error: { code: 'LLM_AUTH_FAILED', message: `rejected ${secret}`, requestStage: 'dispatch', status: 401 },
    });
    await flushObservability(1500);
    const wire = JSON.stringify(posted[0]?.body);
    expect(input.note).toContain(secret);
    expect(wire).not.toContain(secret);
    expect(wire).not.toContain('other-password');
    expect(wire).not.toContain('person@example.com');
    expect(wire).toContain('[REDACTED]');
    const expected = createHmac('sha256', 'hash-salt').update('inwit-user:user-42').digest('hex');
    const item = posted[0]?.body.items?.[0] as { trace?: { metadata?: { userId?: string } } } | undefined;
    expect(item?.trace?.metadata?.userId).toBe(expected);
    expect(pseudonym('user-42')).toBe(expected);
    cloud.userHash = '';
    expect(pseudonym('user-42')).toBe(createHmac('sha256', cloud.jwt).update('inwit-user:user-42').digest('hex'));
    expect(wire).not.toContain('user-42');
  });

  it('records structured preflight and post-dispatch errors, nested parents, and unique call ids', async () => {
    const preflight = serializeTraceError(
      {
        code: 'VALIDATION_ERROR',
        message: 'blocked',
        requestStage: 'admission_rejected',
        status: 400,
      },
      [],
    );
    expect(preflight).toMatchObject({ code: 'VALIDATION_ERROR', requestStage: 'admission_rejected', httpStatus: 400 });
    arm('off');
    const trace = new ModelTrace('digest', 'user-7', [], true);
    const calls: string[] = [];
    await runWithModelTrace(trace, async () => {
      await withTraceParent('tool-span-1', async () => {
        const rejected = trackModel(
          {
            ...fakeBoundModel(() => ({ text: 'unused' })),
            async generate() {
              throw new ModelError({
                code: 'invalid_request',
                message: 'private host',
                uncertainDelivery: false,
                cause: AppError.of(400, 'VALIDATION_ERROR'),
              });
            },
          },
          { provider: 'openai', modelId: 'gpt', baseUrl: 'https://example.test/v1' },
        );
        await expect(rejected.generate({ messages: [{ role: 'user', content: 'no' }] })).rejects.toBeInstanceOf(AppError);
        const failed = trackModel(
          {
            ...fakeBoundModel(() => ({ text: 'unused' })),
            async generate() {
              noteTransportDispatch();
              throw new ModelError({ code: 'network_error', message: 'dropped', uncertainDelivery: true });
            },
          },
          { provider: 'openai', modelId: 'gpt', baseUrl: 'https://example.test/v1' },
        );
        await expect(failed.generate({ messages: [{ role: 'user', content: 'go' }] })).rejects.toMatchObject({
          code: 'LLM_UNAVAILABLE',
        });
        const ok = trackModel(fakeBoundModel(() => ({ text: 'yes' })), {
          provider: 'openai',
          modelId: 'gpt',
          baseUrl: 'https://example.test/v1',
        });
        await ok.generate({ messages: [{ role: 'user', content: 'yes' }] });
      });
    });
    const generations = trace.spans.filter((span) => span.kind === 'generation');
    expect(generations).toHaveLength(3);
    for (const span of generations) {
      expect(span.parentSpanId).toBe('tool-span-1');
      const callId = (span.attributes as { callId?: string } | undefined)?.callId;
      expect(callId).toBeTruthy();
      calls.push(String(callId));
    }
    expect(new Set(calls).size).toBe(3);
    const attributes = generations.map((span) => span.attributes as {
      requestStage?: string;
      deliveryState?: string;
      physicalAttempts?: unknown[];
    });
    expect(attributes[0]).toMatchObject({ requestStage: 'prepared', deliveryState: 'not-sent' });
    expect(attributes[0]?.physicalAttempts).toEqual([{ physicalAttemptIndex: 1 }]);
    expect(attributes[1]).toMatchObject({ requestStage: 'dispatched', deliveryState: 'may-have-been-sent' });
    expect(attributes[1]?.physicalAttempts).toHaveLength(1);
    expect(attributes[2]).toMatchObject({ requestStage: 'response-received', deliveryState: 'response-received' });
  });

  it('projects protocol identity and partial usage without changing the result', async () => {
    const inner = fakeBoundModel(() => ({ text: 'yes' }));
    const input = { messages: [{ role: 'user' as const, content: 'hi' }] };
    const result = await inner.generate(input);
    result.usage = {
      ...result.usage,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      completeness: 'partial',
    };
    const generate = vi.fn().mockResolvedValue(result);
    const bound = trackModel({ ...inner, generate }, {
      provider: 'dashscope', modelId: 'qwen', baseUrl: 'https://example.test/v1',
    });
    const trace = new ModelTrace('partial', 'user', [], true);
    await runWithModelTrace(trace, async () => {
      expect(await bound.generate(input)).toBe(result);
    });
    expect(generate).toHaveBeenCalledWith(input);
    expect(trace.spans.find((span) => span.kind === 'generation')?.attributes).toMatchObject({
      projectionContractVersion: 2,
      channelId: inner.protocolId,
      providerId: 'dashscope',
      modelId: 'qwen',
      usage: { ...result.usage, totalTokens: 15, source: 'provider' },
      physicalAttempts: [{ physicalAttemptIndex: 1, usage: result.usage }],
    });
  });

  it.each(['unknown', 'timeout', 'cancelled', 'admission'] as const)(
    'does not invent usage for an unobserved %s attempt', async (kind) => {
      const error = kind === 'timeout'
        ? new ModelError({ code: 'timeout', message: 'timeout', uncertainDelivery: true })
        : kind === 'cancelled'
          ? new ModelError({ code: 'aborted', message: 'cancelled', uncertainDelivery: false })
          : Object.assign(new Error(kind), kind === 'admission' ? { requestStage: 'admission_rejected' } : {});
      const bound = trackModel({
        ...fakeBoundModel(() => ({ text: 'unused' })),
        async generate() {
          if (kind === 'timeout') noteTransportDispatch();
          throw error;
        },
      }, { provider: 'dashscope', modelId: 'qwen', baseUrl: 'https://example.test/v1' });
      const trace = new ModelTrace(kind, 'user', [], true);
      await runWithModelTrace(trace, async () => {
        await expect(bound.generate({ messages: [] })).rejects.toBeInstanceOf(AppError);
      });
      const attributes = trace.spans.find((span) => span.kind === 'generation')?.attributes;
      expect(attributes).not.toHaveProperty('usage');
      expect(attributes).toMatchObject({
        requestStage: kind === 'timeout' ? 'dispatched' : kind === 'admission' ? 'admission_rejected' : 'prepared',
        deliveryState: kind === 'timeout' ? 'may-have-been-sent' : 'not-sent',
        physicalAttempts: [{ physicalAttemptIndex: 1 }],
      });
    },
  );

  it('survives an offline ingest endpoint and flushes before close', async () => {
    const errors: unknown[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    cloud.enabled = 'true';
    cloud.endpoint = 'http://127.0.0.1:9';
    cloud.ingestToken = 'soil_ing_test';
    initializeObservability('inwit-api');
    const trace = new ModelTrace('completeChat', 'user-42', []);
    trace.annotate({ input: 'OFFLINE-PROMPT-SENTINEL' });
    trace.finish('completed', { output: 'offline' });
    await expect(flushObservability(200)).resolves.toBeUndefined();
    await closeObservability();
    expect(droppedTraceCount()).toBeGreaterThan(0);
    expect(JSON.stringify(errors)).not.toContain('OFFLINE-PROMPT-SENTINEL');
    expect(JSON.stringify(errors)).toContain('af.trace.dropped');

    resetObservabilityForTests();
    arm('b');
    initializeObservability('inwit-api');
    new ModelTrace('completeChat', 'user-42', []).finish('completed', { output: 'live' });
    await flushObservability(1500);
    expect(posted).toHaveLength(1);
    await closeObservability();
    new ModelTrace('completeChat', 'user-42', []).finish('completed', { output: 'after-close' });
    expect(posted).toHaveLength(1);
  });

  it('records pre-dispatch failures as attempts without observed usage', async () => {
    let fetches = 0;
    const bound = trackModel(
      openaiCompatibleChat.bind({
        model: 'gpt-4o-mini',
        apiKey: 'sk-test',
        baseUrl: 'https://example.com/v1',
        maxOutputTokens: 16,
        fetch: async () => {
          fetches += 1;
          noteTransportDispatch();
          return new Response('no', { status: 500 });
        },
      }),
      { provider: 'openai', modelId: 'gpt-4o-mini', baseUrl: 'https://example.com/v1' },
    );
    const trace = new ModelTrace('preflight', 'user-preflight', [], true);
    await runWithModelTrace(trace, async () => {
      await expect(
        bound.generate({ messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 0 }),
      ).rejects.toBeTruthy();
      await expect(
        bound.generate({ messages: [{ role: 'user', content: 'hi' }], signal: AbortSignal.abort() }),
      ).rejects.toBeTruthy();
    });
    expect(fetches).toBe(0);
    const generations = trace.spans.filter((span) => span.kind === 'generation');
    expect(generations).toHaveLength(2);
    for (const span of generations) {
      const attributes = span.attributes as { requestStage?: string; deliveryState?: string; physicalAttempts?: unknown };
      expect(attributes.requestStage).toBe('prepared');
      expect(attributes.deliveryState).toBe('not-sent');
      expect(attributes.physicalAttempts).toEqual([{ physicalAttemptIndex: 1 }]);
    }
  });

  it('records one generation span when a stream consumer breaks before completion', async () => {
    const bound = trackModel(fakeBoundModel(() => ({ text: 'hello world' })), {
      provider: 'openai',
      modelId: 'gpt',
      baseUrl: 'https://example.test/v1',
    });
    const trace = new ModelTrace('stream-break', 'user-stream', [], true);
    await runWithModelTrace(trace, async () => {
      const stream = bound.stream({ messages: [{ role: 'user', content: 'hi' }] });
      for await (const event of stream) {
        if (event.type === 'text.delta') break;
      }
      for await (const event of stream) {
        if (event.type === 'text.delta') break;
      }
    });
    expect(activeModelCalls().size).toBe(0);
    const generations = trace.spans.filter((span) => span.kind === 'generation');
    expect(generations).toHaveLength(1);
    expect(generations[0]?.attributes).toMatchObject({
      requestStage: 'prepared',
      deliveryState: 'not-sent',
    });
  });

  it('scrubs short keys, backed-up channel A events, nested keys, and huge export copies', async () => {
    const huge = 'h'.repeat(120_000);
    const original = { text: huge, usage: { inputTokens: 3, outputTokens: 4 } };
    const nestedKey = 'nested-secret-key-bbbb';
    const parentKey = 'parent-secret-key-aaaa';
    const trace = new ModelTrace('digest', 'user-nested', [parentKey], true);
    await runWithModelTrace(trace, async () => {
      rememberModelSecret(nestedKey);
      trace.add({
        kind: 'tool',
        spanId: 'tool-1',
        name: 'write_card',
        status: 'completed',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        attributes: { businessData: original, modelPresentation: `seen ${nestedKey}` },
      });
    });
    trace.finish('completed', { output: `done ${nestedKey} ${parentKey}` });
    expect(original.text).toHaveLength(120_000);
    const stored = JSON.stringify(trace.spans);
    expect(stored).not.toContain(nestedKey);
    expect(stored).not.toContain(parentKey);
    expect(stored).not.toContain(huge);
    expect(stored).toContain('tool-1');
    expect(stored).toContain('inputTokens');
    expect(stored.length).toBeLessThan(100_000);

    arm('a');
    const runtime = await initializeRuntime('inwit-api');
    await waitFor(() => hellos.length > 0);
    rememberModelSecret('k9Qx');
    for (let index = 0; index < 70; index += 1) {
      rememberModelSecret(`sk-bucket-${String(index).padStart(3, '0')}-secret`);
    }
    await runHostTurn({
      model: fakeBoundModel(() => ({ toolCalls: [{ name: 'k9Qx', arguments: {} }] })),
      provider: 'openai',
      modelId: 'gpt',
      pricing: null,
      instructions: '测试',
      prompt: '写',
      maxIterations: 1,
      tools: [
        {
          name: 'k9Qx',
          description: '写入',
          parameters: Type.Object({}),
          execute: async () => ({ content: [{ type: 'text', text: 'done' }] }),
        },
      ],
      trace: new ModelTrace('channel-a', 'user-a', ['k9Qx']),
    });
    const exported = await runtime.storage.outbox.read({ consumerId: 'cloud-console', limit: 200 });
    const retained = await runtime.storage.outbox.read({ consumerId: 'audit-test', limit: 200 });
    expect(JSON.stringify(exported)).not.toContain('k9Qx');
    expect(JSON.stringify(retained)).toContain('k9Qx');
    expect(JSON.stringify(exported)).not.toContain('sk-bucket-000-secret');
  });

  it('gives two users distinct pseudonyms and an agent to generation tree', async () => {
    arm('b');
    cloud.userHash = 'hash-salt';
    initializeObservability('inwit-api');
    const resolved = fakeResolvedModel(() => ({ text: 'pong' }));
    resolved.bound = trackModel(resolved.bound, {
      provider: resolved.provider,
      modelId: resolved.modelId,
      baseUrl: 'https://example.test/v1',
    });
    await completeChat('user-alpha', { messages: [{ role: 'user', content: 'hi' }] }, { resolved, executionId: 'exec-a' });
    await completeChat('user-beta', { messages: [{ role: 'user', content: 'hi' }] }, { resolved, executionId: 'exec-b' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 't',
            choices: [{ index: 0, message: { role: 'assistant', content: '好' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const snapshot = {
      provider: 'openai' as const,
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.example.com/v1',
      configId: '00000000-0000-4000-8000-000000000001',
      credentialVersionId: '00000000-0000-4000-8000-000000000002',
    };
    await completeTranslation(snapshot, 'sk-translation-secret', 'source', '', undefined, 'user-alpha');
    await completeTranslation(snapshot, 'sk-translation-secret', 'source', '', undefined, 'user-gamma');
    await flushObservability(1500);
    const traces = posted.flatMap((entry) =>
      (entry.body.items ?? []).map((item) => {
        const raw = item as {
          spans?: Array<{ kind?: string; spanId?: string; parentSpanId?: string | null }>;
          trace?: { name?: string; metadata?: { userId?: string } };
        };
        return { name: raw.trace?.name, userId: raw.trace?.metadata?.userId, spans: raw.spans ?? [] };
      }),
    );
    const alpha = createHmac('sha256', 'hash-salt').update('inwit-user:user-alpha').digest('hex');
    const beta = createHmac('sha256', 'hash-salt').update('inwit-user:user-beta').digest('hex');
    const gamma = createHmac('sha256', 'hash-salt').update('inwit-user:user-gamma').digest('hex');
    const ids = traces.map((item) => item.userId);
    expect(ids).toEqual(expect.arrayContaining([alpha, beta, gamma]));
    expect(new Set(ids).size).toBeGreaterThanOrEqual(3);
    expect(ids).not.toContain('user-alpha');
    expect(traces.map((item) => item.name).sort()).toEqual([
      'completeChat',
      'completeChat',
      'translation-call',
      'translation-call',
    ]);
    for (const item of traces) {
      const agent = item.spans.find((span) => span.kind === 'agent');
      const generation = item.spans.find((span) => span.kind === 'generation');
      expect(agent?.spanId).toBeTruthy();
      expect(generation?.parentSpanId).toBe(agent?.spanId);
    }
  });

  it('accepts a wide multibyte trace that per-string clipping still leaves over the item cap', async () => {
    arm('b');
    initializeObservability('inwit-api');
    const originals = Array.from({ length: 12 }, (_, index) => {
      const wide: Record<string, string | { inputTokens: number; outputTokens: number }> = {
        text: `${'中文'.repeat(30)}😀${'h'.repeat(120_000)}`,
        usage: { inputTokens: 10 + index, outputTokens: 2 + index },
      };
      for (let key = 0; key < 300; key += 1) wide[`k${String(key)}`] = `v${String(key)}`;
      return wide;
    });
    const trace = new ModelTrace('digest', 'user-budget', [], true);
    for (let index = 0; index < originals.length; index += 1) {
      const original = originals[index];
      if (!original) throw new Error('missing wide fixture');
      trace.add({
        kind: 'tool',
        spanId: `tool-${String(index)}`,
        name: 'write_card',
        status: 'failed',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        error: { message: `write failed ${String(index)}`, code: 'WRITE_FAILED' },
        attributes: {
          businessData: original,
          modelPresentation: `展示${'文'.repeat(80)}😀`,
        },
      });
    }
    trace.finish('failed', { error: { message: 'trace failed', code: 'TRACE_FAILED' } });
    await flushObservability(1500);
    expect(droppedTraceCount()).toBe(0);
    expect(posted.length).toBeGreaterThan(0);
    const wire = JSON.stringify(posted[0]?.body);
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThan(262_144);
    expect(wire).not.toContain('too-large');
    for (let index = 0; index < originals.length; index += 1) {
      const original = originals[index];
      expect(original?.text).toEqual(`${'中文'.repeat(30)}😀${'h'.repeat(120_000)}`);
      expect(Object.keys(original ?? {})).toHaveLength(302);
      expect(wire).toContain(`tool-${String(index)}`);
      expect(wire).toContain(`"inputTokens":${String(10 + index)}`);
      expect(wire).toContain('WRITE_FAILED');
    }
  });

  it('accepts oversized trace metadata without dropping the trace or touching the caller', async () => {
    arm('b');
    cloud.userHash = 'hash-salt';
    initializeObservability('inwit-api');
    const metadata: Record<string, string> = {
      userId: 'user-budget',
      executionId: 'exec-keep',
    };
    for (let index = 0; index < 12; index += 1) metadata[`field${String(index)}`] = 'x'.repeat(24_000);
    const trace = new ModelTrace('digest', 'user-budget', [], true);
    trace.annotate({ metadata });
    trace.add({
      kind: 'generation',
      spanId: 'gen-budget',
      name: 'dashscope/fake-model',
      status: 'completed',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      attributes: {
        callId: 'call-budget',
        providerId: 'dashscope',
        modelId: 'fake-model',
        finishReason: 'stop',
        requestStage: 'response-received',
        deliveryState: 'response-received',
        usage: { inputTokens: 11, outputTokens: 4 },
        physicalAttempts: [{ physicalAttemptIndex: 1, usage: { inputTokens: 11, outputTokens: 4 } }],
      },
    });
    trace.finish('completed');
    await flushObservability(1500);
    expect(droppedTraceCount()).toBe(0);
    expect(posted).toHaveLength(1);
    const wire = JSON.stringify(posted[0]?.body);
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(200 * 1024);
    const item = posted[0]?.body.items?.[0] as {
      spans?: Array<{ spanId?: string }>;
      trace?: { metadata?: { userId?: string; executionId?: string } };
    };
    expect(item?.trace?.metadata?.userId).toBe(pseudonym('user-budget'));
    expect(item?.trace?.metadata?.executionId).toBe('exec-keep');
    expect(item?.spans?.some((span) => span.spanId === 'gen-budget')).toBe(true);
    const agent = item?.spans?.find((span) => span.spanId !== 'gen-budget');
    expect(agent?.spanId).toBeTruthy();
    expect(wire).toContain('"inputTokens":11');
    expect(wire).toContain('"outputTokens":4');
    expect(metadata['field0']).toHaveLength(24_000);
    expect(metadata['field11']).toBe('x'.repeat(24_000));
    expect(metadata.userId).toBe('user-budget');
    expect(metadata.executionId).toBe('exec-keep');
    cloud.userHash = '';
  });

  it('keeps runtimeId stable and mints a new instanceId when the runtime rotates or reopens', async () => {
    arm('a');
    setRotationThresholdForTests(1);
    await initializeRuntime('inwit-api');
    await waitFor(
      () => hellos.length > 0 && frames.some((frame) => frame.type === 'commands.pull_pending'),
      3000,
    );
    const first = helloAt(0);
    expect(first.runtimeId).toBe('inwit-api');
    expect(first.runtimeName).toBe('inwit-api');
    expect(first.instanceId).toEqual(expect.any(String));
    expect(first.instanceId?.length).toBeGreaterThan(0);
    expect(frames.find((frame) => frame.type === 'commands.pull_pending')).toMatchObject({
      runtimeId: 'inwit-api',
      instanceId: first.instanceId,
    });

    const turn = (prompt: string) =>
      runHostTurn({
        model: fakeBoundModel(() => ({ text: 'ok' })),
        provider: 'openai',
        modelId: 'gpt',
        pricing: null,
        instructions: '测试',
        prompt,
        maxIterations: 1,
        tools: [],
        trace: new ModelTrace('rotate', 'user-rot', []),
      });
    await turn('第一轮');
    await turn('第二轮');
    await waitFor(() => hellos.length >= 2, 3000);
    const second = helloAt(1);
    expect(second.runtimeId).toBe('inwit-api');
    expect(second.runtimeName).toBe('inwit-api');
    expect(second.instanceId).toEqual(expect.any(String));
    expect(second.instanceId?.length).toBeGreaterThan(0);
    expect(second.instanceId).not.toBe(first.instanceId);
    // The HTTP hello can arrive before the new socket sends its pull.
    await waitFor(
      () =>
        frames.some((frame) => frame.type === 'commands.pull_pending' && frame.instanceId === second.instanceId) &&
        posted.some((entry) => entry.url === '/v1/ingest/events' && entry.body.instanceId === second.instanceId),
      3000,
    );
    const pulls = frames.filter((frame) => frame.type === 'commands.pull_pending');
    expect(pulls.map((frame) => frame.runtimeId)).toEqual(pulls.map(() => 'inwit-api'));
    expect(new Set(pulls.map((frame) => frame.instanceId))).toEqual(new Set([first.instanceId, second.instanceId]));

    const ingests = posted.filter((entry) => entry.url === '/v1/ingest/events');
    expect(ingests.length).toBeGreaterThan(0);
    expect(new Set(ingests.map((entry) => entry.body.instanceId))).toEqual(
      new Set([first.instanceId, second.instanceId]),
    );
    for (const entry of ingests) {
      expect(entry.authorization).toBe('Bearer runtime-token');
      expect(entry.body.runtimeId).toBe('inwit-api');
      expect(entry.body.instanceId).toEqual(expect.any(String));
      expect(entry.body.instanceId?.length).toBeGreaterThan(0);
    }

    const seen = new Set([first.instanceId, second.instanceId]);
    await resetRuntimeForTests();
    await closeObservability();
    resetObservabilityForTests();
    hellos.length = 0;
    frames.length = 0;
    posted.length = 0;
    arm('a');
    await initializeRuntime('inwit-worker');
    await waitFor(
      () => hellos.length > 0 && frames.some((frame) => frame.type === 'commands.pull_pending'),
      3000,
    );
    const worker = helloAt(0);
    expect(worker.runtimeId).toBe('inwit-worker');
    expect(worker.runtimeName).toBe('inwit-worker');
    expect(worker.instanceId).toEqual(expect.any(String));
    expect(worker.instanceId?.length).toBeGreaterThan(0);
    expect(seen.has(worker.instanceId)).toBe(false);
    expect(frames.find((frame) => frame.type === 'commands.pull_pending')).toMatchObject({
      runtimeId: 'inwit-worker',
      instanceId: worker.instanceId,
    });

    const workerInstance = worker.instanceId;
    await resetRuntimeForTests();
    await closeObservability();
    resetObservabilityForTests();
    hellos.length = 0;
    frames.length = 0;
    arm('a');
    await initializeRuntime('inwit-worker');
    await waitFor(() => hellos.length > 0, 3000);
    const reopened = helloAt(0);
    expect(reopened.runtimeId).toBe('inwit-worker');
    expect(reopened.instanceId).toEqual(expect.any(String));
    expect(reopened.instanceId?.length).toBeGreaterThan(0);
    expect(reopened.instanceId).not.toBe(workerInstance);
  });

  it('groups conversation turns on one session and keeps each execution its own trace', async () => {
    arm('b');
    initializeObservability('inwit-api');
    const conversationId = '11111111-1111-4111-8111-111111111111';
    const otherConversationId = '22222222-2222-4222-8222-222222222222';
    const open = (name: string, sessionId: string, hostRunId: string, hostSessionId: string) => {
      const trace = new ModelTrace(name, 'user-session', [], true);
      trace.annotate({
        sessionNamespace: 'inwit.conversation',
        sessionId,
        hostRunId,
        hostSessionId,
        metadata: { jobId: `job-${hostRunId}`, executionId: hostRunId, conversationId: sessionId },
      });
      trace.finish('completed', { output: hostRunId });
      return trace.id;
    };
    const firstId = open('conversation', conversationId, 'exec-1', 'runtime-session-1');
    const retryId = open('conversation', conversationId, 'exec-2', 'runtime-session-2');
    const otherId = open('conversation', otherConversationId, 'exec-3', 'runtime-session-3');
    await flushObservability(1500);
    expect(droppedTraceCount()).toBe(0);
    const traces = posted
      .filter((entry) => entry.url === '/api/ingest/traces')
      .flatMap((entry) => entry.body.items ?? [])
      .map((item) => {
        const raw = item as {
          updateId?: string;
          revision?: number;
          trace?: {
            externalTraceId?: string;
            revision?: number;
            updateId?: string;
            sessionNamespace?: string;
            sessionId?: string;
            hostSessionId?: string;
            hostRunId?: string;
          };
        };
        return { updateId: raw.updateId, revision: raw.revision, trace: raw.trace };
      });
    expect(traces).toHaveLength(3);
    const byRun = new Map(traces.map((item) => [item.trace?.hostRunId, item]));
    const first = byRun.get('exec-1');
    const retry = byRun.get('exec-2');
    const other = byRun.get('exec-3');
    expect(first?.trace).toMatchObject({
      externalTraceId: firstId,
      revision: 1,
      sessionNamespace: 'inwit.conversation',
      sessionId: conversationId,
      hostSessionId: 'runtime-session-1',
      hostRunId: 'exec-1',
    });
    expect(retry?.trace).toMatchObject({
      externalTraceId: retryId,
      revision: 1,
      sessionNamespace: 'inwit.conversation',
      sessionId: conversationId,
      hostSessionId: 'runtime-session-2',
      hostRunId: 'exec-2',
    });
    expect(other?.trace?.sessionId).toBe(otherConversationId);
    expect(first?.trace?.externalTraceId).not.toBe(retry?.trace?.externalTraceId);
    expect(first?.trace?.sessionId).not.toBe(first?.trace?.hostSessionId);
    expect(first?.updateId).toBe(`${firstId}:1`);
    expect(retry?.updateId).toBe(`${retryId}:1`);
    expect(other?.updateId).toBe(`${otherId}:1`);
    expect(traces.map((item) => item.revision)).toEqual([1, 1, 1]);
  });

  it('groups retries of one job on jobId and leaves another job in its own session', async () => {
    arm('b');
    initializeObservability('inwit-api');
    const jobId = '55555555-5555-4555-8555-555555555555';
    const otherJobId = '66666666-6666-4666-8666-666666666666';
    const open = (hostRunId: string, sessionId: string) => {
      const trace = new ModelTrace('concept_extract', 'user-session', [], true);
      trace.annotate({
        sessionNamespace: 'inwit.job',
        sessionId,
        hostRunId,
        hostSessionId: `runtime-${hostRunId}`,
        metadata: { jobId: sessionId, executionId: hostRunId },
      });
      trace.finish('completed', { output: hostRunId });
      return trace.id;
    };
    const firstId = open('exec-a', jobId);
    const retryId = open('exec-b', jobId);
    const otherId = open('exec-c', otherJobId);
    await flushObservability(1500);
    const traces = posted
      .filter((entry) => entry.url === '/api/ingest/traces')
      .flatMap((entry) => entry.body.items ?? [])
      .map((item) => {
        const raw = item as {
          trace?: {
            externalTraceId?: string;
            revision?: number;
            sessionNamespace?: string;
            sessionId?: string;
            hostRunId?: string;
          };
        };
        return raw.trace;
      });
    expect(traces).toHaveLength(3);
    expect(traces.filter((item) => item?.sessionId === jobId).map((item) => item?.externalTraceId).sort()).toEqual(
      [firstId, retryId].sort(),
    );
    expect(traces.find((item) => item?.externalTraceId === otherId)?.sessionId).toBe(otherJobId);
    for (const item of traces) {
      expect(item?.sessionNamespace).toBe('inwit.job');
      expect(item?.revision).toBe(1);
      expect(item?.externalTraceId).not.toBe(item?.hostRunId);
    }
  });

  it('keeps a conversation session when a later annotate supplies a job session', async () => {
    arm('b');
    initializeObservability('inwit-api');
    const trace = new ModelTrace('conversation', 'user-session', [], true);
    trace.annotate({
      sessionNamespace: 'inwit.conversation',
      sessionId: '11111111-1111-4111-8111-111111111111',
      hostSessionId: 'runtime-1',
      hostRunId: 'exec-1',
    });
    trace.annotate({
      sessionNamespace: 'inwit.job',
      sessionId: '55555555-5555-4555-8555-555555555555',
      hostSessionId: 'runtime-2',
    });
    trace.annotate({ sessionNamespace: 'inwit.job' });
    trace.finish('completed', { output: 'kept' });
    await flushObservability(1500);
    const item = posted[0]?.body.items?.[0] as {
      trace?: { sessionNamespace?: string; sessionId?: string; hostSessionId?: string; hostRunId?: string };
    };
    expect(item?.trace).toMatchObject({
      sessionNamespace: 'inwit.conversation',
      sessionId: '11111111-1111-4111-8111-111111111111',
      hostSessionId: 'runtime-2',
      hostRunId: 'exec-1',
    });
  });

  it('does not invent a session for a trace that never received one', async () => {
    arm('b');
    initializeObservability('inwit-api');
    const trace = new ModelTrace('translation-call', 'user-session', [], true);
    trace.annotate({
      hostRunId: 'exec-translate',
      metadata: { provider: 'dashscope', model: 'qwen-plus' },
    });
    trace.finish('completed', { output: '译文' });
    await flushObservability(1500);
    const item = posted[0]?.body.items?.[0] as {
      trace?: { sessionNamespace?: string; sessionId?: string; hostRunId?: string; name?: string };
    };
    expect(item?.trace?.name).toBe('translation-call');
    expect(item?.trace?.hostRunId).toBe('exec-translate');
    expect(item?.trace?.sessionNamespace).toBeUndefined();
    expect(item?.trace?.sessionId).toBeUndefined();
  });

  it('keeps observation identity when the export is trimmed to the item budget', async () => {
    arm('b');
    cloud.userHash = 'hash-salt';
    initializeObservability('inwit-api');
    const conversationId = '11111111-1111-4111-8111-111111111111';
    const assistantMessageId = '33333333-3333-4333-8333-333333333333';
    const metadata: Record<string, string> = {
      userId: 'user-budget',
      jobId: '55555555-5555-4555-8555-555555555555',
      executionId: 'exec-keep',
      conversationId,
      assistantMessageId,
    };
    for (let index = 0; index < 12; index += 1) metadata[`field${String(index)}`] = 'x'.repeat(24_000);
    const trace = new ModelTrace('conversation', 'user-budget', [], true);
    trace.annotate({
      sessionNamespace: 'inwit.conversation',
      sessionId: conversationId,
      hostSessionId: 'runtime-budget',
      hostRunId: 'exec-keep',
      metadata,
    });
    trace.add({
      kind: 'generation',
      spanId: 'gen-budget',
      name: 'dashscope/fake-model',
      status: 'completed',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      attributes: {
        callId: 'call-budget',
        providerId: 'dashscope',
        modelId: 'fake-model',
        finishReason: 'stop',
        requestStage: 'response-received',
        deliveryState: 'response-received',
        usage: { inputTokens: 11, outputTokens: 4 },
        physicalAttempts: [{ physicalAttemptIndex: 1, usage: { inputTokens: 11, outputTokens: 4 } }],
      },
    });
    trace.finish('completed', { input: '中文'.repeat(80_000) });
    await flushObservability(1500);
    expect(droppedTraceCount()).toBe(0);
    expect(posted).toHaveLength(1);
    const wire = JSON.stringify(posted[0]?.body);
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(200 * 1024);
    const item = posted[0]?.body.items?.[0] as {
      revision?: number;
      trace?: {
        externalTraceId?: string;
        revision?: number;
        sessionNamespace?: string;
        sessionId?: string;
        hostSessionId?: string;
        hostRunId?: string;
        metadata?: {
          userId?: string;
          jobId?: string;
          executionId?: string;
          conversationId?: string;
          assistantMessageId?: string;
        };
      };
    };
    expect(item?.revision).toBe(1);
    expect(item?.trace).toMatchObject({
      externalTraceId: trace.id,
      revision: 1,
      sessionNamespace: 'inwit.conversation',
      sessionId: conversationId,
      hostSessionId: 'runtime-budget',
      hostRunId: 'exec-keep',
    });
    expect(item?.trace?.metadata).toMatchObject({
      userId: pseudonym('user-budget'),
      jobId: metadata.jobId,
      executionId: 'exec-keep',
      conversationId,
      assistantMessageId,
    });
    expect(item?.trace?.sessionId).not.toBe(item?.trace?.hostSessionId);
    expect(metadata.field0).toHaveLength(24_000);
    cloud.userHash = '';
  });
});
