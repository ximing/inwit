import assert from 'node:assert/strict';
import test from 'node:test';
import { checkFileSize, restoreProgress } from '../build/tests/core/Transfer.js';
import { MULTIPART_PART_SIZE as chunk } from '../build/tests/generated/constants.js';

const file = { name: 'A.PDF', mime: 'application/pdf', uri: 'fixture', size: chunk + 15, fingerprint: 'a'.repeat(64) };
const first = { partNumber: 1, etag: 'part1', size: chunk };
const next = { partNumber: 2, etag: 'part2', size: 15 };
const checkpoint = { file, topic: '', parts: [first], documentId: 'one', uploadId: 'upload' };

test('a resumed upload accepts complete and paused multi-part checkpoints', () => {
  assert.deepEqual(restoreProgress(JSON.stringify(checkpoint)), checkpoint);
  const complete = { ...checkpoint, parts: [first, next], completing: true };
  assert.deepEqual(restoreProgress(JSON.stringify(complete)), complete);
});

test('a corrupt progress file cannot enter the UI progress calculation or trigger network operations', () => {
  assert.throws(() => restoreProgress('{'), /检查文档/);
  for (const parts of [[null], [first, first], [next], [{ ...first, etag: 123 }],
    [{ ...first, size: chunk - 5 }], [first, { ...next, size: 999 }], [{ ...first, etag: ' ' }]]) {
    assert.throws(() => restoreProgress(JSON.stringify({ ...checkpoint, parts })), /检查文档/);
  }
  for (const patch of [
    { completing: true }, { file: { ...file, size: 0 } }, { file: { ...file, mime: 'text/plain' } },
    { topic: null }, { uploadId: null }, { documentId: '' }, { file: { ...file, fingerprint: '' } },
  ]) {
    assert.throws(() => restoreProgress(JSON.stringify({ ...checkpoint, ...patch })), /检查文档/);
  }
});

test('reject impossible file sizes before hashing a selected file', () => {
  for (const size of [0, -1, Infinity, NaN, 0.5, 10000 * chunk + 1]) assert.throws(() => checkFileSize(size));
  for (const size of [1, chunk, 10000 * chunk]) assert.doesNotThrow(() => checkFileSize(size));
});
