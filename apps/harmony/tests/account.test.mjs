import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticate } from '../build/tests/core/Account.js';
import { beginOidc, request } from '../build/tests/core/Client.js';
import { reply, session } from './fixture.mjs';

const personal = 'iwt_' + 'a'.repeat(43);
const user = { id: 'synthetic-user' };
const token = { id: 'fixture-id', name: 'inwit-harmony' };
function transport({ exists = true, mismatch = false } = {}) {
  return session(({ path, method, token: auth }) => {
    if (path === '/api/auth/me') return reply(mismatch && auth === personal ? { id: 'another-user' } : user);
    if (path === '/api/auth/login' || path === '/api/auth/register') return reply({ user, tokens: { accessToken: 'login-jwt' } });
    if (path === '/api/me/access-tokens' && method === 'GET') return reply(exists ? [token] : []);
    if (path === '/api/me/access-tokens' && method === 'POST') return reply(token, 201);
    if (path === '/api/me/access-tokens/fixture-id/reveal') return reply({ token: personal });
    throw new Error('Unexpected auth request');
  });
}

test('password flow reuses the named token and stores only the verified server response', async () => {
  const calls = transport();
  const saved = [];
  const result = await authenticate('login', ' user@example.org ', '  with spaces ', async value => { saved.push(value); });
  assert.deepEqual(result, user);
  assert.deepEqual(saved, [personal]);
  assert.deepEqual(calls[0].data, { email: 'user@example.org', password: '  with spaces ' });
  assert.deepEqual(calls.map(c => c.token), ['', 'login-jwt', 'login-jwt', personal]);
  assert.deepEqual(calls.map(c => c.cookie), ['', '', '', '']);
});

test('registration provisions only when the device entry is missing', async () => {
  const calls = transport({ exists: false });
  await authenticate('register', 'user@example.org', 'example-only', async () => {});
  assert.equal(calls[0].path, '/api/auth/register');
  assert.deepEqual(calls[2].data, { name: 'inwit-harmony' });
  assert.equal(calls[2].method, 'POST');
});

test('SSO uses only the short-lived Inwit cookie on a bounded set of endpoints', async () => {
  const calls = transport();
  beginOidc('inwit_at=fixture');
  await assert.rejects(request('/api/documents'), /重新登录/);
  assert.equal(calls.length, 0);
  await authenticate('oidc', '', 'a=one; inwit_rt=ignore; inwit_at=fixture; b=three', async () => {});
  assert.deepEqual(calls.map(c => c.cookie), ['inwit_at=fixture', 'inwit_at=fixture', 'inwit_at=fixture', '']);
  assert.deepEqual(calls.map(c => c.token), ['', '', '', personal]);
  assert.throws(() => beginOidc('inwit_rt=ignore'), /未完成/);
});

test('manual PAT login creates nothing and rejects unsupported values before the network', async () => {
  const calls = transport();
  await assert.rejects(authenticate('token', '', 'bad', async () => {}), /有效/);
  await authenticate('token', '', ' ' + personal + '\n', async () => {});
  assert.deepEqual(calls.map(c => c.path), ['/api/auth/me']);
});

test('mismatched account or failed secure storage leaves no usable session', async () => {
  transport({ mismatch: true });
  let persisted = false;
  await assert.rejects(authenticate('login', 'user@example.org', 'example-only', async () => { persisted = true; }), /验证/);
  assert.equal(persisted, false);
  await assert.rejects(request('/api/auth/me'), /重新登录/);
  transport();
  await assert.rejects(authenticate('token', '', personal, async () => { throw new Error('locked'); }), /locked/);
  await assert.rejects(request('/api/auth/me'), /重新登录/);
});
