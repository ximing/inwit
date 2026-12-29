import * as api from '../generated/api.js';
import type { DocumentListItem, Job, TopicSuggestion, AnnotationResurface, WeeklyReportLatest,
  ReviewToday, ReviewStats, Document } from '../generated/models.js';
import { textToPmDoc } from '../generated/pm-doc.js';

export interface HomeData {
  items: DocumentListItem[];
  total: number;
  jobs: Job[];
  today: ReviewToday | null;
  stats: ReviewStats | null;
  report: WeeklyReportLatest | null;
  suggestion: TopicSuggestion | null;
  resurface: AnnotationResurface | null;
}

// Optional sections can fail independently without discarding a new note.
export async function loadHome(): Promise<HomeData> {
  const [docs, today, stats, jobs, report, suggestions, resurface] = await Promise.all([
    api.listDocuments({ limit: 4, offset: 0 }),
    api.getReviewToday().catch(() => null),
    api.getReviewStats().catch(() => null),
    api.listJobs({ limit: 5 }).catch(() => null),
    api.getLatestWeeklyReport().catch(() => null),
    api.listTopicSuggestions().catch(() => null),
    api.getAnnotationResurface().catch(() => null),
  ]);
  return { items: docs.items, total: docs.total, jobs: jobs?.items ?? [], today, stats,
    suggestion: suggestions?.[0] ?? null, report: report?.report ?? null,
    resurface: resurface?.resurface?.status === 'pending' ? resurface.resurface : null };
}

export function isQuestion(value: string, mode: number): boolean {
  return mode === 2 || (mode === 0 && /[?？]\s*$/.test(value.trim()));
}

export function capture(draft: string, topic: string, mode: number): Promise<Document> {
  const value = draft.trim();
  if (!value) throw new Error('请输入笔记或问题');
  const topicId = topic || undefined;
  return isQuestion(value, mode) ? api.createChat({ question: value, topicId })
    : api.createDocument({ contentJson: textToPmDoc(value), topicId });
}

const jobNames: Record<string, string> = {
  pdf_translate: '论文翻译', digest: '消化文档', chat: '回答问题', ocr: '文字识别', extract: '提取原文', selection: '选段制卡',
  weekly_report: '学习周报', topic: '整理主题', evolve: '优化卡片', conversation: '学习对话',
  memory_organize: '整理记忆', annotation_resurface: '回顾批注', concept_extract: '提取概念',
  concept_practice: '概念练习', concept_batch: '批量处理概念',
};
export function jobName(type: string): string { return jobNames[type] || type; }
export function statusName(status: string): string {
  return status === 'done' ? '已完成' : status === 'pending' ? '排队中' : status === 'running' ? '正在处理' : '失败';
}
export function todayText(date: Date): string {
  return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日  ·  星期' + '日一二三四五六'[date.getDay()];
}
