import test from 'node:test';
import assert from 'node:assert/strict';
import { Sync, affected } from '../build/tests/core/Sync.js';
import { reply, session } from './fixture.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const change = (id, scope = 'document', resourceId = 'one', op = 'upsert') => ({ id, scope, resourceId, op, at: '2026-12-29T04:00:00Z' });
const page = (cursor, changes = [], more = false, reset = false) => reply({ cursor, changes, more, reset });

function monitor(t, action) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const updates = [];
  const calls = session(action);
  const sync = new Sync((reset, changes) => updates.push({ reset, changes }));
  sync.watch('one', true);
  t.after(() => sync.watch('', false));
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  return { calls, updates, sync, advance };
}

test('refresh only visible content, never replace an active review queue or edit form', () => {
  assert.equal(affected(1, '', '', false, [change('2')]).home, true);
  assert.equal(affected(4, '', '', false, [change('2')]).home, false);
  assert.equal(affected(1, 'reader', 'two', false, [change('2')]).detail, false);
  assert.equal(affected(1, 'reader', 'one', false, [change('2')]).detail, true);
  assert.equal(affected(3, 'topic', 'one', false, [change('3', 'map')]).detail, true);
  assert.deepEqual(affected(2, 'session', '', false, [change('4', 'review')]),
    { home: false, detail: false, badge: true, topics: false });
  for (const key of ['topicEdit', 'session', 'profile', 'card', 'chat', 'import']) {
    assert.equal(affected(0, key, '', true, []).detail, false);
  }
});

test('coalesce changes across pages by string cursor without rounding, preserve a final deletion', async t => {
  const pages = [page('9007199254740992'), page('9007199254740993', [change('9007199254740993')], true),
    page('9007199254740994', [change('9007199254740994', 'document', 'one', 'delete')])];
  const { calls, updates, advance } = monitor(t, () => pages.shift());
  await tick();
  await advance(2000);
  assert.deepEqual(calls.map(c => c.path), ['/api/sync', '/api/sync?since=9007199254740992', '/api/sync?since=9007199254740993']);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].changes, [change('9007199254740994', 'document', 'one', 'delete')]);
});

test('pause mid-burst rolls back the unconsumed cursor, logout drops it entirely', async t => {
  let finish;
  const pages = [page('20'), page('21', [change('21')], true), new Promise(resolve => { finish = resolve; }),
    page('22', [change('22')]), page('300')];
  const { sync, calls, updates, advance } = monitor(t, () => pages.shift());
  await tick();
  await advance(2000);
  sync.watch('one', false);
  finish(page('22', [change('22')]));
  await tick();
  await advance(60000);
  assert.equal(calls.length, 3);
  assert.equal(updates.length, 0);
  sync.watch('one', true);
  await tick();
  assert.equal(calls.at(-1).path, '/api/sync?since=20');
  assert.equal(updates.length, 1);
  sync.watch('', true);
  sync.watch('two', true);
  await tick();
  assert.equal(calls.at(-1).path, '/api/sync');
});

test('malformed replies back off, 404 probes at 30s, recovery refreshes missed state', async t => {
  const pages = [page('bad'), reply({}, 404), page('1'), page('8', [], false, true)];
  const { calls, updates, advance } = monitor(t, () => pages.shift());
  await tick();
  await advance(3999);
  assert.equal(calls.length, 1);
  await advance(1);
  await advance(29999);
  assert.equal(calls.length, 2);
  await advance(1);
  assert.deepEqual(updates, [{ reset: true, changes: [] }]);
  await advance(2000);
  assert.equal(calls[3].path, '/api/sync?since=1');
  assert.equal(updates[1].reset, true);
});

test('bound each foreground burst to five pages and stop on unauthorized', async t => {
  let n = 0;
  const { calls, advance } = monitor(t, () => ++n > 5 ? reply({}, 401) : page(String(n), [], true));
  await tick();
  assert.equal(calls.length, 5);
  await advance(2000);
  await advance(90000);
  assert.equal(calls.length, 6);
});
