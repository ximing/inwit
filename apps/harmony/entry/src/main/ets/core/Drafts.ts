import type { PmDoc } from '../generated/models.js';

export interface DraftIO {
  read(key: string): Promise<string | null>;
  replace(key: string, data: string | null): Promise<void>;
  keys(): Promise<string[]>;
}

export interface CaptureDraft {
  text: string;
  topic: string;
  mode: number;
  requestId?: string;
}

export interface EditorDraft {
  title: string;
  topic: string;
  content: PmDoc;
  updated: number;
  requestId?: string;
}

export interface DraftSummary {
  key: string;
  title: string;
  updated: number;
  unreadable: boolean;
}

// One ordered journal across login transitions: a delayed write must never
// resurrect a deleted draft, even on an immediate sign-out / sign-in.
let tail: Promise<void> = Promise.resolve();

function order<T>(task: () => Promise<T>): Promise<T> {
  const result = tail.then(task);
  tail = result.then(() => {}, () => {});
  return result;
}

export function isRequestId(key: string): boolean {
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key);
}

const validKey = /^[a-zA-Z0-9_-]{1,64}$/;

export class DraftBook {
  private readonly prefix: string;

  constructor(private readonly io: DraftIO, private readonly owner: string) {
    if (!owner || owner.length > 128) throw new Error('无法识别当前账号');
    this.prefix = 'inwit-draft-v1-' + encodeURIComponent(owner) + '@';
  }

  async quick(): Promise<CaptureDraft | null> {
    const raw = await order(() => this.io.read(this.prefix + 'capture.json'));
    if (raw === null) return null;
    const data = JSON.parse(raw);
    if (data?.owner !== this.owner || typeof data.text !== 'string' || data.text.length > 100000 ||
        typeof data.topic !== 'string' || ![0, 1, 2].includes(data.mode)) throw new Error('本机速记草稿读取失败');
    const draft: CaptureDraft = { text: data.text, mode: data.mode, topic: data.topic };
    if (typeof data.requestId === 'string' && isRequestId(data.requestId)) draft.requestId = data.requestId;
    return draft;
  }

  saveQuick(value: CaptureDraft): Promise<void> {
    const data = value.text ? JSON.stringify({ owner: this.owner, text: value.text,
      topic: value.topic, mode: value.mode, requestId: value.requestId }) : null;
    return order(() => this.io.replace(this.prefix + 'capture.json', data));
  }

  private name(key: string): string {
    if (!validKey.test(key)) throw new Error('无效的草稿编号');
    return this.prefix + 'editor-' + key + '.json';
  }

  async list(): Promise<string[]> {
    const names = await order(() => this.io.keys());
    const start = this.prefix + 'editor-';
    return names.filter(name => name.startsWith(start) && name.endsWith('.json'))
      .map(name => name.slice(start.length, -5)).filter(key => validKey.test(key));
  }

  async read(key: string): Promise<EditorDraft> {
    const name = this.name(key);
    const raw = await order(() => this.io.read(name));
    if (!raw) throw new Error('找不到这份本机草稿');
    const data = JSON.parse(raw);
    if (data?.owner !== this.owner || data.key !== key || typeof data.title !== 'string' ||
        typeof data.topic !== 'string' || !Number.isFinite(data.updated) ||
        data.content?.type !== 'doc' || !Array.isArray(data.content.content)) {
      throw new Error('草稿信息不完整，已保留本机文件');
    }
    const draft: EditorDraft = { title: data.title, topic: data.topic, content: data.content, updated: data.updated };
    if (typeof data.requestId === 'string' && isRequestId(data.requestId)) draft.requestId = data.requestId;
    return draft;
  }

  async summary(key: string): Promise<DraftSummary> {
    try {
      const draft = await this.read(key);
      return { key, title: draft.title.trim() || '未命名文档', updated: draft.updated, unreadable: false };
    } catch {
      return { key, title: '暂时无法读取的草稿', updated: 0, unreadable: true };
    }
  }

  save(key: string, value: EditorDraft): Promise<void> {
    const name = this.name(key);
    // Persist the editable fields and any pending creation receipt. No remote ID,
    // annotations, runtime image URLs, authentication or network response.
    const data = JSON.stringify({ owner: this.owner, key, title: value.title, topic: value.topic,
      content: value.content, updated: value.updated, requestId: value.requestId });
    return order(() => this.io.replace(name, data));
  }

  remove(key: string): Promise<void> {
    const name = this.name(key);
    return order(() => this.io.replace(name, null));
  }
}

// Read the ArkWeb document once for both the local checkpoint and autosave.
// A slow snapshot for a previous revision cannot overwrite a newer draft.
export class EditorJournal {
  private version = 0;
  private requestId?: string;
  private pending: Promise<PmDoc> | null = null;
  private saved = -1;
  private closed = false;

  constructor(private readonly book: DraftBook, readonly key: string) {}

  changed(): void {
    this.version++;
    this.pending = null;
  }

  async snapshot(title: string, topic: string, capture: () => Promise<PmDoc>,
    onFailure: (error: Error) => void, requestId?: string): Promise<PmDoc> {
    if (this.closed) throw new Error('编辑器已关闭');
    // Saving a copy and retrying the original are different actions, even if
    // the text itself has not changed since the last checkpoint.
    if (requestId !== this.requestId) {
      this.requestId = requestId;
      this.changed();
    }
    const version = this.version;
    if (!this.pending) {
      this.pending = capture().then(async content => {
        if (this.closed || version !== this.version) return content;
        try {
          await this.book.save(this.key, { title, topic, content, updated: Date.now(), requestId });
          this.saved = version;
        } catch (error) {
          // Keep the server save available even if the phone is out of space.
          if (version === this.version && !this.closed) {
            this.pending = null;
            onFailure(error as Error);
          }
        }
        return content;
      }, error => {
        if (version === this.version) this.pending = null;
        throw error;
      });
    }
    return this.pending;
  }

  checkpointed(): boolean { return this.saved === this.version; }

  async clear(): Promise<void> {
    this.changed();
    this.saved = -1;
    await this.book.remove(this.key);
  }

  close(): void {
    this.closed = true;
    this.pending = null;
  }
}
