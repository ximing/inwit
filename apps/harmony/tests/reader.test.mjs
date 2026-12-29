import test from 'node:test';
import assert from 'node:assert/strict';
import { reply, session } from './fixture.mjs';
import { blank, Conflict, saveDraft, saveInfo } from '../build/tests/core/Writer.js';
import { textToPmDoc } from '../build/tests/generated/pm-doc.js';
import { PROTOCOL_VERSION } from '../build/tests/generated/protocol.js';
import { EnginePort, decodeMessage, formatting, initialise, noteInput, cardInput, signedImages } from '../build/tests/core/Engine.js';
import { branches, reparent } from '../build/tests/core/Map.js';
import { changeQuestion, questions, writeCard } from '../build/tests/core/Card.js';

const pm = textToPmDoc;
const base = { ...blank('study'), id: 'doc', title: '标题', contentJson: pm('正文') };
const event = (type, payload) => JSON.stringify({ v: PROTOCOL_VERSION, type, payload });
function backend(doc) {
  let record = structuredClone(doc);
  const calls = session(({ data, method }) => {
    if (method === 'POST') return reply({ ...data, id: 'copy' });
    if (method === 'PUT') record = { ...record, ...data };
    return reply(record);
  });
  return { read: () => record, calls };
}

test('empty drafts stay local, the first successful save creates a single new document', async () => {
  const { calls } = backend(base);
  await assert.rejects(saveDraft(blank('study'), ' ', pm(''), false), /标题或正文/);
  const doc = await saveDraft(blank('study'), '  主题  ', pm('段落'), false);
  assert.equal(doc.id, 'copy');
  assert.deepEqual(doc.cards, []);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].data, { source: 'editor', topicId: 'study', contentJson: pm('段落'), title: '主题' });
});

test('do not overwrite a remotely edited title over multiple body autosaves', async () => {
  const { read, calls } = backend({ ...base, title: '电脑端标题' });
  const once = await saveDraft(base, base.title, pm('正文一'), false);
  const twice = await saveDraft(once, base.title, pm('正文二'), false);
  assert.equal(read().title, '电脑端标题');
  assert.deepEqual(read().contentJson, pm('正文二'));
  assert.deepEqual(calls.filter(c => c.method === 'PUT').map(c => Object.keys(c.data)), [['contentJson'], ['contentJson']]);
  await assert.rejects(saveDraft(twice, '手机标题', pm('正文二'), false), Conflict);
});

test('do not overwrite a remote body on title-only saves, including clearing the title', async () => {
  const { read } = backend({ ...base, contentJson: pm('另一端修改') });
  const once = await saveDraft(base, '新标题', pm('正文'), false);
  const twice = await saveDraft(once, '', pm('正文'), false);
  assert.equal(read().title, null);
  assert.deepEqual(read().contentJson, pm('另一端修改'));
  await assert.rejects(saveDraft(twice, '', pm('新内容'), false), Conflict);
});

test('same-field conflict offers a copy, a true no-op does not access the network', async () => {
  const { read, calls } = backend({ ...base, contentJson: pm('另一端') });
  assert.equal(await saveDraft(base, base.title, pm('正文'), false), base);
  assert.equal(calls.length, 0);
  await assert.rejects(saveDraft(base, base.title, pm('这边'), false), Conflict);
  const copy = await saveDraft(base, '副本', pm('这边'), true);
  assert.equal(copy.id, 'copy');
  assert.deepEqual(read().contentJson, pm('另一端'));
  assert.deepEqual(calls.map(c => c.method), ['GET', 'POST']);
});

test('moving a document does not overwrite an independent title change', async () => {
  const { read, calls } = backend({ ...base, title: '另一端改名' });
  await saveInfo(base, base.title, 'another-topic');
  assert.equal(read().title, '另一端改名');
  assert.deepEqual(calls.at(-1).data, { topicId: 'another-topic' });
  await assert.rejects(saveInfo(base, '手机重命名', 'study'), Conflict);
});

test('a remotely deleted document offers a copy instead of a failed write loop', async () => {
  const calls = session(() => reply({ error: { code: 'DOCUMENT_NOT_FOUND' } }, 404));
  await assert.rejects(saveDraft(base, '未保存的标题', pm('正文'), false), Conflict);
  assert.deepEqual(calls.map(c => c.method), ['GET']);
});

