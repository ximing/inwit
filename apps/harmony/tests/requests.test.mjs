import test from 'node:test';
import assert from 'node:assert/strict';
import { session, reply } from './fixture.mjs';
import { invalidateReads, RecentView, request, setSession } from '../build/tests/core/Client.js';
import { loadHome, homeBusy } from '../build/tests/core/Feed.js';

const today = '/api/review/today?reviewProtocol=2';
const tick = () => new Promise(resolve => setImmediate(resolve));

test('overlapping badge, foreground and review reads share bytes but not mutable results', async () => {
  const calls = session(() => reply({ items: [{ id: 'one' }] }));
  const [badge, page] = await Promise.all([request(today), request(today)]);
  assert.equal(calls.length, 1);
  badge.items.pop();
  assert.equal(page.items.length, 1);
  await request(today);
  assert.equal(calls.length, 2, 'no response cache');
});

test('independent queries, editor checks, authentication and sync reads never share', async () => {
  const calls = session(() => reply({}));
  for (const path of ['/api/auth/me', '/api/documents/one', '/api/me/access-tokens', '/api/sync']) {
    await Promise.all([request(path), request(path)]);
  }
  await Promise.all([request('/api/documents?offset=0'), request('/api/documents?offset=25')]);
  assert.equal(calls.length, 10);
});

test('late responses cannot delete a replacement read after an update or a sync hint', async () => {
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers());
  let count = 0;
  const calls = session(async () => gates[count++].promise);
  const old = request(today);
  const write = request('/api/review/feedback', { method: 'POST', body: '{}' });
  const during = request(today);
  gates[1].resolve(reply({}));
  await write;
  const latest = request(today);
  gates[0].resolve(reply({ id: 'old' }));
  gates[2].resolve(reply({ id: 'during' }));
  await Promise.all([old, during]);
  const alsoLatest = request(today);
  gates[3].resolve(reply({ id: 'latest' }));
  assert.deepEqual(await Promise.all([latest, alsoLatest]), [{ id: 'latest' }, { id: 'latest' }]);
  assert.equal(calls.length, 4);
  const synced = session(() => reply({}));
  const pending = request(today);
  invalidateReads();
  await Promise.all([pending, request(today)]);
  assert.equal(synced.length, 2);
});

test('a failed shared GET can retry and an old account response cannot invalidate a new account', async () => {
  const gate = Promise.withResolvers();
  let invalidations = 0;
  const calls = session(async ({ token }) => {
    if (token === 'fixture-session') return gate.promise;
    if (calls.length === 2) throw new Error('timeout');
    return reply({ id: 'new' });
  }, () => invalidations++);
  const old = [request(today), request(today)];
  setSession('signed-in-again');
  const failed = await Promise.allSettled([request(today), request(today)]);
  assert.ok(failed.every(row => row.status === 'rejected' && /timeout/.test(row.reason.message)));
  gate.resolve(reply({}, 401));
  const stale = await Promise.allSettled(old);
  assert.ok(stale.every(row => row.status === 'rejected' && /切换/.test(row.reason.message)));
  assert.equal(invalidations, 0);
  assert.deepEqual(await request(today), { id: 'new' });
  assert.equal(calls.length, 3);
});

test('a slow report does not block recent notes or the due badge, and work polling uses two reads', async () => {
  const waiting = Promise.withResolvers();
  let busy = true;
  const calls = session(({ path }) => {
    if (path === '/api/reports/latest') return waiting.promise;
    if (path.startsWith('/api/documents?')) return reply({ items: [{ id: 'd' }], total: 42 });
    if (path.startsWith('/api/jobs?')) return reply({ items: [{ status: busy ? 'running' : 'done' }] });
    if (path === today) return reply({ total: 7, reviewedToday: 0 });
    return reply({}, 503);
  });
  const frames = [];
  const badge = request(today);
  const home = loadHome(null, false, (data, ready, review) => frames.push({ data, ready, review }));
  await tick();
  assert.equal((await badge).total, 7);
  assert.ok(frames.some(x => x.ready && x.data.total === 42));
  assert.ok(frames.some(x => x.review && x.data.today.total === 7));
  const early = frames.at(-1).data;
  assert.equal(early.report, null);
  waiting.resolve(reply({ report: { title: '本周' } }));
  const first = await home;
  assert.equal(calls.length, 7, 'one of the eight foreground calls is shared');
  assert.equal(early.report, null, 'older frames stay immutable');
  assert.equal(first.report.title, '本周');
  assert.ok(homeBusy(first));
  busy = false;
  const finished = await loadHome(first, true);
  assert.equal(calls.length, 9);
  assert.equal(homeBusy(finished), false);
  assert.equal(finished.report.title, '本周');
  assert.equal(finished.today.total, 7);
});

test('rapid tab switches reuse only the current successful list and never delay explicit invalidation', async () => {
  const calls = session(() => reply({}));
  const view = new RecentView();
  assert.equal(view.remaining(1), 0);
  const ready = view.begin(1);
  assert.equal(view.remaining(1), 0);
  ready();
  assert.ok(view.remaining(1) > 0);
  assert.equal(view.remaining(1, Date.now() + 5000), 0);
  assert.equal(view.remaining(1, 0), 0);
  assert.equal(view.remaining(2), 0);
  await request('/api/documents/doc', { method: 'PUT' });
  assert.equal(view.remaining(1), 0);
  assert.equal(calls.length, 1);
  const trailing = view.begin(2);
  invalidateReads();
  trailing();
  assert.equal(view.remaining(2), 0);
  view.begin(2)();
  view.clear();
  assert.equal(view.remaining(2), 0);
  view.begin(2)();
  setSession('different-account');
  assert.equal(view.remaining(2), 0);
});
