import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomUUID } from 'node:crypto';
import {
  cloudConnector,
  createTraceReporter,
  type CloudConnector,
  type CloudTraceReporter,
  type TraceSpanInput,
  type TraceStatus,
} from '@soiljs/cloud';
import type { JsonValue } from '@soiljs/models';
import { config } from '../config.js';

export const REDACT_FIELDS = [
  'apiKey',
  'apiKeyEnc',
  'apiKeyEncrypted',
  'decryptedApiKey',
  'authorization',
  'cookie',
  'email',
  'userEmail',
  'password',
  'token',
  'secret',
  'headers',
  'rawResponse',
];

const rememberedSecrets: string[] = [];
let reporter: CloudTraceReporter | undefined;
let connector: CloudConnector | undefined;
let initialized = false;
let droppedCount = 0;

export function rememberedModelSecrets(): readonly string[] {
  return rememberedSecrets;
}

/**
 * Remember a decrypted key so both channels can scrub it out of export copies.
 * Empty and whitespace-only values are ignored. Keys are not evicted: an
 * outbox event or an unflushed trace can still carry one after its run ends.
 * `resetObservabilityForTests` clears the set.
 */
export function rememberModelSecret(secret: string | null | undefined): void {
  if (!secret || secret.trim().length === 0) return;
  currentModelTrace()?.addSecrets([secret]);
  if (!rememberedSecrets.includes(secret)) rememberedSecrets.push(secret);
}

export function droppedTraceCount(): number {
  return droppedCount;
}

export function cloudEnabled(): boolean {
  return config.AF_CLOUD_ENABLED === 'true';
}

export function initializeObservability(runtimeName: 'inwit-api' | 'inwit-worker'): CloudConnector | undefined {
  if (initialized) return connector;
  initialized = true;
  if (!cloudEnabled()) return undefined;
  const endpoint = config.AF_CLOUD_ENDPOINT;
  if (config.AF_CLOUD_INGEST_TOKEN) {
    reporter = createTraceReporter({
      endpoint,
      token: config.AF_CLOUD_INGEST_TOKEN,
      producer: 'inwit',
      payloadMode: 'redacted_full',
      redactFields: REDACT_FIELDS,
      onDrop(event) {
        droppedCount += event.count;
        console.error('af.trace.dropped', { reason: event.reason, count: event.count, total: event.total });
      },
    });
  }
  if (config.AF_CLOUD_RUNTIME_TOKEN) {
    connector = wrapConnector(cloudConnector(cloudConnectorOptions(runtimeName)));
  }
  return connector;
}

function cloudConnectorOptions(runtimeName: 'inwit-api' | 'inwit-worker') {
  return {
    endpoint: config.AF_CLOUD_ENDPOINT,
    token: config.AF_CLOUD_RUNTIME_TOKEN ?? '',
    // Stable across restarts and idle rotations. ephemeral mints a new instanceId on every open().
    runtimeId: runtimeName,
    runtimeName,
    ephemeral: true as const,
    configuration: { mode: 'code' as const },
    commands: {
      allowRemoteApproval: false,
      allowRemoteCancel: false,
      allowRemoteSteer: false,
      allowRemoteResume: false,
    },
    observability: {
      payloadMode: 'redacted_full' as const,
      streamRealtimeDeltas: false,
      artifacts: { mode: 'none' as const },
      redactFields: REDACT_FIELDS,
    },
  };
}

function wrapConnector(raw: CloudConnector): CloudConnector {
  return {
    get runtimeId() {
      return raw.runtimeId;
    },
    get instanceId() {
      return raw.instanceId;
    },
    get connected() {
      return raw.connected;
    },
    open: async (runtime) => {
      const outbox = runtime.storage.outbox;
      const read = outbox.read.bind(outbox);
      if (!('inwitScrub' in outbox)) {
        outbox.read = async (query) => {
          const page = await read(query);
          if (query.consumerId !== 'cloud-console') return page;
          return scrub(page, rememberedSecrets);
        };
        Object.defineProperty(outbox, 'inwitScrub', { value: true });
      }
      return raw.open(runtime);
    },
    flush: (timeoutMs) => raw.flush(timeoutMs),
    close: (options) => raw.close(options),
    onDurableEvent(event) {
      raw.onDurableEvent(scrub(event, rememberedSecrets));
    },
    onRealtimeEvent(event) {
      raw.onRealtimeEvent(scrub(event, rememberedSecrets));
    },
  };
}