test('parse versioned document events, reject malformed input and non-web editor links', () => {
  assert.equal(decodeMessage('{', false), null);
  assert.equal(decodeMessage('{"v":-1,"type":"ready"}', false), null);
  assert.equal(decodeMessage(event('docJson', { doc: {}, requestId: 'x' }), false), null);
  assert.deepEqual(decodeMessage(event('selectionAction', { action: 'card', anchor: { text: ' 选段 ', blockIndex: 4 } }), false),
    { type: 'selection', action: 'card', passage: { text: '选段', block: 4 } });
  assert.deepEqual(decodeMessage(event('assetNeeded', { srcs: ['asset:a', null, 'https://example.org/b'] }), false).srcs,
    ['asset:a']);
  assert.throws(() => formatting('link', 'javascript:void(0)'), /网页地址/);
  assert.match(formatting('bold'), /dispatch/);
  assert.throws(() => initialise(base, [], 'file:///private.pdf', false, false), /PDF 地址不可用/);
});

test('snapshot matches its own request only, times out and is rejected when a reader closes', async () => {
  const port = new EnginePort();
  const first = port.snapshot(async () => {}, 200);
  const second = port.snapshot(async () => {}, 200);
  const send = (id, value) => port.postMessage(event('docJson', { requestId: 'harmony-' + id, doc: pm(value) }));
  send(2, '新');
  send(1, '旧');
  assert.deepEqual(await first, pm('旧'));
  assert.deepEqual(await second, pm('新'));
  await assert.rejects(port.snapshot(async () => {}, 10), /最新正文/);
  send(3, '超时后到达');
  const pending = port.snapshot(async () => {}, 200);
  port.close();
  await assert.rejects(pending, /最新正文/);
});

test('resolve distinct private images in batches without injecting the session into viewer scripts', async () => {
  const calls = session(() => reply({ urls: {} }));
  const urls = Array.from({ length: 102 }, (_, i) => 'asset:key-' + i);
  const script = await signedImages([...urls, ...urls]);
  assert.deepEqual(calls.map(c => c.data.srcs.length), [50, 50, 2]);
  assert.doesNotMatch(script, /fixture-session|Authorization/);
});

test('preserve page zero, image excerpts, selection anchor and annotation origin when making cards', () => {
  const quads = [[10, 12, 34, 20]];
  const selection = decodeMessage(JSON.stringify({ type: 'selection', text: ' 选中 ', pageIndex: 0, quads }), true);
  const note = noteInput('d', selection.passage, '备注');
  assert.equal(note.pageIndex, 0);
  assert.equal(note.kind, 'pdf');
  assert.deepEqual(note.geometry.quads, quads);
  assert.throws(() => noteInput('d', { text: 'x', page: 0, quads: [[0, 0, 0, 0]] }, ''), /重新选取/);
  assert.equal(noteInput('d', { text: '', page: 1, quads, imageKey: 'img' }, '').imageKey, 'img');
  assert.equal(noteInput('d', { text: '' }, '想法').kind, 'note');
  assert.deepEqual(cardInput('d', { text: '内容', block: 1, noteId: 'note', imageKey: 'k' }, ' 记忆 ', '示例'),
    { documentId: 'd', concept: '记忆', example: '示例', anchorText: '内容', anchorBlockIndex: 1,
      imageKey: 'k', annotationId: 'note' });
});

test('mind map keeps orphan cards, hides rejected cards and prevents cycles and excessive depth', async () => {
  const doc = { ...base, cards: [{ id: 'c', concept: '概念', acceptance: 'accepted' }, { id: 'x', acceptance: 'rejected' }] };
  const notes = [{ id: 'n', note: '想法', kind: 'note' }];
  const nodes = Array.from({ length: 8 }, (_, i) => ({ id: 't' + i, kind: 'text', text: String(i),
    position: i, parentId: i === 0 ? null : 't' + (i - 1) }));
  const rows = branches(doc, notes, nodes);
  assert.equal(rows.length, 10);
  assert.equal(rows.find(r => r.id === 't7').depth, 7);
  const calls = session(() => reply({}));
  await assert.rejects(reparent(doc, notes, nodes, 't0', 't2'), /子节点/);
  await assert.rejects(reparent(doc, notes, nodes, 'n', 't7'), /超过 8 层/);
  await reparent(doc, notes, nodes, 'c', 'n');
  assert.deepEqual(calls.map(c => c.data), [{ parentId: 'n' }]);
});

