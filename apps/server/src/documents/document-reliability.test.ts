import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChatInputSchema, createDocumentInputSchema, updateDocumentInputSchema } from '@inwit/dto';
import { documents, jobs, conceptOperationRequests as requests } from '../db/schema.js';
import { registerErrorHandler } from '../plugins/error-handler.js';
import { isolatedDbContext, setupIsolatedDb, teardownIsolatedDb } from '../testkit/context.js';
import { seedDocument, seedUser } from '../testkit/fixtures.js';
import type { IsolatedDb } from '../testkit/isolated-db.js';
import { createOnce } from './document-create.js';
import { registerDocumentRoutes } from './document.routes.js';
import { createDocument, getOwnedDocument, updateDocument } from './document.service.js';

vi.mock('../llm/models.js', async (load) => ({
  ...await load<typeof import('../llm/models.js')>(), resolveModelFor: vi.fn(async () => ({})),
}));
vi.mock('../retrieval/pipeline.js', async (load) => ({
  ...await load<typeof import('../retrieval/pipeline.js')>(), tryIndexDocument: vi.fn(async () => {}),
}));

const para = (text: string) => ({ type: 'doc' as const,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

it('retains optional request IDs and millisecond write conditions, including legacy clients', () => {
  const requestId = randomUUID();
  const date = new Date().toISOString();
  expect(createDocumentInputSchema.parse({ requestId, contentJson: para('文') }).requestId).toBe(requestId);
  expect(createChatInputSchema.parse({ requestId, question: '问' }).requestId).toBe(requestId);
  expect(updateDocumentInputSchema.parse({ title: 't', expectedUpdatedAt: date }).expectedUpdatedAt).toBe(date);
  expect(updateDocumentInputSchema.parse({ title: null })).toEqual({ title: null });
  expect(updateDocumentInputSchema.safeParse({ expectedUpdatedAt: date }).success).toBe(false);
  expect(updateDocumentInputSchema.safeParse({ title: 't', expectedUpdatedAt: 'stale' }).success).toBe(false);
  expect(createChatInputSchema.safeParse({ requestId: 'bad', question: '问' }).success).toBe(false);
});

describe.skipIf(!isolatedDbContext().available)('document writes in an isolated schema', () => {
  let iso: IsolatedDb;
  beforeAll(async () => { iso = await setupIsolatedDb(); });
  afterAll(async () => { await teardownIsolatedDb(iso); });

  async function router(userId: string): Promise<FastifyInstance> {
    const app = Fastify({ logger: false });
    app.decorate('authenticate', async req => { req.user = { id: userId }; });
    registerErrorHandler(app);
    registerDocumentRoutes(app);
    await app.ready();
    return app;
  }

  it('serializes two writes of the same client version and rejects a stale body with HTTP 409', async () => {
    const userId = await seedUser(iso.db);
    const id = await seedDocument(iso.db, userId);
    const app = await router(userId);
    try {
      const before = await getOwnedDocument(userId, id);
      const expectedUpdatedAt = before.updatedAt.toISOString();
      const results = await Promise.all(['电脑端', '手机端'].map(text => app.inject({
        method: 'PUT', url: '/api/documents/' + id, payload: { expectedUpdatedAt, contentJson: para(text) },
      })));
      expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
      expect(results.find(r => r.statusCode === 409)!.json().error.code).toBe('DOCUMENT_VERSION_CONFLICT');
      const next = await getOwnedDocument(userId, id);
      expect(next.contentJson).toEqual(results.find(r => r.statusCode === 200)!.json().contentJson);
      expect(next.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(next.title).toBe(before.title);
    } finally { await app.close(); }
  });

  it('legacy patches do not revert untouched fields, stale writes cannot mutate other accounts', async () => {
    const owner = await seedUser(iso.db);
    const id = await seedDocument(iso.db, owner);
    const other = await seedUser(iso.db);
    await Promise.all([updateDocument(owner, id, { title: '新标题' }),
      updateDocument(owner, id, { contentJson: para('新内容') })]);
    const current = await getOwnedDocument(owner, id);
    expect(current.title).toBe('新标题');
    expect(current.contentJson).toEqual(para('新内容'));
    await expect(updateDocument(other, id, { title: null, expectedUpdatedAt: current.updatedAt.toISOString() }))
      .rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    const future = new Date(Date.now() + 60_000);
    await iso.db.update(documents).set({ updatedAt: future }).where(eq(documents.id, id));
    const saved = await updateDocument(owner, id, { title: null, expectedUpdatedAt: future.toISOString() });
    expect(Date.parse(saved.updatedAt)).toBeGreaterThan(future.getTime());
  });

  it.each(['/api/chat', '/api/documents'])('retries of %s enqueue only once even with a missing response', async url => {
    const userId = await seedUser(iso.db);
    const app = await router(userId);
    const requestId = randomUUID();
    const payload = (text: string) => url === '/api/chat' ? { requestId, question: text }
      : { requestId, contentJson: para(text) };
    try {
      const post = (text: string) => app.inject({ url, method: 'POST', payload: payload(text) });
      const results = await Promise.all([post('同一份内容'), post('同一份内容'), post('同一份内容')]);
      const replay = await post('同一份内容');
      const id = replay.json().id;
      expect(id).toBeTruthy();
      for (const response of results) {
        expect(response.statusCode).toBe(201);
        expect(response.json().id).toBe(id);
      }
      const conflict = await post('不同的内容');
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('DOCUMENT_REQUEST_CONFLICT');
      expect(await iso.db.select().from(documents).where(eq(documents.userId, userId))).toHaveLength(1);
      expect(await iso.db.select().from(jobs).where(eq(jobs.userId, userId))).toHaveLength(1);
      const ledger = await iso.db.select().from(requests).where(eq(requests.userId, userId));
      expect(ledger.map(item => item.responseJson)).toEqual([{ documentId: id }]);
      await iso.db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, id));
      expect((await post('同一份内容')).statusCode).toBe(404);
    } finally { await app.close(); }
  });

  it('rolls back unfinished claims and scopes the same request to the current owner', async () => {
    const userId = await seedUser(iso.db);
    const other = await seedUser(iso.db);
    const input = { contentJson: para('笔记'), requestId: randomUUID() };
    await expect(createOnce(userId, 'document_create', input, async () => {}, async () => {
      throw new Error('interrupted');
    })).rejects.toThrow('interrupted');
    const first = await createDocument(userId, input);
    const second = await createDocument(other, input);
    expect(first.id).not.toBe(second.id);
    expect(second.userId).toBe(other);
  });
});
