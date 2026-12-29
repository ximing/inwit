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

export function homeBusy(home: HomeData): boolean {
  return home.items.some(item => item.status === 'pending') ||
    home.jobs.some(job => job.status === 'pending' || job.status === 'running');
}

// Publish immutable snapshots as each request returns so a slow suggestion or
// report never hides recent documents. Keep previous optional data on failure.
// While a document is processing only its list and the job list need polling.
export async function loadHome(previous: HomeData | null = null, activityOnly = false,
  publish: (home: HomeData, docsReady: boolean, reviewChanged: boolean) => void = () => {}): Promise<HomeData> {
  let home: HomeData = previous ?? { items: [], total: 0, jobs: [], today: null, stats: null,
    report: null, suggestion: null, resurface: null };
  let docsReady = false;
  const update = (patch: Partial<HomeData>) => {
    home = { ...home, ...patch };
    publish(home, docsReady, patch.today !== undefined);
  };
  const tasks = [
    api.listDocuments({ limit: 4, offset: 0 }).then(docs => {
      docsReady = true;
      update({ items: docs.items, total: docs.total });
    }),
    api.listJobs({ limit: 5 }).then(page => update({ jobs: page.items }), () => {}),
  ];
  if (!activityOnly || !previous) {
    tasks.push(
      api.getReviewToday().then(today => update({ today }), () => {}),
      api.getReviewStats().then(stats => update({ stats }), () => {}),
      api.getLatestWeeklyReport().then(value => update({ report: value.report ?? null }), () => {}),
      api.listTopicSuggestions().then(suggestions => update({ suggestion: suggestions[0] ?? null }), () => {}),
      api.getAnnotationResurface().then(value =>
        update({ resurface: value.resurface?.status === 'pending' ? value.resurface : null }), () => {}),
    );
  }
  await Promise.all(tasks);
  return home;
}

export function isQuestion(value: string, mode: number): boolean {
  return mode === 2 || (mode === 0 && /[?？]\s*$/.test(value.trim()));
}

export function capture(draft: string, topic: string, mode: number, requestId?: string): Promise<Document> {
  const value = draft.trim();
  if (!value) throw new Error('请输入笔记或问题');
  const topicId = topic || undefined;
  return isQuestion(value, mode) ? api.createChat({ question: value, topicId, requestId })
    : api.createDocument({ contentJson: textToPmDoc(value), topicId, requestId });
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
  return (date.getMonth() + 1) + '月' + date.getDate() + '日  周' + '日一二三四五六'[date.getDay()];
}