test('card edits retain question IDs and detect a question changed on another device', async () => {
  const card = { id: 'c', tags: ['间隔'], concept: '记忆', example: '', confusionPoint: '', updatedAt: 't',
    questions: [{ id: 'q', type: 'cloze', question: '一', answer: '二' }] };
  const next = changeQuestion(questions(card), 0, 'cloze', '三', '四');
  assert.equal(next[0].id, 'q');
  assert.throws(() => changeQuestion([], 0, 'cloze', '', '四'), /问题与答案/);
  const calls = session(() => reply({ ...card, questions: [] }));
  await assert.rejects(writeCard(card, '记忆', '', '', '间隔，间隔', next), /卡片已被修改/);
  assert.equal(calls.length, 1);
});

const revision = '2026-12-29T08:00:00.001Z';
const requestId = '17d6a04c-2e93-44e7-a7b1-46f23c4abf88';

test('condition writes on the version just read and expose a concurrent edit as a recoverable conflict', async () => {
  const calls = session(({ method }) => method === 'GET' ? reply({ ...base, updatedAt: revision }) :
    reply({ error: { code: 'DOCUMENT_VERSION_CONFLICT' } }, 409));
  await assert.rejects(saveDraft(base, base.title, pm('待保存'), false), Conflict);
  await assert.rejects(saveInfo(base, '改名', base.topicId), Conflict);
  assert.deepEqual(calls.map(x => x.method), ['GET', 'PUT', 'GET', 'PUT']);
  assert.deepEqual(calls[1].data, { expectedUpdatedAt: revision, contentJson: pm('待保存') });
  assert.deepEqual(calls[3].data, { expectedUpdatedAt: revision, title: '改名' });
});

test('a lost PUT receipt is acknowledged without enqueueing the same save again', async () => {
  const record = { ...base, contentJson: pm('已经保存'), title: '改名', topicId: 'art', updatedAt: revision };
  const calls = session(() => reply(record));
  const result = await saveDraft(base, '改名', pm('已经保存'), false);
  assert.equal(result.updatedAt, revision);
  assert.equal(result.topicId, 'art');
  await saveInfo(base, '改名', 'art');
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET']);
});

test('new documents and explicit copies retain their own IDs across interrupted replies', async () => {
  const calls = session(({ data }) => {
    if (!calls.filter(c => c.method === 'POST').slice(1).length) throw new Error('回复中断');
    return reply({ ...data, id: 'created' });
  });
  await assert.rejects(saveDraft(blank('study'), '读书', pm('正文'), false, requestId), /回复中断/);
  const created = await saveDraft(blank('study'), '读书', pm('正文'), false, requestId);
  assert.equal(created.id, 'created');
  assert.deepEqual(calls[0].data, calls[1].data);
  assert.equal(calls[0].data.requestId, requestId);
  const copyId = '3a26ae13-3df0-454f-8653-77fded19bd81';
  await saveDraft(base, '读书', pm('正文'), true, copyId);
  assert.equal(calls[2].data.requestId, copyId);
});

test('a receipt with changed or deleted content never replaces the local baseline', async () => {
  session(() => reply({ ...base, title: '新标题' }));
  await assert.rejects(saveDraft(blank(''), base.title, pm('正文'), false, requestId), Conflict);
  session(() => reply({ error: { code: 'DOCUMENT_REQUEST_CONFLICT' } }, 409));
  await assert.rejects(saveDraft(blank(''), base.title, pm('追加'), false, requestId), Conflict);
  session(() => reply({ error: { code: 'DOCUMENT_NOT_FOUND' } }, 404));
  await assert.rejects(saveDraft(base, base.title, pm('正文'), true, requestId), Conflict);
});
