import assert from 'node:assert/strict';
import test from 'node:test';
import { reply, session } from './fixture.mjs';
import { setSession } from '../build/tests/core/Client.js';
import { documentWindow, unique } from '../build/tests/core/Library.js';

const active = () => true;
const source = Array.from({ length: 157 }, (_, i) => ({ id: String(i + 1), title: '原始标题' }));

function respond(path, docs = source) {
  const params = new URLSearchParams(path.split('?')[1]);
  const offset = Number(params.get('offset'));
  const limit = Number(params.get('limit'));
  assert.ok(limit > 0 && limit <= 100);
  return reply({ limit, offset, total: docs.length, items: docs.slice(offset, offset + limit) });
}

test('refreshing a deep filtered library includes edits and deletions after the first 100', async () => {
  const revised = source.slice(1);
  revised[124] = { ...revised[124], title: '更新后的第 125 篇' };
  const calls = session(({ path }) => respond(path, revised));
  const page = await documentWindow('a&b', 2, 125, false, active);
  assert.equal(page.next, 125);
  assert.equal(page.total, 156);
  assert.equal(page.items[0].id, '2');
  assert.equal(page.items.at(-1).title, '更新后的第 125 篇');
  assert.deepEqual(calls.map(x => x.path), [
    '/api/documents?topicId=a%26b&status=digested&limit=100&offset=0',
    '/api/documents?topicId=a%26b&status=digested&limit=25&offset=100',
  ]);
  const more = await documentWindow('a&b', 2, page.next, true, active);
  assert.equal(more.next, 150);
  assert.equal(more.items[0].id, '127');
});

test('shrunken and empty libraries terminate pagination without requesting phantom pages', async () => {
  const calls = session(({ path }) => respond(path, source.slice(0, 102)));
  const page = await documentWindow('', 0, 500, false, active);
  assert.equal(page.next, 102);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/api/documents?limit=2&offset=100');
  session(() => reply({ items: [], total: 99 }));
  assert.deepEqual(await documentWindow('', 0, 25, false, active), { items: [], next: 0, total: 0 });
});

test('cross-page duplicates do not affect the next server offset', async () => {
  const calls = session(({ path }) => respond(path, path.includes('offset=100') ?
    [{ id: 'insert' }, ...source] : source));
  const result = await documentWindow('', 0, 125, false, active);
  assert.equal(result.next, 125);
  assert.equal(result.items.length, 124);
  const more = await documentWindow('', 0, result.next, true, active);
  assert.match(calls.at(-1).path, /offset=125$/);
  assert.equal(unique(result.items, more.items).length, 149);
});

test('view invalidation and session changes stop a deep refresh before the next request', async () => {
  let visible = true;
  const calls = session(({ path }) => { visible = false; return respond(path); });
  assert.equal(await documentWindow('', 0, 125, false, () => visible), null);
  assert.equal(calls.length, 1);
  const other = session(({ path }) => { setSession('another'); return respond(path); });
  await assert.rejects(documentWindow('', 0, 125, false, active), /切换/);
  assert.equal(other.length, 1);
});

test('an error on a later page rejects the entire result and a subsequent retry is complete', async () => {
  let fail = true;
  session(({ path }) => path.includes('offset=100') && fail ? reply({}, 503) : respond(path));
  await assert.rejects(documentWindow('', 0, 150, false, active), /503/);
  fail = false;
  const page = await documentWindow('', 0, 150, false, active);
  assert.equal(page.items.length, 150);
  assert.equal(page.items.at(-1).id, '150');
});
