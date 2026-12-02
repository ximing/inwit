export type MindNode = {
  id: string;
  parentId: string | null;
  position: number;
  width: number;
  height: number;
};

export type MindGap = { x: number; y: number; tree: number; pad: number };

export const MIND_GAP: MindGap = { x: 56, y: 22, tree: 72, pad: 28 };

export type MindBox = { id: string; x: number; y: number; width: number; height: number };

export type MindLayout = {
  boxes: MindBox[];
  edges: Array<{ from: string; to: string }>;
  width: number;
  height: number;
};

type Measured = { w: number; h: number };

/** 沿父链走回已经走过的卡时，断开刚走的那条边，避免环把布局卡死。 */
function withoutCycles(nodes: readonly MindNode[]): MindNode[] {
  const parentOf = new Map(nodes.map((node) => [node.id, node.parentId]));
  for (const node of nodes) {
    let current: string | null = node.id;
    let prev: string | null = null;
    const seen = new Set<string>();
    while (current) {
      if (seen.has(current)) {
        if (prev) parentOf.set(prev, null);
        break;
      }
      seen.add(current);
      prev = current;
      current = parentOf.get(current) ?? null;
    }
  }
  return nodes.map((node) => ({ ...node, parentId: parentOf.get(node.id) ?? null }));
}

function compareNode(a: MindNode, b: MindNode): number {
  if (a.position !== b.position) return a.position - b.position;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * 横向脑图：兄弟从上往下叠，子树在父卡右侧，父卡相对子树垂直居中。
 * 多棵树再上下排开。父卡不在这批节点里时，该卡自己成为一棵树。
 */
export function layoutMindForest(nodes: readonly MindNode[], gap: MindGap = MIND_GAP): MindLayout {
  const ids = new Set(nodes.map((node) => node.id));
  const forest = withoutCycles(
    nodes.map((node) => ({
      ...node,
      parentId: node.parentId && ids.has(node.parentId) ? node.parentId : null,
    })),
  );
  const byId = new Map(forest.map((node) => [node.id, node]));
  const kids = new Map<string, MindNode[]>();
  for (const node of forest) {
    if (!node.parentId) continue;
    const list = kids.get(node.parentId) ?? [];
    list.push(node);
    kids.set(node.parentId, list);
  }
  for (const list of kids.values()) list.sort(compareNode);

  const measureCache = new Map<string, Measured>();
  const measure = (id: string): Measured => {
    const cached = measureCache.get(id);
    if (cached) return cached;
    const node = byId.get(id);
    if (!node) return { w: 0, h: 0 };
    const children = kids.get(id) ?? [];
    if (children.length === 0) {
      const leaf = { w: node.width, h: node.height };
      measureCache.set(id, leaf);
      return leaf;
    }
    let stack = 0;
    let childW = 0;
    for (const child of children) {
      const size = measure(child.id);
      stack += size.h;
      if (size.w > childW) childW = size.w;
    }
    stack += gap.y * (children.length - 1);
    const size = {
      w: node.width + gap.x + childW,
      h: Math.max(node.height, stack),
    };
    measureCache.set(id, size);
    return size;
  };

  const boxes: MindBox[] = [];
  const place = (id: string, x: number, top: number) => {
    const node = byId.get(id);
    if (!node) return;
    const size = measure(id);
    const children = kids.get(id) ?? [];
    boxes.push({
      id,
      x,
      y: top + (size.h - node.height) / 2,
      width: node.width,
      height: node.height,
    });
    if (children.length === 0) return;
    let stack = 0;
    const sizes = children.map((child) => measure(child.id));
    for (const size of sizes) stack += size.h;
    stack += gap.y * (children.length - 1);
    let cursor = top + (size.h - stack) / 2;
    children.forEach((child, index) => {
      const childSize = sizes[index] ?? measure(child.id);
      place(child.id, x + node.width + gap.x, cursor);
      cursor += childSize.h + gap.y;
    });
  };

  const roots = forest.filter((node) => node.parentId === null).sort(compareNode);
  let cursor = gap.pad;
  let maxW = 0;
  for (const root of roots) {
    const size = measure(root.id);
    place(root.id, gap.pad, cursor);
    if (size.w > maxW) maxW = size.w;
    cursor += size.h + gap.tree;
  }
  const height = roots.length === 0 ? gap.pad * 2 : cursor - gap.tree + gap.pad;
  const edges = forest
    .filter((node) => node.parentId)
    .map((node) => ({ from: node.parentId as string, to: node.id }));
  return {
    boxes,
    edges,
    width: maxW + gap.pad * 2,
    height,
  };
}

export type MindCamera = { panX: number; panY: number; zoom: number };
export type MindStage = { width: number; height: number };
export type MindRenderSet = {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<MindLayout['edges'][number]>;
};

function intersects(
  left: number,
  top: number,
  right: number,
  bottom: number,
  viewport: { left: number; top: number; right: number; bottom: number },
): boolean {
  return right >= viewport.left && left <= viewport.right && bottom >= viewport.top && top <= viewport.bottom;
}

/**
 * 只画视口附近的节点和边。overscan 是屏幕像素，避免平移时节点在边缘突然弹出。
 * 两端都在视口外的长边仍按包围盒保留，否则穿过视口的连线会断掉。
 */
export function mindRenderSet(
  layout: MindLayout,
  view: MindCamera,
  stage: MindStage,
  overscan = 240,
): MindRenderSet {
  if (stage.width < 40 || stage.height < 40 || !Number.isFinite(view.zoom) || view.zoom <= 0) {
    return { nodes: new Set(), edges: new Set() };
  }
  const pad = overscan / view.zoom;
  const viewport = {
    left: -view.panX / view.zoom - pad,
    top: -view.panY / view.zoom - pad,
    right: (stage.width - view.panX) / view.zoom + pad,
    bottom: (stage.height - view.panY) / view.zoom + pad,
  };
  const nodes = new Set<string>();
  const byId = new Map<string, MindBox>();
  for (const box of layout.boxes) {
    byId.set(box.id, box);
    if (intersects(box.x, box.y, box.x + box.width, box.y + box.height, viewport)) nodes.add(box.id);
  }
  const edges = new Set<MindLayout['edges'][number]>();
  for (const edge of layout.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    if (
      intersects(
        Math.min(from.x, to.x),
        Math.min(from.y, to.y),
        Math.max(from.x + from.width, to.x + to.width),
        Math.max(from.y + from.height, to.y + to.height),
        viewport,
      )
    ) {
      edges.add(edge);
    }
  }
  return { nodes, edges };
}