/** Replace Channel A after the memory runtime rotates. Channel B stays up. */
export async function rebindCloudConnector(
  runtimeName: 'inwit-api' | 'inwit-worker',
): Promise<CloudConnector | undefined> {
  if (connector) {
    await connector.flush(3000).catch(() => undefined);
    await connector.close({ flushTimeoutMs: 0 }).catch(() => undefined);
    connector = undefined;
  }
  if (!cloudEnabled() || !config.AF_CLOUD_RUNTIME_TOKEN) return undefined;
  connector = wrapConnector(cloudConnector(cloudConnectorOptions(runtimeName)));
  return connector;
}

export function observabilityConnector(): CloudConnector | undefined {
  return connector;
}

export function pseudonym(userId: string): string {
  const salt = config.AF_CLOUD_USER_HASH_SECRET || config.JWT_SECRET;
  return createHmac('sha256', salt).update(`inwit-user:${userId}`).digest('hex');
}

/** Scrub secret values out of a copy. Does not mutate the input. */
export function scrub<T>(value: T, secrets: readonly string[]): T {
  if (value === undefined) return value;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return value;
  }
  if (serialized === undefined) return value;
  let clean = serialized;
  for (const secret of secrets) {
    if (!secret) continue;
    const needle = JSON.stringify(secret).slice(1, -1);
    if (needle) clean = clean.split(needle).join('[REDACTED]');
  }
  try {
    return JSON.parse(clean) as T;
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function readString(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 1024) : undefined;
}

export function serializeTraceError(error: unknown, secrets: readonly string[]): JsonValue {
  return scrub(extractTraceError(error), secrets);
}

function extractTraceError(error: unknown): JsonValue {
  if (typeof error === 'string') return { message: error.slice(0, 1024) || 'Unknown error' };
  const record = asRecord(error);
  if (!record) return { message: 'Unknown error' };
  const message =
    (error instanceof Error && error.message ? error.message.slice(0, 1024) : undefined) ||
    readString(record, 'message') ||
    'Unknown error';
  const code =
    readString(record, 'code') ??
    (error instanceof Error && error.name !== 'Error' ? error.name.slice(0, 128) : undefined);
  const reason = readString(record, 'reason');
  const requestStage = readString(record, 'requestStage');
  const statusCode =
    typeof record.statusCode === 'number' && Number.isInteger(record.statusCode)
      ? record.statusCode
      : typeof record.status === 'number' && Number.isInteger(record.status) && record.status >= 100 && record.status <= 599
        ? record.status
        : undefined;
  const out: Record<string, JsonValue> = { message };
  if (code) out.code = code;
  if (reason) out.reason = reason;
  if (requestStage) out.requestStage = requestStage;
  if (statusCode !== undefined) out.httpStatus = statusCode;
  return out;
}

export interface TraceFinishOptions {
  stopReason?: string;
  error?: unknown;
  input?: unknown;
  output?: unknown;
}

export interface TraceAnnotation {
  input?: unknown;
  output?: unknown;
  /** 观测 Session。必须与 sessionId 成对出现，且第一次成对写入后不再被覆盖。 */
  sessionNamespace?: string;
  sessionId?: string;
  hostSessionId?: string;
  hostRunId?: string;
  tags?: readonly string[];
  metadata?: Record<string, unknown>;
}

const TRACE_TEXT_CAP = 24_000;
/** Hard cap for the export copy. The reporter envelope sits on top of this JSON. */
const TRACE_BYTE_BUDGET = 200 * 1024;
/** Leave room so the posted ingest body, not only the export copy, stays within 200KiB. */
const TRACE_FIT_TARGET = TRACE_BYTE_BUDGET - 4 * 1024;
const OPTIONAL_PAYLOAD_KEYS = [
  'businessData',
  'modelPresentation',
  'parsedArgs',
  'inputMessages',
  'outputMessage',
  'reasoningContent',
] as const;

export function clipTraceText(value: string): string {
  return value.length > TRACE_TEXT_CAP ? `${value.slice(0, TRACE_TEXT_CAP)}…` : value;
}

