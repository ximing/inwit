import * as api from '../generated/api.js';
import type { Job, MapSummary, MapTreeNode, Topic, ReviewTopicStat } from '../generated/models.js';

export interface TopicRow {
  topic: Topic;
  mastery: number;
  detail: string;
}

export function topicRows(topics: Topic[], stats: ReviewTopicStat[]): TopicRow[] {
  return topics.map(topic => {
    const stat = stats.find(s => s.topicId === topic.id);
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
