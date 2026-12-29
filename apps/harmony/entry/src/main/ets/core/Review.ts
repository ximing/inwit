import * as api from '../generated/api.js';
import { buildCheckinGrid, countsByDate } from '../generated/checkins.js';
import type { ReviewCheckinDay, ReviewQueueItem, ReviewSettings, ReviewToday } from '../generated/models.js';

// A network timeout can occur after the server applied the grade. Preserve
// both the payload and key until success or a confirmed queue change.
export interface Attempt {
  id: string;
  feedback: string;
  reviewToken?: string;
  requestId: string;
}

export function attempt(item: ReviewQueueItem, feedback: string, requestId: string, retry: Attempt | null): Attempt {
  if (retry && retry.id === item.card.id && retry.reviewToken === item.reviewToken) return retry;
  return { id: item.card.id, feedback, requestId, reviewToken: item.reviewToken };
}

export function sendAttempt(input: Attempt): Promise<unknown> {
  return api.submitReviewFeedback(input.id, input.feedback, { reviewToken: input.reviewToken, requestId: input.requestId });
}

export interface CalendarDay {
  label: string;
  key: string;
  count: number;
  level: number;
  today: boolean;
}
export function calendar(month: string, days: ReviewCheckinDay[], now: Date): CalendarDay[] {
  return buildCheckinGrid({ month, counts: countsByDate(days), today: now }).cells.map(cell =>
    cell.kind === 'day'
      ? { label: String(cell.day), key: cell.key, count: cell.count, level: cell.level, today: cell.isToday }
      : { label: '', key: cell.key, count: 0, level: -1, today: false });
}

export function settings(limit: number, fresh: number, ease: number, fuzzy: number, steps: string): ReviewSettings {
  const list = steps.trim().split(/[,，\s]+/).map(Number);
  if (!list.length || list.length > 4 || list.some((n, i) => !Number.isInteger(n) || n < 1 || n > 30 || (i && n <= list[i - 1]))) {
    throw new Error('初学间隔请输入 1 至 4 个递增的天数，范围 1 至 30');
  }
  return { dailyReviewLimit: limit, dailyNewLimit: fresh, startingEase: Math.round(ease * 10) / 10,
    fuzzyScale: Math.round(fuzzy * 10) / 10, learningSteps: list };
}