function boundJson(value: unknown): JsonValue | undefined {
  try {
    const parsed = JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
    return clipJson(parsed, 0);
  } catch {
    return undefined;
  }
}

function clipJson(value: JsonValue, depth: number): JsonValue {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') return clipTraceText(value);
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => clipJson(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, child] of Object.entries(value).slice(0, 40)) {
      if (child === undefined) continue;
      out[key] = clipJson(child, depth + 1);
    }
    return out;
  }
  return value;
}

function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return TRACE_BYTE_BUDGET + 1;
  }
}

/** Truncate on a UTF-8 boundary so CJK and emoji stay valid JSON. */
function clipUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const mark = '…';
  const room = Math.max(0, maxBytes - Buffer.byteLength(mark, 'utf8'));
  const buf = Buffer.from(value, 'utf8');
  let end = Math.min(buf.length, room);
  // A continuation byte at the cut means the character is incomplete. Step back to its lead and drop it.
  if (end < buf.length) {
    while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  }
  return `${buf.subarray(0, end).toString('utf8')}${mark}`;
}

function scaleJsonStrings(value: JsonValue, ratio: number): JsonValue {
  if (typeof value === 'string') {
    const size = Buffer.byteLength(value, 'utf8');
    return clipUtf8(value, Math.max(1, Math.floor(size * ratio)));
  }
  if (Array.isArray(value)) return value.map((item) => scaleJsonStrings(item, ratio));
  if (value && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, child] of Object.entries(value)) out[key] = scaleJsonStrings(child, ratio);
    return out;
  }
  return value;
}

function shrinkJson(value: JsonValue, maxBytes: number): JsonValue {
  if (jsonBytes(value) <= maxBytes) return value;
  if (typeof value === 'string') return clipUtf8(value, Math.max(0, maxBytes - 2));
  const ratio = Math.max(0.05, maxBytes / Math.max(1, jsonBytes(value)));
  const scaled = scaleJsonStrings(value, ratio);
  if (jsonBytes(scaled) <= maxBytes) return scaled;
  return scaleJsonStrings(scaled, Math.max(0.05, maxBytes / Math.max(1, jsonBytes(scaled))));
}

function capWide(value: JsonValue, maxKeys: number): JsonValue {
  if (Array.isArray(value)) return value.slice(0, maxKeys).map((item) => capWide(item, maxKeys));
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  const kept = entries.length <= maxKeys ? entries : entries.slice(0, maxKeys);
  if (entries.length > maxKeys && !kept.some(([key]) => key === 'usage')) {
    const usage = entries.find(([key]) => key === 'usage');
    if (usage) kept.push(usage);
  }
  return Object.fromEntries(kept.map(([key, child]) => [key, capWide(child, maxKeys)]));
}

function truncationMarker(originalBytes: number, value: JsonValue): JsonValue {
  const usage =
    value && typeof value === 'object' && !Array.isArray(value) && 'usage' in value ? value.usage : undefined;
  return {
    _truncated: true,
    originalBytes,
    ...(usage !== undefined ? { usage } : {}),
  };
}

interface BudgetSlot {
  originalBytes: number;
  get: () => JsonValue;
  set: (value: JsonValue) => void;
}

function trackBudgetSlot(slots: BudgetSlot[], holder: object, key: string): void {
  const record = holder as Record<string, JsonValue | undefined>;
  const current = record[key];
  if (current === undefined) return;
  slots.push({
    originalBytes: jsonBytes(current),
    get: () => record[key] as JsonValue,
    set: (value) => {
      record[key] = value;
    },
  });
}

const PROTECTED_METADATA_KEYS = new Set([
  'userId',
  'hostSessionId',
  'hostRunId',
  'executionId',
  'jobId',
  'conversationId',
  'assistantMessageId',
  'capability',
  'sessionNamespace',
  'sessionId',
  'turnId',
  'usage',
  '_truncatedSpans',
]);
const PROTECTED_ATTRIBUTE_KEYS = new Set(['callId', 'physicalAttempts', 'usage', 'requestStage']);
const PROTECTED_ERROR_KEYS = new Set(['code', 'requestStage', 'httpStatus', 'statusCode']);

