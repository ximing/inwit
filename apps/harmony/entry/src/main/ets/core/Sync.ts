import { ApiError, invalidateReads, request } from './Client.js';
import type { SyncChange, SyncPollResponse, SyncScope } from '../generated/models.js';
import { coalesceChanges, nextPollDelayMs } from '../generated/sync-plan.js';

export interface Refresh {
  topics: boolean;
  badge: boolean;
  home: boolean;
  detail: boolean;
}

// Only the top view is visible. Uncovered pages already reload on activation.
// Editing a card, submitting a review or filling out a form owns its own state.
export function affected(tab: number, kind: string, id: string, reset: boolean, changes: SyncChange[]): Refresh {
  const has = (scope: SyncScope, match = false) => reset || changes.some(change =>
    change.scope === scope && (!match || !change.resourceId || change.resourceId === id));
  const topics = has('topic');
  const badge = has('review');
  const docs = has('document');
  let home = false;
  let detail = false;
  if (!kind) {
    switch (tab) {
      case 0: home = topics || docs || badge || has('job') || has('report') || has('suggest') || has('resurface'); break;
      case 1: home = topics || docs; break;
      case 2: home = topics || badge || has('report'); break;
      case 3: home = topics || docs || has('map') || has('suggest') || badge; break;
      case 4: home = has('job'); break;
    }
  } else {
    switch (kind) {
      case 'reader': detail = has('document', true) || topics; break;
      case 'topic': detail = has('topic', true) || has('map', true) || docs; break;
      case 'node': detail = has('map') || docs; break;
      case 'job': detail = has('job', true); break;
      case 'search': detail = topics || docs; break;
    }
  }
  return { topics, badge, home, detail };
}

function valid(res: SyncPollResponse): boolean {
  return Boolean(res && typeof res.cursor === 'string' && /^\d+$/.test(res.cursor) &&
    typeof res.reset === 'boolean' && typeof res.more === 'boolean' &&
    Array.isArray(res.changes) && res.changes.length <= 200 &&
    res.changes.every(row => row && typeof row.id === 'string' && /^\d+$/.test(row.id) &&
      typeof row.scope === 'string' && (row.resourceId === null || typeof row.resourceId === 'string') &&
      (row.op === 'upsert' || row.op === 'delete')));
}

export class Sync {
  private user = '';
  private visible = false;
  private version = 0;
  private cursor = '';
  private failures = 0;
  private timer: number | undefined;

  constructor(private readonly update: (reset: boolean, changes: SyncChange[]) => void) {}

  watch(user: string, foreground: boolean): void {
    if (this.user === user && this.visible === foreground) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    const version = ++this.version;
    if (this.user !== user) {
      this.cursor = '';
      this.failures = 0;
    }
    this.user = user;
    this.visible = foreground;
    if (user && foreground) void this.poll(version);
  }

  private async poll(version: number): Promise<void> {
    let reset = false;
    let cursor = this.cursor;
    let failures = this.failures;
    const changes: SyncChange[] = [];
    try {
      for (let n = 0; n < 5; n++) {
        const path = cursor ? '/api/sync?since=' + cursor : '/api/sync';
        const res = await request<SyncPollResponse>(path);
        if (version !== this.version) return;
        if (!valid(res)) throw new Error('同步数据不完整');
        if (cursor) {
          if (res.reset) reset = true;
          else changes.push(...res.changes);
        } else if (failures > 0) {
          // A recovered handshake cannot replay edits made during its outage.
          reset = true;
        }
        failures = 0;
        cursor = res.cursor;
        if (!res.more) break;
      }
    } catch (error) {
      if (version !== this.version) return;
      if (error instanceof ApiError && error.status === 401) return;
      failures = error instanceof ApiError && error.status === 404 ? 3 : failures + 1;
    }
    if (version !== this.version) return;
    this.cursor = cursor;
    this.failures = failures;
    this.timer = setTimeout(() => { void this.poll(version); }, nextPollDelayMs(this.failures));
    if (reset || changes.length) {
      invalidateReads();
      this.update(reset, reset ? [] : coalesceChanges(changes));
    }
  }
}
