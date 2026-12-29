import { sessionFence } from './Client.js';
import * as api from '../generated/api.js';
import type { DocumentListItem, Paginated, SearchResult } from '../generated/models.js';

const states = ['', 'pending', 'digested', 'failed'];

export function documents(topic: string, filter: number, offset: number, limit = 25): Promise<Paginated<DocumentListItem>> {
  return api.listDocuments({ topicId: topic || undefined, status: states[filter] || undefined, limit, offset });
}

export interface DocumentWindow {
  items: DocumentListItem[];
  next: number;
  total: number;
}

// The API accepts at most 100 documents per request. Refresh the loaded range
// atomically, retaining the previous list if a later page fails. The next offset
// counts server rows, including duplicates caused by concurrent edits.
export async function documentWindow(topic: string, filter: number, cursor: number, more: boolean,
  current: () => boolean): Promise<DocumentWindow | null> {
  const check = sessionFence();
  let next = more ? cursor : 0;
  const end = more ? next + 25 : Math.max(25, cursor);
  const collected = new Map<string, DocumentListItem>();
  let total = end;
  while (next < end && next < total) {
    if (!current()) return null;
    check();
    const limit = Math.min(100, Math.min(end, total) - next);
    const page = await documents(topic, filter, next, limit);
    if (!current()) return null;
    check();
    for (const item of page.items) collected.set(item.id, item);
    next += page.items.length;
    total = page.items.length ? page.total : next;
    if (page.items.length < limit) break;
  }
  return { items: [...collected.values()], next, total };
}

export function search(query: string, topic: string): Promise<SearchResult> {
  return api.searchQuery(query.trim(), { topicId: topic || undefined });
}

// The server can insert a document at the head between offset pages.
export function unique<T extends { id: string }>(existing: T[], page: T[]): T[] {
  return [...new Map([...existing, ...page].map(item => [item.id, item])).values()];
}

export function resultCount(data: SearchResult): number {
  return data.documents.length + data.annotations.length + data.cards.length;
}

export interface RowFace {
  title: string;
  excerpt: string;
  untitled: boolean;
}

export function rowFace(doc: DocumentListItem): RowFace {
  const name = doc.title?.trim();
  const named = !!name && name !== '未命名文档';
  // Clip before processing. A chat answer can be an entire long article.
  for (const raw of [doc.preview, doc.description, doc.answer]) {
    if (!raw) continue;
    const line = raw.slice(0, 1024).trim().replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ');
    if (!line) continue;
    if (!named) return { title: line.slice(0, 240), excerpt: '', untitled: true };
    if (line === name) continue;
    const tail = line.slice(name.length);
    const excerpt = line.startsWith(name) && /^[\s:：·—]/.test(tail) ? tail.replace(/^[\s:：·—]+/, '') : line;
    if (excerpt) return { title: name, excerpt: excerpt.slice(0, 240), untitled: false };
  }
  return { title: named ? name : '空白文档', excerpt: '', untitled: !named };
}

export function rowStatus(doc: DocumentListItem): string {
  if (doc.status === 'failed') return '消化失败';
  if (doc.status === 'pending') return '消化中';
  return doc.proposedCount ? doc.proposedCount + ' 张待确认' : '';
}

export function rowMeta(doc: DocumentListItem, source: string): string {
  const items = [source];
  if (doc.topicTitle) items.push(doc.topicTitle);
  if (doc.cardCount && !rowStatus(doc)) items.push(doc.cardCount + ' 张卡片');
  return items.join('  ·  ');
}
