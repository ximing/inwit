import * as api from '../generated/api.js';
import type { Job, JobUsage, Paginated } from '../generated/models.js';
import { JOB_TYPES } from '../generated/constants.js';
import { jobName, statusName } from './Feed.js';

const states = ['', 'running', 'pending', 'done', 'failed'];

export function history(index: number, kind: string, page: number): Promise<Paginated<Job>> {
  return api.listJobs({ status: states[index] || undefined, type: kind || undefined, offset: page * 20, limit: 20 });
}

export function cancelable(job: Job): boolean {
  return (job.status === 'pending' || job.status === 'running') && (job.type === 'pdf_translate'
    ? job.canCancel === true : job.canCancel !== false);
}

export function retryable(job: Job): boolean {
  return job.status === 'failed' && job.type !== 'pdf_translate';
}

export function related(job: Job, field: string): string {
  const value = job.payload?.[field];
  return typeof value === 'string' && /^[\w-]+$/.test(value) ? value : '';
}

function time(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.getMonth() + 1 + ' 月 ' + date.getDate() + ' 日 ' +
    String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
}

export function when(job: Job, seconds: number): string {
  if (job.status === 'running' && job.startedElapsedSec !== undefined) return (seconds + job.startedElapsedSec) + ' 秒';
  if (job.status === 'pending' && Date.parse(job.runAt) > Date.now()) return time(job.runAt);
  return statusName(job.status);
}

export function compact(tokens: number): string {
  if (tokens >= 100000000) return (tokens / 100000000).toFixed(2) + ' 亿';
  if (tokens >= 10000) return (tokens / 10000).toFixed(1) + ' 万';
  return String(tokens);
}

export function peak(usage: JobUsage): number {
  return Math.max(1, ...usage.daily.map(d => d.tokens));
}

export const types: string[] = ['', ...JOB_TYPES];
export function typeLabel(type: string): string {
  if (!type) return '所有类型';
  if (type === 'embed') return '向量';
  if (type === 'rerank') return '精排';
  return jobName(type);
}

export function jobInfo(job: Job): string {
  return [jobName(job.type), time(job.createdAt), job.modelNames?.join(' / ')].filter(Boolean).join('  ·  ');
}
