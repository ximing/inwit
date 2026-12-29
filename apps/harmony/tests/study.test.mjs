import test from 'node:test';
import assert from 'node:assert/strict';
import { reply, session } from './fixture.mjs';
import { capture, loadHome } from '../build/tests/core/Feed.js';
import { documents, search, unique } from '../build/tests/core/Library.js';
import { attempt, sendAttempt, calendar, settings } from '../build/tests/core/Review.js';
import { applyToday, applyFlip, applyGradeSuccess, canGrade, sessionPhase, dueCountOf } from '../build/tests/generated/review-session.js';
import { visibleNodes, firstGap, topicRows } from '../build/tests/core/Topics.js';
import { cancelable, retryable, history, related } from '../build/tests/core/Jobs.js';
import { hrefOf, paragraphs, turn } from '../build/tests/core/Dialogue.js';
import { entryList, revisionDetails, saveOcr, checkModel, archivePage, logs, modelConfig, providerLabel, options }
  from '../build/tests/core/Settings.js';
import { LLM_PROVIDERS } from '../build/tests/generated/constants.js';

test('a final question mark triggers Q&A unless the user chose notes explicitly', async () => {
  const calls = session(() => reply({ id: 'one' }));
  await capture('为什么？ \n', 'topic', 0);
  await capture('第一行\n第二行\n\n下一段？', '', 1);
  await capture('怎么做', '', 2);
  assert.deepEqual(calls.map(c => c.path), ['/api/chat', '/api/documents', '/api/chat']);
  assert.deepEqual(calls[0].data, { question: '为什么？', topicId: 'topic' });
  const paragraphs = calls[1].data.contentJson.content;
  assert.equal(paragraphs.length, 2);
  assert.equal(paragraphs[0].content[1].type, 'hardBreak');
  assert.throws(() => capture('  ', '', 1), /输入/);
});

test('optional service failure does not hide documents or due reviews', async () => {
  const calls = session(({ path }) => {
    if (path.startsWith('/api/documents?')) return reply({ items: [{ id: 'd' }], total: 8 });
    if (path === '/api/review/today?reviewProtocol=2') return reply({ total: 20, reviewedToday: 6 });
    return reply({}, 503);
  });
  const home = await loadHome();
  assert.equal(calls.length, 7);
  assert.equal(home.items[0].id, 'd');
  assert.equal(dueCountOf(home.today), 14);
  assert.equal(home.suggestion, null);
  assert.equal(home.report, null);
  assert.deepEqual(home.jobs, []);
});

test('preserve Unicode and reserved characters, include zero offset, deduplicate overlapping pages', async () => {
  const calls = session(() => reply({}));
  await search('  一 + 二 & ?  ', 'a/b');
  await documents('science', 2, 0);
  const query = new URL(calls[0].path, 'https://fixture.invalid').searchParams;
  assert.equal(query.get('q'), '一 + 二 & ?');
  assert.equal(query.get('topicId'), 'a/b');
  assert.equal(calls[1].path, '/api/documents?topicId=science&status=digested&limit=25&offset=0');
  assert.deepEqual(unique([{ id: 'x' }], [{ id: 'x', title: 'changed' }, { id: 'y' }]),
    [{ id: 'x', title: 'changed' }, { id: 'y' }]);
});

test('do not change a review grade, token or request ID when retrying a timeout', async () => {
  let pending = true;
  const calls = session(() => pending ? reply({}, 504) : reply({}));
  const item = { card: { id: 'one' }, reviewToken: 'review-1' };
  const initial = applyToday({ items: [item], total: 4, reviewedToday: 3 });
  assert.equal(canGrade(initial, false), false);
  const flipped = applyFlip(initial);
  assert.equal(canGrade(flipped, false), true);
  const first = attempt(item, 'forgot', 'try-1', null);
  await assert.rejects(sendAttempt(first));
  pending = false;
  const retried = attempt(item, 'remembered', 'try-2', first);
  await sendAttempt(retried);
  assert.equal(calls[1].path, '/api/review/one/feedback');
  assert.deepEqual(calls[0].data, calls[1].data);
  assert.deepEqual(calls[1].data, { feedback: 'forgot', reviewToken: 'review-1', requestId: 'try-1' });
  const changed = attempt({ ...item, reviewToken: 'review-2' }, 'fuzzy', 'try-3', first);
  assert.equal(changed.requestId, 'try-3');
  const done = applyGradeSuccess(flipped);
  assert.equal(dueCountOf(done), 0);
  assert.equal(sessionPhase(done), 'complete');
});

test('check-ins start on Monday, respect leap day and omit future dates', () => {
  const now = new Date(2024, 2, 1);
  const cells = calendar('2024-02', [{ date: '2024-02-29', count: 8 }], now);
  assert.equal(cells.findIndex(c => c.label === '1'), 3);
  assert.equal(cells.find(c => c.label === '29').count, 8);
  assert.equal(calendar('2024-03', [], now).filter(c => c.label).length, 1);
  assert.deepEqual(calendar('2024-04', [], now), []);
  assert.deepEqual(settings(20, 5, 2.49, 1.2, '1，3 6').learningSteps, [1, 3, 6]);
  for (const bad of ['0', '1,1', '1 2 3 4 5', '1,31', '1,x']) assert.throws(() => settings(20, 5, 2.5, 1.2, bad));
});

