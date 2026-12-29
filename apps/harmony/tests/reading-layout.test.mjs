import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Ui } from '../build/tests/core/Layout.js';
import { rowFace, rowMeta, rowStatus } from '../build/tests/core/Library.js';
import { decodeMessage, ReadingHistory, resumeReading, hasHeadings, initialise, readFrom, readingStyle, safePreset } from '../build/tests/core/Engine.js';
import { blank } from '../build/tests/core/Writer.js';
import { article } from './article.mjs';

test('compact visuals keep full tap targets, including all eight controls in a 320 vp article header', () => {
  assert.equal(Ui.touch, 44);
  assert.equal(Ui.compactTouch, 40);
  assert.ok(Ui.button < Ui.touch && Ui.chip < Ui.compactTouch);
  assert.ok(Ui.compactTouch * (4 + 4) <= 320);
  assert.ok(320 / 6 >= Ui.touch);
  assert.ok(Ui.reader >= Ui.compactTouch && Ui.reader <= 48);
  assert.ok(Ui.nav >= Ui.touch && Ui.nav <= 52);
  assert.equal(Ui.wide, 700);
});

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const mode of ['base', 'dark']) {
  test(mode + ' text and action labels contrast by at least 4.5:1 against their surfaces', () => {
    const url = new URL('../entry/src/main/resources/' + mode + '/element/color.json', import.meta.url);
    const colors = Object.fromEntries(JSON.parse(readFileSync(url, 'utf8')).color.map(({ name, value }) => [name, value]));
    const check = (fg, bg) => {
      const a = luminance(colors[fg]) + 0.05;
      const b = luminance(colors[bg]) + 0.05;
      assert.ok(Math.max(a / b, b / a) >= 4.5, fg + ' on ' + bg);
    };
    for (const base of ['paper', 'surface', 'bg_sunken', 'accent_soft']) {
      for (const text of ['ink', 'ink2', 'hint_text', 'success_text', 'amber_text', 'accent_deep']) check(text, base);
    }
    check('on_fill', 'accent');
  });
}

test('rows show content for untitled notes, skip repeated headings and keep meaningful prefixes', () => {
  assert.deepEqual(rowFace({ title: '未命名文档', preview: ' ## 静夜思\n 月光 ' }),
    { title: '静夜思 月光', excerpt: '', untitled: true });
  assert.deepEqual(rowFace({ title: '月', preview: '月光' }), { title: '月', excerpt: '月光', untitled: false });
  assert.equal(rowFace({ title: '笔记', preview: '# 笔记\n正文' }).excerpt, '正文');
  assert.equal(rowFace({ title: '照片', preview: '照片', description: '风景' }).excerpt, '风景');
  assert.equal(rowFace({ answer: '例'.repeat(100000) }).title.length, 240);
  assert.equal(rowFace({}).title, '空白文档');
  const pending = { status: 'pending', topicTitle: '物理', cardCount: 5, proposedCount: 2 };
  assert.equal(rowMeta(pending, 'PDF'), 'PDF  ·  物理');
  assert.equal(rowStatus(pending), '消化中');
  assert.equal(rowStatus({ ...pending, status: 'digested' }), '2 张待确认');
  assert.equal(rowStatus({ ...pending, status: 'failed' }), '消化失败');
  assert.equal(rowMeta({ cardCount: 5 }, '笔记'), '笔记  ·  5 张卡片');
});

function commands(script) {
  const messages = [];
  const window = { __docEngine: { dispatch: message => messages.push(message) } };
  // Execute only the local serializer output in the test process.
  Function('window', '"use strict";' + script)(window);
  return messages;
}

test('four font sizes and line spacing are restored independently, invalid settings use standard', () => {
  const doc = { ...blank(''), contentJson: article, title: '未命名文档', topicTitle: '  认知  ' };
  for (const invalid of [-1, 8, NaN, 1.2, '2', false, null]) assert.equal(safePreset(invalid), 1);
  for (let i = 0; i < 8; i++) {
    const [first] = commands(readingStyle(doc, i));
    assert.equal(first.type, 'setReading');
    assert.deepEqual(first.payload, { title: '', updated: '', topic: '认知', size: [15, 16, 18, 20][i % 4], roomy: i >= 4 });
  }
  assert.ok(hasHeadings(doc));
  assert.equal(hasHeadings(blank('')), false);
  assert.deepEqual(commands(readFrom(true) + readFrom(false)).map(x => x.payload.target), ['outline', 'start']);
});

test('reading information stays out of the editable document and a quoted title is inert', () => {
  const title = "书目 ' \\ \" </script> 中文\n";
  const doc = { ...blank(''), contentJson: article, title };
  const messages = commands(initialise(doc, [], '', true, false, 7));
  assert.equal(messages[0].payload.platform, 'harmony');
  assert.deepEqual(messages.find(x => x.type === 'setContent').payload.doc, article);
  assert.equal(messages.find(x => x.type === 'setReading').payload.title, title.trim());
  assert.equal(messages.at(-1).payload.editable, false);
  assert.doesNotMatch(initialise(doc, [], 'https://example.test/file', true, false), /setReading/);
});

test('reading history restores the same revision, prioritizes deep links and forgets on logout', () => {
  const history = new ReadingHistory();
  history.remember('book', 'A', false, 0.51);
  history.remember('pdf', 'B', true, 4);
  assert.equal(history.lookup('book', 'A', false, ''), 0.51);
  assert.equal(history.lookup('book', 'B', false, ''), 0);
  assert.equal(history.lookup('book', 'A', false, 'card'), 0);
  assert.equal(history.lookup('pdf', 'B', true, ''), 4);
  assert.equal(history.lookup('pdf', 'B', false, ''), 0);
  history.remember('pdf', 'B', true, 0);
  assert.equal(history.lookup('pdf', 'B', true, ''), 0);
  for (let i = 0; i < 40; i++) history.remember(String(i), 'A', false, 0.3);
  assert.equal(history.lookup('book', 'A', false, ''), 0);
  assert.equal(history.lookup('39', 'A', false, ''), 0.3);
  history.clear();
  assert.equal(history.lookup('39', 'A', false, ''), 0);
});

test('only valid native reading positions round-trip across the bridge', () => {
  const event = fraction => decodeMessage(JSON.stringify({ v: 1, type: 'readingPosition', payload: { fraction } }), false);
  assert.equal(event(0).number, 0);
  assert.equal(event(0.25).number, 0.25);
  for (const value of [-1, 1.1, NaN, '0.2', null, undefined]) assert.equal(event(value), null);
  assert.deepEqual(commands(resumeReading(0.4))[0].payload, { target: 'position', fraction: 0.4 });
  assert.equal(resumeReading(0), '');
  assert.equal(resumeReading(Infinity), '');
});