interface BudgetSpan {
  spanId?: string;
  parentSpanId?: string | null;
  kind?: string;
  name?: string;
  status?: string;
  startedAt?: string | null;
  endedAt?: string | null;
  input?: JsonValue;
  output?: JsonValue;
  error?: JsonValue;
  metadata?: Record<string, JsonValue>;
  attributes?: Record<string, JsonValue | undefined>;
}

interface BudgetTrace {
  externalTraceId?: string | undefined;
  sessionNamespace?: string | undefined;
  sessionId?: string | undefined;
  hostSessionId?: string | undefined;
  hostRunId?: string | undefined;
  input?: JsonValue;
  output?: JsonValue;
  error?: JsonValue;
  metadata?: Record<string, JsonValue>;
  spans?: BudgetSpan[];
}

function isJsonRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function underBudget(value: unknown): boolean {
  return jsonBytes(value) <= TRACE_FIT_TARGET;
}

function trackMetadataSlots(slots: BudgetSlot[], metadata: Record<string, JsonValue> | undefined): void {
  if (!metadata) return;
  for (const key of Object.keys(metadata)) {
    if (PROTECTED_METADATA_KEYS.has(key) || key === '_truncated') continue;
    trackBudgetSlot(slots, metadata, key);
  }
}

function trackErrorText(slots: BudgetSlot[], error: JsonValue | undefined): void {
  if (!isJsonRecord(error)) return;
  for (const key of Object.keys(error)) {
    if (PROTECTED_ERROR_KEYS.has(key)) continue;
    trackBudgetSlot(slots, error, key);
  }
}

function collectBudgetSlots(copy: BudgetTrace): BudgetSlot[] {
  const slots: BudgetSlot[] = [];
  if (copy.input !== undefined) trackBudgetSlot(slots, copy, 'input');
  if (copy.output !== undefined) trackBudgetSlot(slots, copy, 'output');
  trackMetadataSlots(slots, copy.metadata);
  trackErrorText(slots, copy.error);
  for (const span of copy.spans ?? []) {
    if (span.input !== undefined) trackBudgetSlot(slots, span, 'input');
    if (span.output !== undefined) trackBudgetSlot(slots, span, 'output');
    trackMetadataSlots(slots, span.metadata);
    trackErrorText(slots, span.error);
    if (span.attributes) {
      for (const key of OPTIONAL_PAYLOAD_KEYS) {
        if (span.attributes[key] !== undefined) trackBudgetSlot(slots, span.attributes, key);
      }
    }
  }
  return slots;
}

function collapseMetadata(metadata: Record<string, JsonValue> | undefined): boolean {
  if (!metadata) return false;
  const omitted: string[] = [];
  let originalBytes = 0;
  for (const key of Object.keys(metadata)) {
    if (PROTECTED_METADATA_KEYS.has(key) || key === '_truncated') continue;
    originalBytes += jsonBytes(metadata[key]);
    omitted.push(key);
  }
  if (omitted.length === 0) return false;
  for (const key of omitted) delete metadata[key];
  metadata._truncated = { _truncated: true, omittedKeys: omitted, originalBytes };
  return true;
}

function capErrorText(error: JsonValue | undefined, maxBytes: number): boolean {
  if (!isJsonRecord(error)) return false;
  let changed = false;
  for (const key of Object.keys(error)) {
    if (PROTECTED_ERROR_KEYS.has(key)) continue;
    const value = error[key];
    if (typeof value === 'string') {
      const next = clipUtf8(value, maxBytes);
      if (next !== value) {
        error[key] = next;
        changed = true;
      }
    } else if (value !== undefined && jsonBytes(value) > maxBytes) {
      error[key] = truncationMarker(jsonBytes(value), value);
      changed = true;
    }
  }
  return changed;
}

function stripOptional(span: BudgetSpan): boolean {
  let changed = false;
  if (span.input !== undefined) {
    delete span.input;
    changed = true;
  }
  if (span.output !== undefined) {
    delete span.output;
    changed = true;
  }
  if (collapseMetadata(span.metadata)) changed = true;
  if (span.attributes) {
    for (const key of Object.keys(span.attributes)) {
      if (PROTECTED_ATTRIBUTE_KEYS.has(key)) continue;
      if (span.attributes[key] !== undefined) {
        delete span.attributes[key];
        changed = true;
      }
    }
  }
  if (capErrorText(span.error, 256)) changed = true;
  return changed;
}

