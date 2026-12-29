import * as api from '../generated/api.js';
import type { Annotation, CanvasNode, DocumentDetail } from '../generated/models.js';
import { documentForest, forestRows, planReparent } from '../generated/canvas-logic.js';

export interface Branch {
  id: string;
  title: string;
  depth: number;
  label: string;
  kind: string;
  imageKey?: string | null;
}

function forest(doc: DocumentDetail, notes: Annotation[], nodes: CanvasNode[]) {
  return documentForest(doc.cards.filter(c => c.acceptance !== 'rejected').map(c => c.id),
    notes.map(n => n.id), nodes);
}

export function branches(doc: DocumentDetail, notes: Annotation[], nodes: CanvasNode[]): Branch[] {
  const cards = new Map(doc.cards.map(c => [c.id, c]));
  const annotations = new Map(notes.map(n => [n.id, n]));
  const byId = new Map(nodes.map(n => [n.id, n]));
  return forestRows(forest(doc, notes, nodes)).map(row => {
    const card = cards.get(row.id);
    const note = annotations.get(row.id);
    const node = byId.get(row.id);
    const title = card?.concept || note?.note || note?.quote || node?.text || '图片';
    const label = card ? '卡片' : note?.kind === 'note' ? '想法' : note ? '批注' : node?.kind === 'image' ? '图片' : '文本';
    return { ...row, title, label, imageKey: note?.imageKey || node?.imageKey };
  });
}

export async function reparent(doc: DocumentDetail, notes: Annotation[], nodes: CanvasNode[], id: string, parent: string) {
  const plan = planReparent(forest(doc, notes, nodes), id, parent || null);
  if (plan.ok === false) {
    throw new Error(plan.reason === 'depth' ? '超过 8 层，请选择更上层的节点' : plan.reason === 'missing'
      ? '节点已变化，请刷新脑图' : '不能移动到自己或自己的子节点下');
  }
  if (!plan.unchanged) await api.updateCanvasNode(doc.id, id, { parentId: plan.parentId });
}

export async function canvasPicture(key: string): Promise<string> {
  const src = 'asset:' + key;
  const { urls } = await api.resolveAssetUrls({ srcs: [src] });
  return urls[src] || '';
}
