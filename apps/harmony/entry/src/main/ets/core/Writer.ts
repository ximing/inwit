import { getDocument, createDocument, updateDocument } from '../generated/api.js';
import { ApiError } from './Client.js';
import type { DocumentDetail, PmDoc, UpdateDocumentInput } from '../generated/models.js';
import { displayedPmJson, buildDocumentPatch, normalizedTitle } from '../generated/editor-session.js';
import { jsonEqual, isBlankPmDoc, textToPmDoc } from '../generated/pm-doc.js';

export class Conflict extends Error {
  constructor(reason = '其他设备已改动这篇文档。可另存为副本，保留两份内容。') { super(reason); }
}

export function blank(topic: string): DocumentDetail {
  return { id: '', title: null, contentJson: textToPmDoc(''), topicId: topic || null, cards: [], userId: '',
    answer: null, source: 'editor', status: 'digested', topicTitle: null, mapNodeId: null, description: null,
    failReason: null, linkHint: null, fileMime: null, pageCount: null, createdAt: '', updatedAt: '' };
}

interface DocumentInfo {
  id: string;
  title: string | null;
  topicId: string | null;
}

export async function saveInfo(base: DocumentInfo, title: string, topic: string): Promise<void> {
  const patch: UpdateDocumentInput = {};
  if (normalizedTitle(title) !== normalizedTitle(base.title ?? '')) patch.title = normalizedTitle(title);
  if ((topic || null) !== base.topicId) patch.topicId = topic || null;
  if (patch.title === undefined && patch.topicId === undefined) return;
  const current = await getDocument(base.id);
  if ((patch.title !== undefined && current.title !== base.title && current.title !== patch.title) ||
      (patch.topicId !== undefined && current.topicId !== base.topicId && current.topicId !== patch.topicId)) {
    throw new Conflict('文档信息已被修改，请刷新后重试。');
  }
  await updateDocument(base.id, patch);
}

function handleMissing(error: unknown): never {
  if (error instanceof ApiError && error.code === 'DOCUMENT_NOT_FOUND') {
    throw new Conflict('原文档已被删除或不可见。可将当前内容另存为副本。');
  }
  throw error;
}

// Update only changed fields. A refresh between editing and saving must not
// implicitly overwrite someone else's changed body or title.
export async function saveDraft(base: DocumentDetail, title: string, doc: PmDoc, copy: boolean): Promise<DocumentDetail> {
  if (!base.id || copy) {
    if (!title.trim() && isBlankPmDoc(doc)) throw new Error('请先写下标题或正文');
    const created = await createDocument({ title: normalizedTitle(title) || undefined, source: 'editor',
      topicId: base.topicId || undefined, contentJson: doc });
    return { ...created, topicTitle: base.topicTitle, cards: [] };
  }
  const saved = displayedPmJson(base);
  const patch = buildDocumentPatch({ draftTitle: title, lastSavedTitle: base.title || '',
    draftJson: doc, lastSavedJson: saved });
  if (!patch) return base;
  const current = await getDocument(base.id).catch(handleMissing);
  if (patch.title !== undefined && current.title !== base.title && patch.title !== current.title) throw new Conflict();
  if (patch.contentJson && !jsonEqual(displayedPmJson(current), saved) &&
      !jsonEqual(displayedPmJson(current), patch.contentJson)) throw new Conflict();
  const written = await updateDocument(base.id, patch).catch(handleMissing);
  // Keep the baseline of any untouched field exactly as seen in the editor.
  // A later autosave must not treat a remote-only change as a local edit.
  return { ...current, ...written, title: patch.title === undefined ? base.title : written.title,
    contentJson: patch.contentJson ? written.contentJson : base.contentJson,
    answer: patch.contentJson ? written.answer : base.answer };
}
