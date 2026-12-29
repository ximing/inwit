// Run only against the packaged, local viewers in a disposable Chrome profile.
// Mimic ArkWeb's postMessage bridge. No login, debug port or external document.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';

import { article, reading } from '../tests/article.mjs';
import { sample } from '../tests/sample.mjs';

const tmp = mkdtempSync(resolve(tmpdir(), 'inwit-viewers-'));
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless', '--disable-background-networking', '--no-first-run', '--disable-sync', '--remote-debugging-pipe',
    '--no-default-browser-check', '--user-data-dir=' + tmp, '--window-size=390,780', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let next = 0;
let output = '';
const calls = new Map();
chrome.stdio[4].setEncoding('utf8').on('data', data => {
  const messages = (output + data).split('\0');
  output = messages.pop();
  for (const line of messages) {
    const msg = JSON.parse(line);
    if (msg.id) calls.get(msg.id)?.(msg);
    if (msg.method === 'Runtime.exceptionThrown') console.error(msg.params.exceptionDetails.text);
  }
});
function call(method, params = {}, sessionId) {
  return new Promise((accept, fail) => {
    const id = ++next;
    const timer = setTimeout(() => fail(new Error('Timeout ' + method)), 12000);
    calls.set(id, msg => {
      clearTimeout(timer);
      calls.delete(id);
      if (msg.error) fail(new Error(msg.error.message));
      else accept(msg.result);
    });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

try {
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => call(method, params, sessionId);
  await page('Runtime.enable');
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.events=[]; window.ReactNativeWebView={postMessage:s=>events.push(JSON.parse(s))};' });
  const run = async expression => {
    const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'viewer script failed');
    return r.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await run(expression)) return;
      await wait(100);
    }
    throw new Error(expression + ': ' + JSON.stringify(await run('window.events?.slice(-3)')));
  };
  const load = async name => {
    const path = resolve(import.meta.dirname, '../entry/src/main/resources/rawfile', name + '.html');
    await page('Page.navigate', { url: pathToFileURL(path).href });
    await until('location.href.includes("' + name + '.html") && window.events?.some(e=>e.type==="ready")');
  };
  await load('doc-engine');
  const cmd = (type, payload) => run('window.__docEngine.dispatch(' + JSON.stringify({ v: 1, type, payload }) + ')');
  const text = '间隔练习 · A "quote" </script> Γ';
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
  await cmd('init', { theme: 'light', platform: 'android' });
  await cmd('setContent', { doc });
  await cmd('setEditable', { editable: true });
  await cmd('getDoc', { requestId: 'reader-test' });
  await until('events.some(e=>e.type==="docJson")');
  const result = await run('events.find(e=>e.type==="docJson").payload');
  assert.equal(result.requestId, 'reader-test');
  assert.equal(result.doc.content[0].content[0].text, text);
  await run('document.querySelector(".ProseMirror").focus()');
  await page('Input.insertText', { text: '输入' });
  await until('events.some(e=>e.type==="docChanged")');
  await cmd('format', { name: 'undo' });
  await cmd('getDoc', { requestId: 'undo-test' });
  await until('events.some(e=>e.payload?.requestId==="undo-test")');
  assert.equal(await run('events.find(e=>e.payload?.requestId==="undo-test").payload.doc.content[0].content[0].text'), text);
  console.log('Editor ready, round trip, native input, change notification, undo OK');
  const second = '这是一篇有划线和卡片的新文档。';
  await cmd('setEditable', { editable: false });
  await cmd('setContent', { doc: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: second }] },
  ] } });
  await cmd('setEntities', { cards: [{ id: 'card-1', anchorText: '卡片' }],
    annotations: [{ id: 'note-1', quote: '划线', kind: 'text' }] });
  await cmd('setEditable', { editable: true });
  for (const [kind, id] of [['annotation', 'note-1'], ['card', 'card-1']]) {
    await cmd('setActiveEntity', { kind, id });
    await cmd('focusCard', { cardId: id });
    const target = kind === 'card' ? '卡片' : '划线';
    assert.ok(await run('Array.from(document.querySelectorAll(".is-flash"), e=>e.textContent)' +
      '.includes(' + JSON.stringify(target) + ')'));
  }
  await cmd('format', { name: 'undo' });
  await cmd('getDoc', { requestId: 'anchors' });
  await until('events.some(e=>e.payload?.requestId==="anchors")');
  const parts = await run('events.find(e=>e.payload?.requestId==="anchors").payload.doc.content[0].content');
  assert.equal(parts.map(node => node.text).join(''), second);
  assert.ok(parts.some(node => node.marks?.some(mark => mark.attrs?.annotationId === 'note-1')));
  assert.ok(parts.some(node => node.marks?.some(mark => mark.attrs?.cardIds?.includes('card-1'))));
  await cmd('format', { name: 'redo' });
  assert.equal(await run('document.querySelector(".ProseMirror").textContent'), second);
  console.log('New document and repaired card/annotation anchors survive undo, both focus targets OK');
  await load('doc-engine');
  const viewport = (width, height, scale = 1) => page('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: scale, mobile: true,
  });
  await cmd('init', { theme: 'light', platform: 'harmony' });
  await cmd('setContent', { doc: article });
  await cmd('setEntities', { cards: [{ id: 'c1', anchorText: '熟悉感' }],
    annotations: [{ id: 'n1', kind: 'text', quote: '把复习分散到几天里' }] });
  await cmd('setReading', reading);
  await cmd('setEditable', { editable: false });
  await until('document.querySelectorAll("#reading-outline button").length===3');
  const checkPaper = async () => {
    const colors = await run('[document.documentElement, document.body, document.querySelector(".reading .paper")]' +
      '.map(node => getComputedStyle(node).backgroundColor)');
    assert.deepEqual(colors, Array(3).fill('rgba(0, 0, 0, 0)'));
  };
  await checkPaper();
  if (process.env.INWIT_READER_PREVIEWS) {
    // DevEco Previewer has no Web component. Supply only its content area from
    // the packaged engine, at the real ArkUI layout size, in a temporary copy.
    // Stand in for the ArkUI paper behind the transparent article in Chrome.
    await run('document.documentElement.style.backgroundColor="var(--bg)"');
    const shots = JSON.parse(process.env.INWIT_READER_PREVIEWS);
    for (const shot of shots) {
      await viewport(shot.width, shot.height, 2);
      await cmd('setTheme', { theme: shot.theme });
      if (shot.outline) await cmd('readFrom', { target: 'outline' });
      await run('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
      const image = await page('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(shot.path, Buffer.from(image.data, 'base64'));
    }
    await run('document.documentElement.style.removeProperty("background-color")');
    await cmd('setTheme', { theme: 'light' });
    await cmd('readFrom', { target: 'start' });
  }
  for (const width of [320, 390, 820, 980]) {
    await viewport(width, 720);
    const box = await run('({height:document.querySelector(".engine-main").clientHeight,' +
      'width:document.querySelector(".ProseMirror").clientWidth, outer:document.documentElement.scrollWidth})');
    assert.equal(box.height, 720);
    assert.equal(box.outer, width);
    assert.ok(box.width >= Math.min(width * .89, 640));
    assert.ok(box.width <= 640);
    console.log('Article', width, '× 720, text width', box.width, 'scroll height', box.height);
  }
  await viewport(390, 720);
  await cmd('readFrom', { target: 'outline' });
  assert.ok(await run('!document.querySelector("#reading-outline").hidden'));
  await run('document.querySelectorAll("#reading-outline button")[1].click()');
  await until('document.querySelector(".engine-main").scrollTop>100');
  assert.ok(await run('document.querySelector("#reading-outline").hidden'));
  await until('parseFloat(document.querySelector(".reading-progress").style.transform.slice(7))>0');
  await until('events.some(e=>e.type==="readingPosition" && e.payload.fraction>0)');
  const progress = await run('events.filter(e=>e.type==="readingPosition").at(-1).payload.fraction');
  assert.ok(progress > 0 && progress <= 1);
  await cmd('readFrom', { target: 'start' });
  assert.equal(await run('document.querySelector(".engine-main").scrollTop'), 0);
  await cmd('readFrom', { target: 'position', fraction: progress });
  const restored = await run('(()=>{const root=document.querySelector(".engine-main");' +
    'return root.scrollTop/(root.scrollHeight-root.clientHeight)})()');
  assert.ok(Math.abs(progress - restored) < 0.01);
  await cmd('setReading', { ...reading, size: 20, roomy: true, title: '<b>正文标题</b>' });
  assert.equal(await run('document.querySelector(".reading-header h1").textContent'), '<b>正文标题</b>');
  assert.equal(await run('getComputedStyle(document.querySelector(".ProseMirror")).lineHeight'), '41px');
  assert.ok(await run('document.querySelector(".engine-main").scrollTop>100'));
  const readingOffset = await run('document.querySelector(".engine-main").scrollTop');
  await cmd('setTheme', { theme: 'dark' });
  assert.equal(await run('document.documentElement.dataset.theme'), 'dark');
  await checkPaper();
  assert.equal(await run('document.querySelector(".engine-main").scrollTop'), readingOffset);
  await cmd('setEditable', { editable: true });
  await until('document.querySelector(".reading-header").hidden');
  await wait(100);
  assert.ok(Math.abs(await run('document.querySelector(".engine-main").scrollTop') - readingOffset) < 160);
  await cmd('getDoc', { requestId: 'presentation' });
  await until('events.some(e=>e.payload?.requestId==="presentation")');
  const stored = await run('events.find(e=>e.payload?.requestId==="presentation").payload.doc');
  assert.doesNotMatch(JSON.stringify(stored), /正文标题|认知科学|2026年12月29日/);
  assert.equal(stored.content.length, article.content.length);
  await cmd('setEditable', { editable: false });
  await cmd('readFrom', { target: 'start' });
  assert.equal(await run('document.querySelector(".engine-main").scrollTop'), 0);
  await cmd('setContent', { doc: { type: 'doc', content: [article.content[1]] } });
  await cmd('setReading', { ...reading, title: '为什么要隔一段时间' });
  assert.ok(await run('document.querySelector(".reading-header h1").hidden'));
  assert.equal(await run('document.querySelectorAll("#reading-outline button").length'), 1);
  await cmd('setContent', { doc });
  await cmd('setReading', reading);
  assert.ok(await run('document.querySelector(".reading-info button").hidden'));
  console.log('Article fills viewport, outline jump, reading position, typography, title isolation and dark mode OK');
  await page('Emulation.clearDeviceMetricsOverride');
  await load('pdf-viewer');
  await run('window.__pdfViewer.open(' + JSON.stringify(sample()) + ')');
  await until('events.some(e=>e.type==="loaded" && e.pageCount===2)');
  await until('document.body.innerText.includes("Inwit sample") || document.body.textContent.includes("Inwit sample")');
  await run('window.__pdfViewer.paint([{id:"highlight",kind:"highlight",pageIndex:0,quads:[[0.1,0.1,0.4,0.2]]}])');
  await until('document.querySelector(".mark.highlight")!==null');
  await run('window.__pdfViewer.goToPage(1)');
  await until('events.some(e=>e.type==="page" && e.pageIndex===1)');
  await run('window.__pdfViewer.setTheme("dark")');
  assert.equal(await run('document.documentElement.dataset.theme'), 'dark');
  console.log('PDF ready, two pages, text layer, highlight, page navigation and dark mode OK');
} finally {
  if (chrome.exitCode === null) {
    const closed = once(chrome, 'exit');
    chrome.kill('SIGTERM');
    await closed;
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
