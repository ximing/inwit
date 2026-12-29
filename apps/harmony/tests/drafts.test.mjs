import assert from 'node:assert/strict';
import test from 'node:test';
import { DraftBook, EditorJournal } from '../build/tests/core/Drafts.js';
import { capture as sendCapture, isQuestion } from '../build/tests/core/Feed.js';
import { blank, saveDraft } from '../build/tests/core/Writer.js';
import { textToPmDoc } from '../build/tests/generated/pm-doc.js';
import { reply, session } from './fixture.mjs';

class Files {
  store = new Map();
  async read(name) { return this.store.get(name) ?? null; }
  async keys() { return [...this.store.keys()]; }
  async replace(name, data) {
    if (data === null) this.store.delete(name);
    else this.store.set(name, data);
  }
}

const body = text => textToPmDoc(text);
const draft = (title = '复习笔记') => ({ title, topic: 'climate', content: body('还不能忘记'), updated: 1234 });
const capture = { text: '这是一条笔记？', mode: 1, topic: 'literature' };
const unexpected = () => { throw new Error('unexpected call'); };

test('capture text, topic and explicit note mode survive a cold start, isolated by account', async () => {
  const files = new Files();
  const a = new DraftBook(files, 'owner/a');
  const b = new DraftBook(files, 'ownera');
  await a.saveQuick({ ...capture, token: 'ignored' });
  const restored = await new DraftBook(files, 'owner/a').quick();
  assert.deepEqual(restored, capture);
  assert.equal(isQuestion(restored.text, restored.mode), false);
  assert.equal(await b.quick(), null);
  assert.equal([...files.store.keys()][0].includes('/'), false);
  assert.equal([...files.store.values()][0].includes('ignored'), false);
  await a.saveQuick({ ...capture, text: '' });
  assert.equal(await a.quick(), null);
});

test('pending writes cannot resurrect a cleared note on immediate logout and login', async () => {
  const files = new Files();
  const release = Promise.withResolvers();
  let writes = 0;
  const replace = files.replace.bind(files);
  files.replace = async (key, value) => {
    if (++writes === 1) await release.promise;
    await replace(key, value);
  };
  const book = new DraftBook(files, 'one');
  const old = book.saveQuick(capture);
  const removal = book.saveQuick({ ...capture, text: '' });
  const latest = new DraftBook(files, 'one').quick();
  release.resolve();
  await Promise.all([old, removal]);
  assert.equal(await latest, null);
  assert.equal(files.store.size, 0);
});

test('multiple local copies have distinct keys, no original ID or read-time credentials', async () => {
  const files = new Files();
  const a = new DraftBook(files, 'one');
  const b = new DraftBook(files, 'one@editor-a');
  await a.save('a', { ...draft(), id: 'original', url: 'temporary' });
  await a.save('b', draft(''));
  await b.save('a', draft('隔离'));
  files.store.set('inwit-draft-v1-one@editor-c.json.next', 'partial');
  assert.deepEqual(await a.list(), ['a', 'b']);
  assert.deepEqual(await b.list(), ['a']);
  assert.equal((await a.summary('b')).title, '未命名文档');
  assert.equal((await b.read('a')).title, '隔离');
  assert.doesNotMatch([...files.store.values()][0], /original|temporary/);
  await assert.rejects(a.read('../a'), /无效/);
  await a.remove('a');
  assert.deepEqual(await a.list(), ['b']);
  assert.deepEqual(await b.list(), ['a']);
});

test('malformed and misplaced files do not hydrate other accounts or break the remaining drafts', async () => {
  const files = new Files();
  const a = new DraftBook(files, 'a');
  const b = new DraftBook(files, 'b');
  await a.save('kept', draft());
  await b.save('bad', draft('私有'));
  await b.saveQuick(capture);
  for (const [key, data] of files.store) {
    if (key.includes('-b@')) files.store.set(key.replace('-b@', '-a@'), data);
  }
  await assert.rejects(a.quick(), /读取失败/);
  await assert.rejects(a.read('bad'), /信息不完整/);
  assert.equal((await a.summary('bad')).unreadable, true);
  files.store.set('inwit-draft-v1-a@editor-bad.json', '{');
  assert.equal((await a.summary('bad')).unreadable, true);
  assert.equal((await a.read('kept')).title, '复习笔记');
});

test('only one ArkWeb snapshot is requested for a checkpoint followed by autosave', async () => {
  const files = new Files();
  const book = new DraftBook(files, 'one');
  const journal = new EditorJournal(book, 'entry');
  const gate = Promise.withResolvers();
  journal.changed();
  const one = journal.snapshot('title', '', () => gate.promise, unexpected);
  const two = journal.snapshot('title', '', unexpected, unexpected);
  gate.resolve(body('版本一'));
  assert.deepEqual(await one, await two);
  assert.ok(journal.checkpointed());
  assert.deepEqual((await book.read('entry')).content, body('版本一'));
  await journal.clear();
  assert.equal(journal.checkpointed(), false);
  assert.deepEqual(await book.list(), []);
});