function readUsageTotals(span: BudgetSpan, into: { inputTokens: number; outputTokens: number }): void {
  const attributes = span.attributes;
  if (!attributes) return;
  const buckets: JsonValue[] = [];
  if (attributes.usage !== undefined) buckets.push(attributes.usage);
  const business = attributes.businessData;
  if (isJsonRecord(business) && business.usage !== undefined) buckets.push(business.usage);
  const attempts = attributes.physicalAttempts;
  if (Array.isArray(attempts)) {
    for (const attempt of attempts) {
      if (isJsonRecord(attempt) && attempt.usage !== undefined) buckets.push(attempt.usage);
    }
  }
  for (const bucket of buckets) {
    if (!isJsonRecord(bucket)) continue;
    if (typeof bucket.inputTokens === 'number') into.inputTokens += bucket.inputTokens;
    if (typeof bucket.outputTokens === 'number') into.outputTokens += bucket.outputTokens;
  }
}

function rootSpan(copy: BudgetTrace): BudgetSpan | undefined {
  const spans = copy.spans ?? [];
  return (
    spans.find((span) => span.kind === 'agent') ??
    spans.find((span) => span.spanId !== undefined && span.spanId === copy.externalTraceId) ??
    spans[0]
  );
}

/** Last resort when payload and metadata trimming still leave the export over budget. */
function enforceTraceBudget(copy: BudgetTrace): void {
  const tighten = (): boolean => {
    if (underBudget(copy)) return false;
    let changed = collapseMetadata(copy.metadata);
    for (const span of copy.spans ?? []) {
      if (collapseMetadata(span.metadata)) changed = true;
      if (capErrorText(span.error, 1024)) changed = true;
    }
    if (capErrorText(copy.error, 1024)) changed = true;
    if (changed) return true;
    const root = rootSpan(copy);
    for (const span of copy.spans ?? []) {
      if (span === root) continue;
      if (stripOptional(span)) changed = true;
    }
    if (changed) return true;
    if (copy.input !== undefined || copy.output !== undefined) {
      delete copy.input;
      delete copy.output;
      return true;
    }
    const spans = copy.spans ?? [];
    const victim = [...spans].reverse().find((span) => span !== root);
    if (!victim) {
      if (root && stripOptional(root)) return true;
      if (capErrorText(copy.error, 64)) return true;
      if (root) capErrorText(root.error, 64);
      return false;
    }
    const totals = { inputTokens: 0, outputTokens: 0 };
    readUsageTotals(victim, totals);
    copy.spans = spans.filter((span) => span !== victim);
    const metadata = (copy.metadata ??= {});
    const removed = metadata._truncatedSpans;
    metadata._truncatedSpans = (typeof removed === 'number' ? removed : 0) + 1;
    if (totals.inputTokens > 0 || totals.outputTokens > 0) {
      const current = isJsonRecord(metadata.usage) ? metadata.usage : {};
      const input = typeof current.inputTokens === 'number' ? current.inputTokens : 0;
      const output = typeof current.outputTokens === 'number' ? current.outputTokens : 0;
      metadata.usage = {
        inputTokens: input + totals.inputTokens,
        outputTokens: output + totals.outputTokens,
      };
    }
    return true;
  };
  for (let pass = 0; pass < 64 && !underBudget(copy); pass += 1) {
    if (!tighten()) break;
  }
}

function restoreTraceIdentity(copy: BudgetTrace, identity: BudgetTrace): void {
  if (identity.sessionNamespace) copy.sessionNamespace = identity.sessionNamespace;
  if (identity.sessionId) copy.sessionId = identity.sessionId;
  if (identity.hostSessionId) copy.hostSessionId = identity.hostSessionId;
  if (identity.hostRunId) copy.hostRunId = identity.hostRunId;
  if (identity.externalTraceId) copy.externalTraceId = identity.externalTraceId;
}

/**
 * Shrink an export copy until its JSON fits the ingest item budget.
 * Identity, usage, and compact error codes stay. Live objects are not this copy.
 * Top-level sessionNamespace / sessionId are restored after trimming so the
 * ingest item still groups the trace.
 */
