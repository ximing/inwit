import { raw, Service } from '@rabjs/react';
import { EMPTY_PM_DOC, type Document, type PmDocJson, type UpdateDocumentInput } from '@inwit/dto';
import { createDocument, getDocument, updateDocument } from '@/api/documents';
import { errorMessage } from '@/api/client';
import { formatTimeHm } from '@/lib/format';
import { asPmJson, clonePmJson, jsonEqual } from '@/lib/pm-doc';
import { isBlankPmDoc } from '@/lib/pm-doc-read';
import { AssetUrlsService } from '@/services/asset-urls.service';
import { EditorPresenceService } from '@/services/editor-presence.service';
import { cachedBodyDiffers } from './editor-draft-logic.js';

const SAVE_DEBOUNCE_MS = 2000;

export class EditorService extends Service {
  phase: 'idle' | 'new' | 'loading' | 'ready' | 'missing' = 'idle';
  id: string | null = null;
  topicId: string | null = null;
  draftTitle = '';
  lastSavedTitle = '';
  draftJson: PmDocJson = clonePmJson(EMPTY_PM_DOC);
  lastSavedJson: PmDocJson = clonePmJson(EMPTY_PM_DOC);
  seedKey = 'new';
  seedDoc: PmDocJson | null = null;
  saveState: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
  savedAt: Date | null = null;
  error: string | null = null;
  justCreated = false;
  /** Archived elsewhere: persist must not write again. */
  remoteGone = false;
  /** Sync reseed restores scroll and does not focus. load/initNew clear it. */
  preserveViewport = false;
  saveTimer: ReturnType<typeof setTimeout> | null = null;
  saveInflight: Promise<void> | null = null;
  /**
   * Bumped by idle, load, initNew, and destroy. A save that started earlier
   * must not adopt a new id or schedule another save into the next session.
   */
  private saveEpoch = 0;
  /** 最新正文仍留在 ProseMirror 里；保存前才序列化，避免每次按键遍历整篇文档。 */
  private pendingSnapshot: (() => unknown) | null = null;
  onCreated: ((doc: Document) => void) | null = null;
  onSaved:
    | ((doc: {
        id: string;
        title: string | null;
        contentJson: PmDocJson;
        updatedAt: string;
      }) => void)
    | null = null;
  /** DocsService bumps cardWriteGen before the PUT leaves. */
  onLocalWriteStart: (() => void) | null = null;
  /** Runs after saveInflight is cleared so a dropped GET can replay. */
  onLocalWriteEnd: (() => void) | null = null;

  get saveLabel(): string {
    if (this.saveState === 'saving') return '保存中…';
    if (this.saveState === 'error' && this.error) return this.error;
    if (this.saveState === 'saved' && this.savedAt) {
      return `已保存 · ${formatTimeHm(this.savedAt)}`;
    }
    return '';
  }

  /**
   * Body equality walks the whole document. Read the raw fields and keep the
   * result off the service proxy: a proxied read wraps every node, and typing
   * used to do that twice per keystroke. Later keystrokes reuse the cached
   * "differs" answer. The debounced save passes force so an undo back to the
   * saved body does not write.
   */
  private _bodyDiffers(force = false): boolean {
    const self = raw(this);
    return cachedBodyDiffers(self, self.draftJson, self.lastSavedJson, jsonEqual, force);
  }

  /** Draft body differs from the saved body. Title is separate. */
  get bodyDirty(): boolean {
    if (raw(this).pendingSnapshot) return true;
    return this._bodyDiffers();
  }

  get dirty(): boolean {
    return this.bodyDirty || this.draftTitle.trim() !== this.lastSavedTitle.trim();
  }

  /** Remote title. Skip while the body or the title input still has a local draft. */
  applyRemoteMeta(doc: { id: string; title: string | null }): void {
    if (this.remoteGone) return;
    if (this.id !== doc.id || this.phase !== 'ready') return;
    if (this.saveInflight) return;
    if (this.bodyDirty) return;
    if (this.draftTitle.trim() !== this.lastSavedTitle.trim()) return;
    const next = doc.title ?? '';
    if (next === this.lastSavedTitle) return;
    this.lastSavedTitle = next;
    this.draftTitle = next;
  }

  /**
   * Clean editor takes the server body. Same JSON does not reseed, so a
   * pending → digested status change does not jump the viewport.
   */
  applyRemoteBody(doc: { id: string; updatedAt: string; contentJson: PmDocJson }): void {
    if (this.remoteGone) return;
    if (this.id !== doc.id || this.phase !== 'ready') return;
    const json = clonePmJson(doc.contentJson);
    const self = raw(this);
    if (jsonEqual(json, self.lastSavedJson) && jsonEqual(json, self.draftJson)) return;
    self.pendingSnapshot = null;
    this.preserveViewport = true;
    this.lastSavedJson = json;
    this.draftJson = clonePmJson(json);
    this.seedDoc = isBlankPmDoc(json) ? null : clonePmJson(json);
    const nextKey = `${doc.id}:${doc.updatedAt}`;
    this.seedKey = nextKey === this.seedKey ? `${nextKey}:r` : nextKey;
    this.savedAt = new Date(doc.updatedAt);
    if (!this.dirty) this.saveState = 'saved';
    this.publishPresence();
  }

