import { getCard, updateCard } from '../generated/api.js';
import type { CardDetail, CardQuestionInput, UpdateCardInput } from '../generated/models.js';
import { jsonEqual } from '../generated/pm-doc.js';

export function questions(card: CardDetail): CardQuestionInput[] {
  return card.questions.map(({ id, type, question, answer }) => ({ id, type, question, answer }));
}

export function changeQuestion(rows: CardQuestionInput[], at: number, type: string,
  question: string, answer: string): CardQuestionInput[] {
  if (!question.trim() || !answer.trim()) throw new Error('请填好问题与答案');
  const next = [...rows];
  next[at] = { id: rows[at]?.id, type, question: question.trim(), answer: answer.trim() };
  return next;
}

export async function writeCard(base: CardDetail, concept: string, example: string, confusion: string,
  tags: string, items: CardQuestionInput[]): Promise<CardDetail> {
  if (!concept.trim()) throw new Error('概念不能为空');
  const labels = Array.from(new Set(tags.split(/[,，、\n]/).map(t => t.trim()).filter(Boolean)));
  if (labels.length > 20 || labels.some(t => t.length > 50)) throw new Error('最多 20 个标签，每个不超过 50 字');
  const patch: UpdateCardInput = {};
  if (base.concept !== concept.trim()) patch.concept = concept.trim();
  if (base.example !== example) patch.example = example;
  if (base.confusionPoint !== confusion) patch.confusionPoint = confusion;
  if (!jsonEqual(base.tags, labels)) patch.tags = labels;
  if (!jsonEqual(questions(base), items)) patch.questions = items;
  if (!Object.keys(patch).length) return base;
  const current = await getCard(base.id);
  if (base.updatedAt !== current.updatedAt || (patch.questions && !jsonEqual(questions(current), questions(base)))) {
    throw new Error('卡片已被修改，请保留草稿并重新打开');
  }
  return updateCard(base.id, patch);
}

const names: Record<string, string> = {
  same_concept: '相同概念', confusable: '易混淆', prerequisite: '前置知识', related: '相关',
  cloze: '填空', compare: '比较', judge: '判断',
};

export function cardLabel(type: string): string { return names[type] || type; }
