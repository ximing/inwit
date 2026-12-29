import { parseIncomingMessage, PROTOCOL_VERSION } from '../generated/protocol.js';
import type { DocEngineCommand, FormatName } from '../generated/protocol.js';
import { parsePdfViewerEvent, pdfMarksFromAnnotations, pdfOpenInjection, pdfPaintInjection,
  pdfThemeInjection, geometryFromQuads, PDF_HIGHLIGHT_COLOR, PDF_EXCERPT_COLOR } from '../generated/pdf-logic.js';
import type { Annotation, CreateAnnotationInput, CreateCardInput, DocumentDetail, PmDoc } from '../generated/models.js';
import { displayedPmJson } from '../generated/editor-session.js';
import { resolveAssetUrls } from '../generated/api.js';

export interface Passage {
  text: string;
  block?: number;
  page?: number;
  quads?: number[][];
  noteId?: string;
  imageKey?: string;
  base64?: string;
  mime?: string;
}

export interface ReaderEvent {
  type: string;
  id?: string;
  action?: string;
  message?: string;
  doc?: PmDoc;
  srcs?: string[];
  passage?: Passage;
  number?: number;
  formats?: string[];
  href?: string;
}

export function decodeMessage(raw: string, pdf: boolean): ReaderEvent | null {
  if (typeof raw !== 'string') return null;
  if (pdf) {
    const parsed = parsePdfViewerEvent(raw);
    if (!parsed.ok) return null;
    const event = parsed.value;
    switch (event.type) {
      case 'selection': return { type: 'selection', passage: event.text.trim()
        ? { text: event.text.trim(), page: event.pageIndex, quads: event.quads } : undefined };
      case 'excerpt': return { type: 'selection', action: 'annotate', passage: { text: '[图片摘录]',
        page: event.pageIndex, quads: event.quads, base64: event.base64, mime: event.mime } };
      case 'page': return { type: 'page', number: event.pageIndex };
      case 'loaded': return { type: 'loaded', number: event.pageCount };
      default: return event;
    }
  }
  try {
    const event = JSON.parse(raw);
    if (event?.v !== PROTOCOL_VERSION) return null;
    const p = event.payload;
    switch (event.type) {
      case 'ready': case 'docChanged': return { type: event.type };
      case 'docJson':
        if (p.doc?.type !== 'doc' || typeof p.requestId !== 'string') return null;
        return { type: event.type, doc: p.doc, id: p.requestId };
      case 'anchorClick': case 'annotationClick': {
        const id = (p.cardIds ?? p.annotationIds)?.[0];
        return typeof id === 'string' ? { type: event.type, id } : null;
      }
      case 'formatState': return { type: event.type, formats: Object.keys(p).filter(k => p[k] === true),
        href: typeof p.href === 'string' ? p.href : '' };
      case 'assetNeeded': return { type: event.type, srcs: p.srcs.filter((x: unknown) =>
        typeof x === 'string' && x.startsWith('asset:')) };
      case 'linkClick': return typeof p.href === 'string' ? { type: event.type, href: p.href } : null;
      case 'selectionChange': case 'selectionAction':
        return { type: 'selection', action: p.action, passage: typeof p.anchor?.text === 'string' && p.anchor.text.trim()
          ? { text: p.anchor.text.trim(), block: p.anchor.blockIndex } : undefined };
      case 'error': return { type: 'error', message: String(p?.message ?? '正文无法显示') };
      default: return null;
    }
  } catch { return null; }
}

function command(cmd: DocEngineCommand): string {
  const message = { v: PROTOCOL_VERSION, ...cmd };
  const result = parseIncomingMessage(message);
  if (result.ok === false) throw new Error(result.message);
  // No HTML interpolation and no executable code supplied by the document.
  return 'window.__docEngine.dispatch(JSON.parse(' + JSON.stringify(JSON.stringify(message)) + '));';
}

export function themeScript(dark: boolean, pdf: boolean): string {
  const theme = dark ? 'dark' : 'light';
  return pdf ? pdfThemeInjection(theme) : command({ type: 'setTheme', payload: { theme } });
}

export function editable(value: boolean): string {
  return command({ type: 'setEditable', payload: { editable: value } });
}

export function initialise(doc: DocumentDetail, notes: Annotation[], url: string, dark: boolean, edit: boolean): string {
  const theme = dark ? 'dark' : 'light';
  if (url) {
    if (!/^https:\/\/[^/]+\/.+/.test(url)) throw new Error('PDF 地址不可用');
    return pdfThemeInjection(theme) + pdfOpenInjection(url) + pdfPaintInjection(pdfMarksFromAnnotations(notes));
  }
  return command({ type: 'init', payload: { theme, platform: 'android' } }) +
    command({ type: 'setContent', payload: { doc: displayedPmJson(doc) } }) + entities(doc, notes, false) +
    editable(edit);
}

