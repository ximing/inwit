import * as api from '../generated/api.js';
import type { DocumentListItem, Paginated, SearchResult } from '../generated/models.js';

const states = ['', 'pending', 'digested', 'failed'];

export function documents(topic: string, filter: number, offset: number, limit = 25): Promise<Paginated<DocumentListItem>> {
  return api.listDocuments({ topicId: topic || undefined, status: states[filter] || undefined, limit, offset });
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
