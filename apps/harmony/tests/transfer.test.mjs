import test from 'node:test';
import assert from 'node:assert/strict';
import { FileTransfer, fileMime, sameUpload, trustedUpload } from '../build/tests/core/Transfer.js';
import { MULTIPART_PART_SIZE as chunk } from '../build/tests/generated/constants.js';
import { setSession } from '../build/tests/core/Client.js';
import { reply, session } from './fixture.mjs';

const file = { name: '讲义.pdf', mime: fileMime('讲义.pdf'), uri: 'fixture', size: chunk + 37, fingerprint: 'abc' };
const topic = 't';
function transfer(loseCompletion = false) {
  const reads = [], checkpoints = [], amounts = [], completed = [];
  const init = { documentId: 'd', uploadId: 'fixture-upload' };
  const calls = session(({ path, data }) => {
    if (path.endsWith('/init')) return reply(init);
    if (path.endsWith('/parts')) return reply({ parts: data.partNumbers.map(partNumber =>
      ({ partNumber, url: 'https://storage.example.org/part/' + partNumber })) });
    if (path.endsWith('/complete')) {
      completed.push(data);
      if (loseCompletion) throw new Error('lost response');
      return reply({ id: 'd' });
    }
    if (path.endsWith('/abort')) return reply(undefined, 204);
    throw new Error(path);
  });
  const io = {
    async read(offset, length) { reads.push([offset, length]); return new ArrayBuffer(length); },
    async put(url, bytes) { assert.ok(bytes.byteLength <= chunk); return 'part' + url.slice(-1); },
    async checkpoint(value) { checkpoints.push(structuredClone(value)); },
  };
  const uploader = new FileTransfer();
  const upload = (selected = file) => uploader.upload(selected, topic, io, n => amounts.push(n));
  return { reads, calls, checkpoints, amounts, completed, io, uploader, upload };
}

test('file filters handle case and signed uploads require HTTPS without credentials', () => {
  assert.equal(fileMime('书.EPUB'), 'application/epub+zip');
  assert.equal(fileMime('笔记.MD'), 'text/markdown');
  assert.throws(() => fileMime('pdf'));
  assert.throws(() => fileMime('notes.pdf.txt.exe'));
  assert.equal(trustedUpload('http://bucket.example.org/path'), false);
  assert.equal(trustedUpload('https://a@bucket.example.org/path'), false);
  assert.equal(trustedUpload('https://bucket.example.org:443/path?x=1%2B2'), true);
});

test('multipart is sequential, reads a bounded slice and completes only with ordered receipts', async () => {
  const { upload, reads, checkpoints, amounts, completed, uploader } = transfer();
  assert.deepEqual(await upload(), { id: 'd' });
  assert.deepEqual(reads, [[0, chunk], [chunk, 37]]);
  assert.deepEqual(amounts, [0, chunk, chunk + 37]);
  assert.deepEqual(completed[0].parts, [
    { partNumber: 1, etag: 'part1', size: chunk }, { partNumber: 2, etag: 'part2', size: 37 },
  ]);
  assert.equal(checkpoints.at(-2).completing, true);
  assert.equal(checkpoints.at(-1), null);
  assert.equal(uploader.progress, null);
});

test('restored progress verifies content, MIME, length and topic before resuming the last chunk', async () => {
  const { uploader, io, upload, checkpoints, calls, reads } = transfer();
  io.put = async () => { uploader.pause = true; return 'one'; };
  assert.equal(await upload(), null);
  const record = checkpoints.at(-1);
  assert.equal(record.parts.length, 1);
  assert.equal(sameUpload(record, file, 'other'), false);
  for (const change of [{ size: 19 }, { fingerprint: 'different' }, { mime: 'text/plain' }]) {
    await assert.rejects(upload({ ...file, ...change }), /另一份文件/);
  }
  const reopened = new FileTransfer();
  reopened.progress = record;
  io.put = async () => 'two';
  await reopened.upload({ ...file, uri: 're-picked' }, topic, io, () => {});
  assert.deepEqual(reads, [[0, chunk], [chunk, 37]]);
  assert.equal(calls.filter(c => c.path.endsWith('/init')).length, 1);
  assert.deepEqual(calls.at(-1).data.parts.map(p => p.etag), ['one', 'two']);
});

test('reject short reads, malformed receipts and corrupt progress, abort a partial file explicitly', async () => {
  const { uploader, io, upload, calls, completed } = transfer();
  const read = io.read;
  io.read = async () => new ArrayBuffer(2);
  await assert.rejects(upload(), /文件已更改/);
  io.read = read;
  io.put = async () => '';
  await assert.rejects(upload(), /回执/);
  assert.equal(uploader.progress.parts.length, 0);
  uploader.progress.parts.push({ partNumber: 2, size: chunk, etag: 'x' });
  await assert.rejects(upload(), /续传记录/);
  await uploader.abort();
  assert.equal(completed.length, 0);
  assert.equal(calls.at(-1).path, '/api/documents/import/d/abort');
  assert.equal(uploader.progress, null);
});

test('a missing completion response cannot turn retry or cancellation into deletion', async () => {
  const { uploader, io, upload, checkpoints, completed } = transfer(true);
  await assert.rejects(upload(), /lost response/);
  assert.equal(completed.length, 1);
  const saved = checkpoints.at(-1);
  assert.equal(saved.completing, true);
  await assert.rejects(uploader.abort(), /文件可能已导入/);
  const calls = session(({ path }) => {
    assert.equal(path, '/api/documents/import/d/complete');
    return reply({ id: 'd' });
  });
  const next = new FileTransfer();
  next.progress = saved;
  io.read = async () => { throw new Error('should not read'); };
  await next.upload(file, topic, io, () => {});
  assert.equal(calls.length, 1);
});

test('cross-account late upload receipt cannot commit a part to another account', async () => {
  const { io, upload, completed, uploader } = transfer();
  io.put = async () => { setSession('other'); return 'etag'; };
  await assert.rejects(upload(), /切换/);
  assert.equal(completed.length, 0);
  assert.equal(uploader.progress.parts.length, 0);
  await assert.rejects(uploader.abort(), /切换/);
});
