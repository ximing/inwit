import assert from 'node:assert/strict';
import test from 'node:test';
import { reply, session } from './fixture.mjs';
import { setSession } from '../build/tests/core/Client.js';
import { affected } from '../build/tests/core/Sync.js';
import { topicRows, TopicViewport } from '../build/tests/core/Topics.js';

const rows = topicRows(Array.from({ length: 100 }, (_, i) => ({ id: 't' + i })),
  [{ topicId: 't1', reviews7d: 4, retention7d: 0 }]);
const flush = () => new Promise(resolve => setImmediate(resolve));
const summary = path => path.includes('/map/summary') ? reply({ masteryPct: 62.4, cardCount: 8 }) : reply({ total: 10 });

test('100 topics, six visible rows and one prefetched need 14 detail calls, not 200', async () => {
  const calls = session(({ path }) => summary(path));
  const updated = new Map();
  const list = new TopicViewport(rows, (i, row) => updated.set(i, row));
  list.show(0, 5);
  list.show(0, 5);
  await flush();
  assert.equal(calls.length, 14);
  assert.equal(updated.size, 7);
  assert.equal(updated.get(1).mastery, 62);
  assert.match(updated.get(1).detail, /10 篇文档.*8 张卡片.*想起率 0%/);
  list.show(3, 8);
  await flush();
  list.show(0, 5);
  await flush();
  assert.equal(calls.length, 20);
  assert.equal(new Set(calls.map(call => call.path)).size, 20);
  list.dispose();
});

test('a scroll jump replaces queued rows, with at most three simultaneous pairs', async () => {
  const gate = Promise.withResolvers();
  const calls = session(async ({ path }) => { await gate.promise; return summary(path); });
  const updated = [];
  const list = new TopicViewport(rows, i => updated.push(i));
  list.show(0, 11);
  assert.equal(calls.length, 6);
  list.show(90, 95);
  list.show(97, 99);
  assert.equal(calls.length, 6);
  gate.resolve();
  await flush();
  assert.deepEqual(updated.sort((a, b) => a - b), [0, 1, 2, 97, 98, 99]);
  assert.equal(calls.length, 12);
  list.dispose();
});

test('background, refresh and account changes prevent late updates and new detail calls', async () => {
  for (const action of ['dispose', 'switch']) {
    const gate = Promise.withResolvers();
    const calls = session(async ({ path }) => { await gate.promise; return summary(path); });
    const updated = [];
    const list = new TopicViewport(rows, i => updated.push(i));
    list.show(0, 9);
    if (action === 'switch') setSession('next-account');
    else list.dispose();
    gate.resolve();
    await flush();
    list.show(30, 39);
    assert.deepEqual(updated, []);
    assert.equal(calls.length, 6);
  }
});

test('optional topic summary errors preserve document counts and review history', async () => {
  session(({ path }) => path.endsWith('summary') ? reply({}, 502) : summary(path));
  const updated = new Map();
  const list = new TopicViewport(rows, (i, row) => updated.set(i, row));
  list.show(0, 5);
  await flush();
  assert.equal(updated.size, 7);
  assert.equal(updated.get(1).mastery, -1);
  assert.match(updated.get(1).detail, /10 篇文档.*近 7 天复习 4 次/);
  assert.ok(affected(3, '', '', false, [{ scope: 'document', resourceId: 'one' }]).home);
});