test('map collapse keeps ancestry, handles repeated IDs, and skips gaps with existing proposals', () => {
  const nodes = [{ id: 'root', status: 'learning', children: [
    { id: 'b', status: 'uncovered', proposedCount: 1, children: [] },
    { id: 'c', status: 'uncovered', proposedCount: 0, children: [] },
  ] }];
  assert.equal(firstGap(nodes), 'c');
  assert.equal(visibleNodes([...nodes, ...nodes], []).length, 3);
  assert.equal(visibleNodes(nodes, ['root']).length, 1);
  assert.match(topicRows([{ id: 't' }], [{ topicId: 't', reviews7d: 3, retention7d: 0 }])[0].detail, /0%/);
});

test('job controls honor per-job cancellation and server translation restrictions', async () => {
  assert.equal(cancelable({ type: 'pdf_translate', status: 'running' }), false);
  assert.equal(cancelable({ type: 'pdf_translate', status: 'running', canCancel: true }), true);
  assert.equal(cancelable({ type: 'digest', status: 'pending', canCancel: false }), false);
  assert.equal(retryable({ type: 'pdf_translate', status: 'failed' }), false);
  assert.equal(retryable({ type: 'extract', status: 'failed' }), true);
  assert.equal(related({ payload: { documentId: '../x' } }, 'documentId'), '');
  const calls = session(() => reply({}));
  await history(4, 'extract', 2);
  const query = new URL(calls[0].path, 'https://fixture.invalid').searchParams;
  assert.equal(query.get('status'), 'failed');
  assert.equal(query.get('offset'), '40');
});

test('chat keeps the selected passage and explicit model while deduplicating at most five documents', () => {
  const selection = { documentId: 'doc', quote: '原文', pageIndex: 0 };
  const result = turn('  再解释一下  ', ['a', 'a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id })), selection, 'lm');
  assert.equal(result.text, '再解释一下');
  assert.equal(result.llmConfigId, 'lm');
  assert.deepEqual(result.selection, selection);
  assert.deepEqual(result.documentIds, ['a', 'b', 'c', 'd', 'e']);
  assert.throws(() => turn(' ', [], null, ''));
  assert.throws(() => turn('问'.repeat(20001), [], null, ''));
});

test('Markdown keeps visual emphasis but suppresses unsafe links and local images', () => {
  for (const value of ['javascript:alert(0)', 'file:///tmp/a', '//example.org', 'https://a@example.org',
    'data:text/html,abc', '/docs/../other']) assert.equal(hrefOf(value), '');
  assert.equal(hrefOf('/docs/abc-1'), '/docs/abc-1');
  const blocks = paragraphs('## 标题\n\n**重点** 与 [阅读](https://example.org)\n\n![图](file:///private)');
  assert.equal(blocks[0].level, 2);
  assert.ok(blocks[1].parts.some(p => p.text === '重点' && p.bold));
  assert.ok(blocks[1].parts.some(p => p.href === 'https://example.org'));
  assert.equal(blocks.some(p => p.image), false);
});

test('archive APIs are one-based, token logs use offsets and memory collection IDs are respected', async () => {
  const calls = session(() => reply({ items: [], total: 0 }));
  await Promise.all([0, 1, 2].map(i => archivePage(i, 2)));
  assert.deepEqual(calls.map(c => c.path), ['documents', 'cards', 'annotations']
    .map(kind => '/api/' + kind + '/archived?page=2&limit=20'));
  await logs(2, 'a+b');
  assert.equal(calls[3].path, '/api/me/access-token-logs?limit=20&offset=40&accessTokenId=a%2Bb');
  assert.equal(entryList([{ collectionId: 'x' }, { collectionId: 'y' }], 'x').length, 1);
  assert.deepEqual(revisionDetails({ diff: { collections: [], entries: [{ op: 'add', bodyPreview: '示例' }],
    feedbackCount: 1 } }), ['新增记忆 · 示例', '参考 1 条反馈']);
});

test('updating OCR can retain its secret, new configs require a key and a test failure is displayed', async () => {
  const calls = session(() => reply({ ok: false, error: '连接失败' }));
  assert.throws(() => saveOcr('', '', '', false));
  await saveOcr('', '', '', true);
  assert.deepEqual(calls[0].data, { model: 'qwen-vl-ocr', baseUrl: null });
  assert.throws(() => modelConfig('openai', 'example', '', '', true));
  for (const id of LLM_PROVIDERS) {
    assert.ok(providerLabel(id));
    assert.ok(Array.isArray(options(id)));
  }
  await assert.rejects(checkModel('fixture'), /连接失败/);
  assert.equal(calls.length, 2);
});
