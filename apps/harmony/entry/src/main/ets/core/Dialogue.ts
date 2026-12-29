import { capDocumentMentions, conversationActionLine, parseChatMarkdown } from '../generated/chat-logic.js';
import type { ChatBlock, ChatInline } from '../generated/chat-logic.js';
import type { ConversationMessage, ConversationDocumentRef, ConversationDetail, ConversationSelection,
  SendConversationInput } from '../generated/models.js';
import * as api from '../generated/api.js';
import { CONVERSATION_TEXT_MAX } from '../generated/constants.js';

export interface Change {
  text: string;
  documentId: string | null;
  topicId: string | null;
}

export interface SpanText {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  mono?: boolean;
  href?: string;
}

export interface Paragraph {
  key: string;
  parts: SpanText[];
  level?: number;
  image?: string;
  code?: boolean;
  cells?: string[][];
}

export function changes(message: ConversationMessage): Change[] {
  return message.actions.map(action => conversationActionLine(action, null));
}

export function pending(current: ConversationDetail | null): boolean {
  return current?.messages.some(item => item.status === 'pending') || false;
}

export function turn(text: string, mentions: ConversationDocumentRef[], quote: ConversationSelection | null,
  model: string): SendConversationInput {
  const clean = text.trim();
  if (!clean) throw new Error('请输入消息');
  if (clean.length > CONVERSATION_TEXT_MAX) throw new Error('消息不能超过 2 万字');
  return { text: clean, documentIds: capDocumentMentions(mentions.map(m => m.id)), dirtyDocumentIds: [],
    selection: quote ?? undefined, llmConfigId: model || undefined };
}

export async function searchMentions(query: string) {
  return query.trim() ? (await api.searchQuery(query)).documents : (await api.listDocuments({ limit: 15 })).items;
}

export function hrefOf(value: string): string {
  const v = value.trim();
  if (/^\/(docs|topics)\/[a-zA-Z0-9_-]+$/.test(v)) return v;
  return /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:[/?#][^\s<>]*)?$/i.test(v) ? v : '';
}

function inlines(nodes: ChatInline[], style: SpanText = { text: '' }): SpanText[] {
  const out: SpanText[] = [];
  for (const n of nodes) {
    switch (n.t) {
      case 'text': out.push({ ...style, text: n.v }); break;
      case 'br': out.push({ ...style, text: '\n' }); break;
      case 'code': out.push({ ...style, text: n.v, mono: true }); break;
      case 'link': out.push(...inlines(n.c, { ...style, href: hrefOf(n.href) })); break;
      case 'strong': out.push(...inlines(n.c, { ...style, bold: true })); break;
      case 'em': out.push(...inlines(n.c, { ...style, italic: true })); break;
      case 'del': out.push(...inlines(n.c, { ...style, strike: true })); break;
      case 'image': if (n.alt) out.push({ ...style, text: n.alt }); break;
    }
  }
  return out;
}

export function paragraphs(text: string): Paragraph[] {
  const result: Paragraph[] = [];
  function render(blocks: ChatBlock[], prefix = '') {
    for (const block of blocks) {
      const key = String(result.length);
      const before = prefix ? [{ text: prefix }] : [];
      if (block.t === 'p' || block.t === 'h') {
        const parts = before.concat(inlines(block.c));
        if (parts.length) result.push({ key, parts, level: block.t === 'h' ? block.level : 0 });
        for (const node of block.c) {
          if (node.t === 'image' && hrefOf(node.src).startsWith('https:')) {
            result.push({ key: String(result.length), parts: [], image: node.src });
          }
        }
      } else if (block.t === 'code') {
        result.push({ key, parts: [{ text: block.v, mono: true }], code: true });
      } else if (block.t === 'ul' || block.t === 'ol') {
        block.items.forEach((item, i) => render(item.c, block.t === 'ol' ? String(block.start + i) + '. ' : '•  '));
      } else if (block.t === 'table') {
        const cells = [block.head, ...block.rows].map(row => row.map(c => inlines(c).map(x => x.text).join('')));
        result.push({ key, parts: [], cells });
      }
      prefix = '';
    }
  }
  try {
    render(parseChatMarkdown(text));
    return result;
  } catch {
    return [{ key: 'plain', parts: [{ text }] }];
  }
}
