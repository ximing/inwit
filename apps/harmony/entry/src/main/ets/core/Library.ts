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