  async open(routeId: string, topicId: string | null): Promise<void> {
    if (routeId === 'new') {
      if (this.justCreated) {
        this.justCreated = false;
        return;
      }
      if (this.phase === 'new') return;
      this.initNew(topicId);
      return;
    }
    if (this.id === routeId && this.phase === 'ready') {
      this.justCreated = false;
      return;
    }
    if (
      routeId !== this.id &&
      (this.phase === 'ready' || this.phase === 'new') &&
      (this.dirty || this.saveInflight !== null || this.saveState === 'error')
    ) {
      const ok = await this.commitBeforeLeave();
      if (!ok) return;
      if (this.id === routeId && this.phase === 'ready') return;
    }
    await this.load(routeId);
  }

  initNew(topicId: string | null): void {
    this.invalidateSave();
    this.remoteGone = false;
    this.preserveViewport = false;
    this.phase = 'new';
    this.id = null;
    this.topicId = topicId;
    this.draftTitle = '';
    this.lastSavedTitle = '';
    this.draftJson = clonePmJson(EMPTY_PM_DOC);
    this.lastSavedJson = clonePmJson(EMPTY_PM_DOC);
    this.seedKey = 'new';
    this.seedDoc = null;
    this.saveState = 'idle';
    this.savedAt = null;
    this.error = null;
    this.justCreated = false;
    this.publishPresence();
  }

  idle(): void {
    this.invalidateSave();
    this.remoteGone = false;
    this.preserveViewport = false;
    this.phase = 'idle';
    this.id = null;
    this.justCreated = false;
    this.error = null;
    this.saveState = 'idle';
    this.publishPresence();
  }

  async load(id: string): Promise<void> {
    const epoch = this.invalidateSave();
    this.remoteGone = false;
    this.preserveViewport = false;
    this.phase = 'loading';
    this.error = null;
    this.publishPresence();
    try {
      const doc = await getDocument(id);
      if (!this.saveStillCurrent(epoch)) return;
      if (doc.assetUrls) {
        this.resolve(AssetUrlsService).seed(doc.assetUrls, doc.assetUrlsFetchedAt);
      }
      const json = clonePmJson(doc.contentJson);
      const blank = isBlankPmDoc(json);
      this.id = doc.id;
      this.topicId = doc.topicId;
      this.draftTitle = doc.title ?? '';
      this.lastSavedTitle = doc.title ?? '';
      this.draftJson = json;
      this.lastSavedJson = clonePmJson(json);
      this.seedDoc = blank ? null : clonePmJson(json);
      this.seedKey = `${doc.id}:${doc.updatedAt}`;
      this.savedAt = new Date(doc.updatedAt);
      this.saveState = 'saved';
      this.phase = 'ready';
    } catch (err) {
      if (!this.saveStillCurrent(epoch)) return;
      this.phase = 'missing';
      this.error = errorMessage(err, '打不开这份文档');
    }
    this.publishPresence();
  }

  noteTitleChange(title: string): void {
    this.draftTitle = title;
    this.noteDirty();
  }

  noteChange(json: unknown): void {
    this.pendingSnapshot = null;
    this.draftJson = asPmJson(json);
    this.noteDirty();
  }

  /** 编辑器事务只登记一次快照读取；连续输入合并成保存前的一次 getJSON。 */
  noteSnapshot(snapshot: () => unknown): void {
    this.pendingSnapshot = snapshot;
    this.noteDirty();
  }

  private flushSnapshot(): void {
    const self = raw(this);
    const snapshot = self.pendingSnapshot;
    if (!snapshot) return;
    self.draftJson = asPmJson(snapshot());
    self.pendingSnapshot = null;
  }

  setTopicId(topicId: string | null): void {
    this.topicId = topicId;
  }

  private noteDirty(): void {
    this.publishPresence();
    if (!this.canAutosave()) return;
    if (!this.dirty) {
      this.clearTimer();
      if (this.saveState !== 'saving') this.saveState = this.id ? 'saved' : 'idle';
      return;
    }
    this.scheduleSave();
  }