function fitTraceBudget<T>(payload: T): T {
  const copy = JSON.parse(JSON.stringify(payload)) as BudgetTrace;
  const identity: BudgetTrace = {
    externalTraceId: copy.externalTraceId,
    sessionNamespace: copy.sessionNamespace,
    sessionId: copy.sessionId,
    hostSessionId: copy.hostSessionId,
    hostRunId: copy.hostRunId,
  };
  if (!underBudget(copy)) {
    const slots = collectBudgetSlots(copy);
    if (slots.length > 0) {
      const optional = slots.reduce((sum, slot) => sum + slot.originalBytes, 0);
      const allowance = Math.max(0, TRACE_FIT_TARGET - Math.max(0, jsonBytes(copy) - optional));
      const ratio = optional > 0 ? allowance / optional : 0;
      for (const slot of slots) {
        slot.set(shrinkJson(slot.get(), Math.max(32, Math.floor(slot.originalBytes * ratio))));
      }
      if (!underBudget(copy)) {
        const ranked = [...slots].sort((left, right) => right.originalBytes - left.originalBytes);
        for (const slot of ranked) {
          if (underBudget(copy)) break;
          slot.set(capWide(slot.get(), 8));
        }
        for (const slot of ranked) {
          if (underBudget(copy)) break;
          slot.set(truncationMarker(slot.originalBytes, slot.get()));
        }
      }
    }
    if (!underBudget(copy)) enforceTraceBudget(copy);
  }
  restoreTraceIdentity(copy, identity);
  return copy as T;
}

function plainJson(value: unknown, secrets: readonly string[]): JsonValue | undefined {
  const bounded = boundJson(value);
  if (bounded === undefined) return undefined;
  return scrub(bounded, secrets);
}

/** Short stable business id. A half pair or an oversized value is not a Session. */
function observationToken(value: unknown, secrets: readonly string[]): string | undefined {
  const clean = plainJson(value, secrets);
  if (typeof clean !== 'string') return undefined;
  const trimmed = clean.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  return trimmed;
}

interface TraceFrame {
  trace: ModelTrace;
  parentSpanId?: string;
}

const traceStorage = new AsyncLocalStorage<TraceFrame>();

export function currentModelTrace(): ModelTrace | undefined {
  return traceStorage.getStore()?.trace;
}

export function runWithModelTrace<T>(trace: ModelTrace, fn: () => T): T {
  if (traceStorage.getStore()?.trace === trace) return fn();
  return traceStorage.run({ trace }, fn);
}

export function withTraceParent<T>(parentSpanId: string, fn: () => T): T {
  const frame = traceStorage.getStore();
  if (!frame) return fn();
  return traceStorage.run({ trace: frame.trace, parentSpanId }, fn);
}

export class ModelTrace {
  readonly id = randomUUID();
  readonly startedAt = new Date().toISOString();
  readonly spans: TraceSpanInput[] = [];
  private readonly secretList: string[] = [];
  private ended = false;
  private traceInput: JsonValue | undefined;
  private traceOutput: JsonValue | undefined;
  private sessionNamespace: string | undefined;
  private sessionId: string | undefined;
  private hostSessionId: string | undefined;
  private hostRunId: string | undefined;
  private tags = ['inwit'];
  private metadata: Record<string, unknown> = {};

  constructor(
    readonly name: string,
    readonly userId: string,
    secrets: readonly string[] = [],
    readonly agent = false,
  ) {
    this.addSecrets(secrets);
  }

  get secrets(): readonly string[] {
    return this.secretList;
  }

  /** Nested calls add their own keys so later tool output and finish scrub them too. */
  addSecrets(extra: readonly string[]): void {
    for (const secret of extra) {
      if (!secret || secret.trim().length === 0) continue;
      if (!this.secretList.includes(secret)) this.secretList.push(secret);
    }
  }

