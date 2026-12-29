import * as api from '../generated/api.js';
import type { MemoryRevision, MemoryEntry, LlmConfig, OcrConfig, Paginated, AccessTokenLog } from '../generated/models.js';
import { OCR_DEFAULT_MODEL, PROVIDER_BASE_URLS, PROVIDER_LABELS, PROVIDER_MODELS, PROVIDER_MODEL_OPTIONS } from '../generated/constants.js';

export interface ArchivedItem {
  id: string;
  title: string;
  subtitle: string;
  deleted: string;
}

export interface BinPage {
  items: ArchivedItem[];
  total: number;
}

export async function archivePage(index: number, page: number): Promise<BinPage> {
  const query = { page, limit: 20 };
  if (index === 0) {
    const { items, total } = await api.listArchivedDocuments(query);
    return { total, items: items.map(doc => ({ id: doc.id, title: doc.title || doc.description || '未命名文档',
      subtitle: doc.cardCount + ' 张随文档回收的卡片', deleted: doc.deletedAt || '' })) };
  }
  if (index === 1) {
    const { items, total } = await api.listArchivedCards(query);
    return { total, items: items.map(card => ({ id: card.id, title: card.concept,
      subtitle: card.documentTitle || card.example, deleted: card.deletedAt || '' })) };
  }
  const { items, total } = await api.listArchivedAnnotations(query);
  return { total, items: items.map(note => ({ id: note.id, title: note.note || note.quote || '图片批注',
    subtitle: note.documentTitle || '', deleted: note.deletedAt || '' })) };
}

export async function changeArchive(index: number, id: string, destroy: boolean): Promise<void> {
  if (index === 0) {
    if (destroy) await api.destroyDocumentPermanently(id);
    else await api.restoreDocument(id);
  } else if (index === 1) {
    if (destroy) await api.destroyCard(id);
    else await api.restoreCard(id);
  } else {
    if (destroy) await api.destroyAnnotation(id);
    else await api.restoreAnnotation(id);
  }
}

export function revisions(offset: number): Promise<Paginated<MemoryRevision>> {
  return api.listMemoryRevisions({ offset, limit: 20 });
}

export function entryList(entries: MemoryEntry[], id: string): MemoryEntry[] {
  return entries.filter(item => item.collectionId === id);
}

const operations: Record<string, string> = { add: '新增', create: '新增', update: '更新', retire: '停用', merge: '合并', delete: '删除' };

export function revisionDetails(row: MemoryRevision): string[] {
  return [
    ...row.diff.collections.map(c => (operations[c.op] || c.op) + '集合 · ' + c.title),
    ...row.diff.entries.map(e => (operations[e.op] || e.op) + '记忆 · ' + e.bodyPreview),
    ...(row.diff.feedbackCount ? ['参考 ' + row.diff.feedbackCount + ' 条反馈'] : []),
  ];
}

export function logs(page: number, token: string): Promise<Paginated<AccessTokenLog>> {
  return api.listAccessTokenLogs({ offset: page * 20, limit: 20, accessTokenId: token || undefined });
}

export function providerLabel(id: string): string {
  return (PROVIDER_LABELS as Record<string, string>)[id] ?? id;
}
export function preset(id: string): string {
  return (PROVIDER_MODELS as Record<string, string>)[id] || '';
}
export function presetUrl(id: string): string {
  return (PROVIDER_BASE_URLS as Record<string, string>)[id] || '';
}
export function options(id: string): string[] {
  return (PROVIDER_MODEL_OPTIONS as Record<string, string[]>)[id] || [];
}
export function modelConfig(provider: string, model: string, apiKey: string, base: string, main: boolean): Promise<LlmConfig> {
  if (!apiKey.trim() || !model.trim()) throw new Error('请填写密钥和模型名');
  return api.createLlmConfig({ provider, model: model.trim(), apiKey: apiKey.trim(), baseUrl: base.trim() || undefined,
    isDefault: main });
}

export function saveOcr(apiKey: string, model: string, base: string, existing: boolean): Promise<OcrConfig> {
  if (!apiKey.trim() && !existing) throw new Error('请填写密钥');
  return api.upsertOcrConfig({ model: model.trim() || OCR_DEFAULT_MODEL, apiKey: apiKey.trim() || undefined,
    baseUrl: base.trim() || (existing ? null : undefined) });
}

export async function checkModel(id: string): Promise<string> {
  const result = id ? await api.testLlmConfig(id) : await api.testOcrConfig();
  if (result.ok === false) throw new Error(result.error || '测试未通过');
  return '连接成功';
}