  scheduleSave(): void {
    if (!this.canAutosave()) return;
    this.clearTimer();
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, SAVE_DEBOUNCE_MS);
  }

  clearTimer(): void {
    if (this.saveTimer === null) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }

  async save(): Promise<void> {
    if (!this.canAutosave()) return;
    if (this.saveInflight) {
      await this.saveInflight;
      if (!this.canAutosave()) return;
      if (!this.dirty && this.saveState !== 'error') return;
    }
    const run = this.persist();
    this.saveInflight = run;
    this.publishPresence();
    try {
      await run;
    } finally {
      if (this.saveInflight === run) this.saveInflight = null;
      this.publishPresence();
      this.onLocalWriteEnd?.();
    }
  }

  /**
   * Write a pending draft before leaving this document.
   * False: the draft is still unsent. Caller must not idle or open another document.
   */
  async commitBeforeLeave(): Promise<boolean> {
    if (this.remoteGone) return true;
    if (!this.dirty && this.saveInflight === null && this.saveState !== 'error') return true;
    await this.save();
    if (this.saveFailed()) return false;
    if (this.dirty || this.saveInflight !== null) await this.save();
    if (this.saveFailed() || this.saveInflight !== null) return false;
    if (this.dirty && this.id === null && this.phase === 'new' && isBlankPmDoc(raw(this).draftJson)) {
      return true;
    }
    return !this.dirty;
  }

  private async persist(): Promise<void> {
    if (!this.canAutosave()) return;
    this.flushSnapshot();
    const epoch = this.saveEpoch;
    const documentId = this.id;
    this.clearTimer();
    const contentJson = raw(this).draftJson;
    const titleAtSend = this.draftTitle;
    const draftTitle = titleAtSend.trim();
    const titleValue = draftTitle.length > 0 ? draftTitle : null;
    const lastTitle = this.lastSavedTitle.trim() || null;
    const bodyChanged = this._bodyDiffers(true);
    if (documentId === null && isBlankPmDoc(contentJson)) return;
    if (documentId !== null && !bodyChanged && titleValue === lastTitle) {
      return;
    }

    // Before the request: an in-flight getDocument must not paint the pre-save detail.
    this.onLocalWriteStart?.();
    this.saveState = 'saving';
    this.error = null;
    try {
      let updatedAt: string | null = null;
      if (documentId === null) {
        const created = await createDocument({
          contentJson,
          source: 'editor',
          ...(titleValue ? { title: titleValue } : {}),
          ...(this.topicId ? { topicId: this.topicId } : {}),
        });
        if (!this.saveStillCurrent(epoch)) return;
        this.id = created.id;
        this.justCreated = true;
        this.phase = 'ready';
        this.lastSavedJson = clonePmJson(created.contentJson);
        this.lastSavedTitle = created.title ?? '';
        if (this.draftTitle === titleAtSend) this.draftTitle = this.lastSavedTitle;
        updatedAt = created.updatedAt;
        this.onCreated?.(created);
      } else {
        const patch: UpdateDocumentInput = {};
        if (titleValue !== lastTitle) patch.title = titleValue;
        if (bodyChanged) patch.contentJson = contentJson;
        if (patch.title === undefined && patch.contentJson === undefined) {
          if (!this.saveStillCurrent(epoch)) return;
          this.saveState = 'saved';
          return;
        }
        const updated = await updateDocument(documentId, patch);
        if (!this.saveStillCurrent(epoch)) return;
        this.lastSavedJson = clonePmJson(updated.contentJson);
        this.lastSavedTitle = updated.title ?? '';
        if (this.draftTitle === titleAtSend) this.draftTitle = this.lastSavedTitle;
        updatedAt = updated.updatedAt;
      }
      if (!this.saveStillCurrent(epoch)) return;
      this.savedAt = new Date();
      this.saveState = 'saved';
      if (this.id && updatedAt) {
        this.onSaved?.({
          id: this.id,
          title: this.lastSavedTitle.trim() || null,
          contentJson: this.lastSavedJson,
          updatedAt,
        });
      }
      if (this.canAutosave() && this.dirty) this.scheduleSave();
    } catch (err) {
      if (!this.saveStillCurrent(epoch)) return;
      this.saveState = 'error';
      this.error = errorMessage(err, '没存上，再试一次');
    }
  }

  override destroy(): void {
    this.invalidateSave();
    this.id = null;
    this.phase = 'idle';
    this.publishPresence();
    super.destroy();
  }

  /** 第二次保存仍可能失败，不能靠第一次检查之后的类型收窄。 */
  private saveFailed(): boolean {
    return this.saveState === 'error';
  }

  /** A new editor may create. An open document may only update that id. */
  private canAutosave(): boolean {
    if (this.remoteGone) return false;
    if (this.phase === 'new' && this.id === null) return true;
    return this.phase === 'ready' && this.id !== null;
  }

  private invalidateSave(): number {
    this.saveEpoch += 1;
    this.pendingSnapshot = null;
    this.clearTimer();
    return this.saveEpoch;
  }

  private saveStillCurrent(epoch: number): boolean {
    return !this.remoteGone && this.saveEpoch === epoch;
  }

  private publishPresence(): void {
    try {
      const active =
        (this.phase === 'ready' || this.phase === 'new') &&
        this.id !== null &&
        (this.dirty || this.saveInflight !== null);
      this.resolve(EditorPresenceService).set(active ? this.id : null);
    } catch {
      // Unit tests construct the editor without the app container.
    }
  }
}