  annotate(fields: TraceAnnotation): void {
    if (fields.input !== undefined) this.traceInput = plainJson(fields.input, this.secrets);
    if (fields.output !== undefined) this.traceOutput = plainJson(fields.output, this.secrets);
    // 观测身份只接受第一次成对写入。之后的 hostSessionId 仍可更新，但不能改分组。
    if (!this.sessionNamespace && !this.sessionId && fields.sessionNamespace && fields.sessionId) {
      const namespace = observationToken(fields.sessionNamespace, this.secrets);
      const observedSessionId = observationToken(fields.sessionId, this.secrets);
      if (namespace && observedSessionId) {
        this.sessionNamespace = namespace;
        this.sessionId = observedSessionId;
      }
    }
    if (fields.hostSessionId) {
      const hostSessionId = plainJson(fields.hostSessionId, this.secrets);
      if (typeof hostSessionId === 'string' && hostSessionId) this.hostSessionId = hostSessionId;
    }
    if (fields.hostRunId) {
      const runId = plainJson(fields.hostRunId, this.secrets);
      if (typeof runId === 'string' && runId) this.hostRunId = runId;
    }
    for (const tag of fields.tags ?? []) {
      const clean = plainJson(tag, this.secrets);
      if (typeof clean === 'string' && clean && !this.tags.includes(clean)) this.tags.push(clean);
    }
    if (fields.metadata) {
      const clean = plainJson(fields.metadata, this.secrets);
      if (clean && typeof clean === 'object' && !Array.isArray(clean)) {
        this.metadata = { ...this.metadata, ...clean };
      }
    }
  }

  add(span: TraceSpanInput): void {
    const frame = traceStorage.getStore();
    const parentSpanId =
      span.parentSpanId ??
      (frame?.trace === this ? frame.parentSpanId : undefined) ??
      (this.agent ? this.id : undefined);
    const draft = { ...span, ...(parentSpanId ? { parentSpanId } : {}) };
    const bounded = boundJson(draft);
    this.spans.push(scrub(bounded ?? draft, this.secretList) as TraceSpanInput);
  }

  finish(status: TraceStatus, options?: string | TraceFinishOptions): void {
    if (this.ended) return;
    this.ended = true;
    const opts: TraceFinishOptions = typeof options === 'string' ? { stopReason: options } : (options ?? {});
    if (opts.input !== undefined) this.traceInput = plainJson(opts.input, this.secrets);
    if (opts.output !== undefined) this.traceOutput = plainJson(opts.output, this.secrets);
    const error = opts.error === undefined ? undefined : serializeTraceError(opts.error, this.secrets);
    const endedAt = new Date().toISOString();
    if (this.agent) {
      this.spans.unshift(
        scrub(
          {
            kind: 'agent' as const,
            spanId: this.id,
            name: this.name,
            status,
            startedAt: this.startedAt,
            endedAt,
            ...(error !== undefined ? { error } : {}),
            ...(this.traceOutput !== undefined ? { output: this.traceOutput } : {}),
            attributes: {
              agentId: this.name,
              stepCount: this.spans.length,
              ...(opts.stopReason ? { stopReason: opts.stopReason } : {}),
            },
          },
          this.secrets,
        ),
      );
    }
    const payload = {
      externalTraceId: this.id,
      updateId: `${this.id}:1`,
      revision: 1,
      name: this.name,
      status,
      startedAt: this.startedAt,
      endedAt,
      ...(this.sessionNamespace && this.sessionId
        ? { sessionNamespace: this.sessionNamespace, sessionId: this.sessionId }
        : {}),
      ...(this.hostSessionId ? { hostSessionId: this.hostSessionId } : {}),
      ...(this.hostRunId ? { hostRunId: this.hostRunId } : {}),
      metadata: { ...this.metadata, userId: pseudonym(this.userId) },
      tags: this.tags,
      ...(this.traceInput !== undefined ? { input: this.traceInput } : {}),
      ...(this.traceOutput !== undefined ? { output: this.traceOutput } : {}),
      ...(error !== undefined ? { error } : {}),
      spans: this.spans,
    };
    reporter?.report(fitTraceBudget(payload));
  }
}

export async function flushObservability(timeoutMs = 3000): Promise<void> {
  await Promise.allSettled([connector?.flush(timeoutMs), reporter?.flush(timeoutMs)]);
}

export async function closeObservability(): Promise<void> {
  await Promise.allSettled([
    connector?.close({ flushTimeoutMs: 0 }),
    reporter?.close({ flushTimeoutMs: 0 }),
  ]);
  connector = undefined;
  reporter = undefined;
  initialized = false;
}

/** Test seam. Product shutdown uses closeObservability. */
export function resetObservabilityForTests(): void {
  connector = undefined;
  reporter = undefined;
  initialized = false;
  droppedCount = 0;
  rememberedSecrets.splice(0, rememberedSecrets.length);
}

export function traceReporterInstalled(): boolean {
  return reporter !== undefined;
}
