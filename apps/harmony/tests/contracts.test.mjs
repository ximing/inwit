import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as api from '../build/tests/generated/api.js';
import { ApiError, request, sessionFence, setSession } from '../build/tests/core/Client.js';
import { reply, session } from './fixture.mjs';

const native = 'entry/src/main/ets';
const mobile = '../mobile/src';
const read = path => readFileSync(path, 'utf8');
function sources(root, extension) {
  return readdirSync(root, { recursive: true }).filter(file => extension.test(file) &&
    !/(^|\/)(api|generated|__tests__|__mocks__)\//.test(file) && !file.includes('.test.'))
    .map(file => read(join(root, file))).join('\n');
}

test('generate every Expo endpoint and consume the ones used by its screens', () => {
  const functions = readdirSync(mobile + '/api').filter(name => name.endsWith('.ts') &&
    name !== 'client.ts' && !name.endsWith('.test.ts')).flatMap(name => {
    const code = read(mobile + '/api/' + name);
    return Array.from(code.matchAll(/export (?:async )?function (\w+)\(/g), match => match[1]);
  });
  assert.deepEqual(Object.keys(api).sort(), functions.sort());
  const expo = sources(mobile, /\.tsx?$/);
  const harmony = sources(native, /\.e?ts$/);
  for (const name of functions) {
    const call = new RegExp('\\b' + name + '\\b');
    if (call.test(expo)) assert.match(harmony, call, 'Missing Expo API usage: ' + name);
  }
});

test('each Expo phone route has a native entry and every pushed detail has a matching destination', () => {
  const routed = sources(native, /\.ets$/);
  const index = read(native + '/pages/Index.ets');
  const routes = { 'chat': 'ChatPage', 'search': 'SearchPage', 'login': 'Login', 'review/session': 'Session',
    'topics/[id]': 'TopicPage', 'docs/[id]': 'Reader', '(tabs)/index': 'Today', '(tabs)/docs': 'Documents',
    '(tabs)/topics': 'Topics', '(tabs)/review': 'Review', '(tabs)/jobs': 'Jobs', '(tabs)/me': 'Me',
    'me/memory': 'MemoryPage', 'me/appearance': 'AppearancePage', 'me/ocr': 'OcrPage', 'me/profile': 'ProfilePage',
    'me/models': 'ModelsPage', 'me/tokens': 'TokensPage', 'me/archive': 'ArchivePage' };
  const expo = readdirSync('../mobile/app', { recursive: true }).filter(f => f.endsWith('.tsx') && !f.endsWith('_layout.tsx'))
    .map(f => f.replace(/\.tsx$/, '')).sort();
  assert.deepEqual(Object.keys(routes).sort(), expo);
  for (const name of Object.values(routes)) assert.ok(index.includes(name + '('), name);
  const destinations = new Set([...index.matchAll(/frame.kind === '(\w+)'/g)].map(m => m[1]));
  const pushes = new Set([...routed.matchAll(/app\.open\('(\w+)'/g)].map(m => m[1]));
  assert.deepEqual(pushes, destinations);
});

test('launch and root background use themed paper through both system bars without extending into the keyboard', () => {
  const { mainElement, abilities } = JSON.parse(read('entry/src/main/module.json5')).module;
  assert.equal(abilities.find(ability => ability.name === mainElement).startWindowBackground, '$color:paper');
  assert.match(read(native + '/ui/Elements.ets'), /PAPER\s*=\s*\$r\('app\.color\.paper'\)/);
  const root = read(native + '/pages/Index.ets').split('build() {').at(-1);
  assert.match(root, /\.backgroundColor\(PAPER\)/);
  const area = root.match(/\.expandSafeArea\(([^)]+)\)/)?.[1] ?? '';
  assert.match(area, /SafeAreaType\.SYSTEM/);
  assert.match(area, /SafeAreaEdge\.TOP/);
  assert.match(area, /SafeAreaEdge\.BOTTOM/);
  assert.doesNotMatch(area, /SafeAreaType\.KEYBOARD/);
});

test('application has Internet permission only and embeds local self-contained viewers', () => {
  const module = JSON.parse(read('entry/src/main/module.json5')).module;
  assert.deepEqual(module.requestPermissions.map(p => p.name), ['ohos.permission.INTERNET']);
  for (const name of ['doc-engine', 'pdf-viewer']) {
    const html = read('entry/src/main/resources/rawfile/' + name + '.html');
    assert.ok(html.includes('Content-Security-Policy') && html.includes("frame-src 'none'"));
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=\s*["']https?:/i);
    assert.doesNotMatch(html, /iwt_[A-Za-z0-9_-]{40,}|INWIT_TOKEN|cdnjs\.cloudflare|cdn\.jsdelivr/);
  }
});

test('credentials stay on Inwit requests and anonymous login errors do not expire a session', async () => {
  let expired = 0;
  const calls = session(({ path }) => path.includes('login')
    ? reply({ error: { code: 'INVALID_LOGIN', message: '请检查邮箱和密码' } }, 401) : reply({ id: 'one' }),
    () => expired++);
  await assert.rejects(api.loginUser({ email: 'user@example.org', password: 'invalid-password' }),
    e => e instanceof ApiError && e.status === 401 && e.message === '请检查邮箱和密码');
  assert.equal(calls[0].token, '');
  assert.equal((await api.getMe()).id, 'one');
  assert.equal(calls[1].token, 'fixture-session');
  await assert.rejects(request('https://other.example.org/api/'), /无效/);
  assert.equal(calls.length, 2);
  assert.equal(expired, 0);
});

test('bearer login persists access token for PAT provisioning and handles empty 204 responses', async () => {
  const calls = session(({ path }) => path.endsWith('login') ? reply({ tokens: { accessToken: 'fixture-jwt' } }) :
    reply(undefined, 204));
  await api.loginUser({ email: 'user@example.org', password: 'fixture-password' });
  assert.equal(await api.deleteAccessToken('fixture-id'), undefined);
  assert.equal(calls[1].token, 'fixture-jwt');
  assert.equal(calls[1].method, 'DELETE');
});

test('401 expires once, then rejects stale traffic before it reaches the network', async () => {
  let expired = 0;
  const calls = session(() => reply({}, 401), () => expired++);
  const ensure = sessionFence();
  await assert.rejects(api.getMe(), ApiError);
  await assert.rejects(api.getMe(), /重新登录/);
  assert.throws(ensure, /切换/);
  assert.equal(expired, 1);
  assert.equal(calls.length, 1);
});

test('a previous account cannot apply replies or expire a new account', async () => {
  let finish;
  let expired = 0;
  session(() => new Promise(resolve => { finish = resolve; }), () => expired++);
  const inflight = api.getMe();
  setSession('next-session');
  finish(reply({}, 401));
  await assert.rejects(inflight, /切换/);
  assert.equal(expired, 0);
});

test('reject a server HTML fallback and expose useful HTTP status on failure', async () => {
  session(() => ({ status: 200, body: '<html>...</html>' }));
  await assert.rejects(api.getMe(), /内容异常/);
  session(() => ({ status: 502, body: 'offline' }));
  await assert.rejects(api.getMe(), error => error.code === 'HTTP_502');
});
