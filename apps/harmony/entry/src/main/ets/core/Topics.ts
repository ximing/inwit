import { sessionFence } from './Client.js';
import * as api from '../generated/api.js';
import type { Job, MapSummary, MapTreeNode, Topic, ReviewTopicStat } from '../generated/models.js';

export interface TopicRow {
  topic: Topic;
  mastery: number;
  detail: string;
}

export function topicRows(topics: Topic[], stats: ReviewTopicStat[]): TopicRow[] {
  const byId = new Map(stats.map(stat => [stat.topicId, stat]));
  return topics.map(topic => {
    const stat = byId.get(topic.id);
    const history = stat ? '近 7 天复习 ' + stat.reviews7d + ' 次' +
      (stat.retention7d !== null ? '  ·  想起率 ' + stat.retention7d + '%' : '') : '';
    return { topic, mastery: -1, detail: history };
  });
}

export async function enrichment(row: TopicRow): Promise<TopicRow> {
  const [stats, page] = await Promise.all([api.getTopicMapSummary(row.topic.id).catch(() => null),
    api.listDocuments({ topicId: row.topic.id, limit: 1 }).catch(() => null)]);
  const detail = [page ? page.total + ' 篇文档' : '', stats ? stats.cardCount + ' 张卡片' : '', row.detail]
    .filter(Boolean).join('  ·  ');
  return { ...row, detail, mastery: stats ? Math.round(stats.masteryPct) : -1 };
}

// Only keep work for the current viewport and one following row. Scrolling
// jumps replace queued work while the three in-flight rows finish. A refresh
// gets a new instance so the same row can retry failed optional requests.
export class TopicViewport {
  private readonly started = new Set<number>();
  private readonly check = sessionFence();
  private queue: number[] = [];
  private running = 0;
  private closed = false;

  constructor(private readonly rows: TopicRow[],
    private readonly update: (index: number, row: TopicRow) => void) {}

  show(first: number, last: number): void {
    if (this.closed || first < 0 || last < first) return;
    this.queue = [];
    const end = Math.min(last + 2, this.rows.length);
    for (let i = first; i < end; i++) {
      if (!this.started.has(i)) this.queue.push(i);
    }
    this.pump();
  }

  dispose(): void {
    this.closed = true;
    this.queue = [];
  }

  private pump(): void {
    while (!this.closed && this.running < 3 && this.queue.length) {
      const index = this.queue.shift()!;
      this.started.add(index);
      this.running++;
      void this.run(index);
    }
  }

  private async run(index: number): Promise<void> {
    try {
      this.check();
      const result = await enrichment(this.rows[index]);
      this.check();
      if (!this.closed) this.update(index, result);
    } catch {
      // The session ended before the last row finished. Do not start more requests.
      this.dispose();
    } finally {
      this.running--;
      this.pump();
    }
  }
}

export interface TreeRow {
  node: MapTreeNode;
  depth: number;
}

export function visibleNodes(roots: MapTreeNode[], collapsed: string[]): TreeRow[] {
  const seen = new Set<string>();
  const rows: TreeRow[] = [];
  function walk(nodes: MapTreeNode[], depth: number) {
    for (const node of nodes) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      rows.push({ node, depth });
      if (!collapsed.includes(node.id)) walk(node.children, depth + 1);
    }
  }
  walk(roots, 0);
  return rows;
}

export function firstGap(roots: MapTreeNode[]): string {
  return visibleNodes(roots, []).find(({node}) => node.status === 'uncovered' && !node.proposedCount)?.node.id ?? '';
}

export function nodeLabel(node: MapTreeNode): string {
  const status = node.status === 'uncovered' ? '未覆盖' : node.status === 'learning' ? '学习中' : '已覆盖';
  const count = node.proposedCount ? '  ·  待确认 ' + node.proposedCount : '';
  return status + '  ·  ' + node.docCount + ' 篇  ·  ' + node.cardCount + ' 卡' + count;
}

export function overview(summary: MapSummary): string {
  return '已覆盖 ' + (summary.totalNodes - summary.uncoveredNodes) + ' / ' + summary.totalNodes +
    ' 个节点  ·  ' + summary.cardCount + ' 张卡片';
}

export async function runningJob(topic: string): Promise<Job | null> {
  return (await api.getActiveTopicJob(topic)).job;
}