export function entities(doc: DocumentDetail, notes: Annotation[], pdf: boolean): string {
  if (pdf) return pdfPaintInjection(pdfMarksFromAnnotations(notes));
  const cards = doc.cards.filter(c => c.acceptance !== 'rejected').map(({ id, anchorText, anchorBlockIndex, hasImage }) =>
    ({ id, anchorText, anchorBlockIndex, hasImage }));
  const annotations = notes.map(({ id, kind, quote, anchorBlockIndex, imageKey }) =>
    ({ id, kind, quote, anchorBlockIndex, imageKey }));
  return command({ type: 'setEntities', payload: { cards, annotations } }) +
    (doc.assetUrls ? command({ type: 'injectAssetUrls', payload: { urls: doc.assetUrls } }) : '');
}

export async function signedImages(srcs: string[]): Promise<string> {
  const pending = [...new Set(srcs)];
  let code = '';
  while (pending.length) {
    const { urls } = await resolveAssetUrls({ srcs: pending.splice(0, 50) });
    code += command({ type: 'injectAssetUrls', payload: { urls } });
  }
  return code;
}

export function focusEntity(id: string, note: boolean): string {
  return command({ type: 'setActiveEntity', payload: { id, kind: note ? 'annotation' : 'card' } }) +
    command({ type: 'focusCard', payload: { cardId: id } });
}

export function formatting(name: string, value: string = ''): string {
  const arg = value.trim();
  if (name === 'link' && !/^https?:\/\/\S+$/i.test(arg)) throw new Error('请输入完整的网页地址');
  const payload = { name: name as FormatName, href: name === 'link' ? arg : undefined,
    latex: name === 'math' ? arg : undefined, src: name === 'image' ? arg : undefined };
  return command({ type: 'format', payload });
}

export class EnginePort {
  private counter = 0;
  private pending = new Map<string, (doc: PmDoc | null) => void>();
  receive: (event: ReaderEvent) => void = () => {};
  pdf = false;

  postMessage(value: string): void {
    const event = decodeMessage(value, this.pdf);
    if (!event) return;
    if (event.type === 'docJson' && event.id && event.doc) {
      this.pending.get(event.id)?.(event.doc);
      return;
    }
    this.receive(event);
  }

  snapshot(send: (script: string) => Promise<void>, ms = 5000): Promise<PmDoc> {
    const requestId = 'harmony-' + (++this.counter);
    return new Promise<PmDoc>((resolve, reject) => {
      const finish = (doc: PmDoc | null) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        if (doc) resolve(doc);
        else reject(new Error('未能读取最新正文，请留在本页重试'));
      };
      const timer = setTimeout(() => finish(null), ms);
      this.pending.set(requestId, finish);
      send(command({ type: 'getDoc', payload: { requestId } })).catch(() => finish(null));
    });
  }

  close(): void {
    this.receive = () => {};
    for (const finish of this.pending.values()) finish(null);
  }
}

export function noteInput(documentId: string, selection: Passage, note: string): CreateAnnotationInput {
  const quote = selection.text.trim().slice(0, 20000);
  const imageKey = selection.imageKey;
  if (selection.page !== undefined) {
    const geometry = geometryFromQuads(selection.quads ?? [], imageKey ? PDF_EXCERPT_COLOR : PDF_HIGHLIGHT_COLOR);
    if (!geometry) throw new Error('选区太小，请在 PDF 上重新选取');
    return { documentId, kind: 'pdf', quote, note, pageIndex: selection.page, geometry, imageKey };
  }
  if (!quote) return { documentId, kind: 'note', note: note.trim(), imageKey };
  return { documentId, kind: 'text', quote, note, anchorBlockIndex: selection.block || undefined };
}

export function cardInput(documentId: string, selection: Passage, concept: string, example: string): CreateCardInput {
  return { documentId, concept: concept.trim(), example, anchorText: selection.text.trim().slice(0, 4000) || undefined,
    anchorBlockIndex: selection.block || undefined, imageKey: selection.imageKey, annotationId: selection.noteId };
}

export function fromNote(note: Annotation): Passage {
  return { text: note.quote, noteId: note.id, block: note.anchorBlockIndex ?? undefined, page: note.pageIndex ?? undefined,
    quads: note.geometry?.quads, imageKey: note.imageKey ?? undefined };
}