test('out-of-order editor snapshots never replace newer text or reopen a deleted draft', async () => {
  const files = new Files();
  const book = new DraftBook(files, 'one');
  const journal = new EditorJournal(book, 'entry');
  const old = Promise.withResolvers();
  const first = journal.snapshot('旧', 't', () => old.promise, unexpected);
  journal.changed();
  await journal.snapshot('新', 't', async () => body('第二个版本'), unexpected);
  old.resolve(body('过期的第一个版本'));
  await first;
  assert.deepEqual((await book.read('entry')).content, body('第二个版本'));
  const third = Promise.withResolvers();
  journal.changed();
  const later = journal.snapshot('晚到', 't', () => third.promise, unexpected);
  await journal.clear();
  third.resolve(body('过期的第三个版本'));
  await later;
  assert.deepEqual(await book.list(), []);
});

test('a local write error keeps the text available for upload; both disk and Web can retry', async () => {
  const files = new Files();
  const book = new DraftBook(files, 'one');
  const journal = new EditorJournal(book, 'entry');
  let warning = '';
  files.replace = async () => { throw new Error('disk full'); };
  const text = await journal.snapshot('title', '', async () => body('文字'), error => { warning = error.message; });
  assert.equal(warning, 'disk full');
  assert.equal(journal.checkpointed(), false);
  assert.deepEqual(text, body('文字'));
  delete files.replace;
  await assert.rejects(journal.snapshot('title', '', async () => { throw new Error('timeout'); }, unexpected), /timeout/);
  await journal.snapshot('title', '', async () => text, unexpected);
  assert.equal(journal.checkpointed(), true);
  journal.close();
  await assert.rejects(journal.snapshot('title', '', unexpected, unexpected), /关闭/);
});

test('recovering an editor draft does not write online until explicitly saved as a new document', async () => {
  const files = new Files();
  const calls = session(() => reply({ id: 'copy' }));
  const book = new DraftBook(files, 'a');
  await book.save('one', draft());
  const restored = await book.read('one');
  assert.equal(calls.length, 0);
  const copy = await saveDraft(blank(restored.topic), restored.title, restored.content, false);
  assert.equal(copy.id, 'copy');
  assert.deepEqual(calls.map(x => [x.method, x.path]), [['POST', '/api/documents']]);
  assert.equal(calls[0].data.topicId, 'climate');
  assert.deepEqual(calls[0].data.contentJson, restored.content);
});

test('capture request identity survives a restart for notes and questions, isolated between accounts', async () => {
  const files = new Files();
  const book = new DraftBook(files, 'owner');
  const calls = session(() => reply({ id: 'record' }));
  for (const mode of [1, 2]) {
    const requestId = 'ea4fd26a-07b5-4ea8-971f-218ee80d613' + mode;
    await book.saveQuick({ ...capture, mode, requestId });
    assert.equal(await new DraftBook(files, 'other').quick(), null);
    const restored = await new DraftBook(files, 'owner').quick();
    await sendCapture(restored.text, restored.topic, restored.mode, restored.requestId);
    assert.equal(calls.at(-1).data.requestId, requestId);
    assert.equal(calls.at(-1).data.topicId, capture.topic);
    assert.equal(Boolean(calls.at(-1).data.question), mode === 2);
  }
  await book.saveQuick({ ...capture, requestId: 'not-a-uuid' });
  assert.deepEqual(await book.quick(), capture);
});

test('recover a pending copy under the same request ID, then discard that ID for later edits', async () => {
  const files = new Files();
  const book = new DraftBook(files, 'owner');
  const journal = new EditorJournal(book, 'journal');
  const first = 'a601a73c-794b-43cd-97c6-9d6b0be4f2e5';
  const copy = '40abb4cc-dbb2-48e9-a570-c099d896315a';
  const checkpoint = id => journal.snapshot('正文', 'study', async () => body('刚写下'), unexpected, id);
  await checkpoint(first);
  assert.equal((await book.read('journal')).requestId, first);
  await checkpoint(copy);
  const pending = await new DraftBook(files, 'owner').read('journal');
  assert.equal(pending.requestId, copy);
  const calls = session(({ data }) => reply({ ...data, id: 'confirmed' }));
  await saveDraft(blank(pending.topic), pending.title, pending.content, false, pending.requestId);
  assert.equal(calls[0].data.requestId, copy);
  await journal.clear();
  journal.changed();
  await checkpoint();
  assert.equal((await book.read('journal')).requestId, undefined);
  assert.equal((await book.list()).length, 1);
});
