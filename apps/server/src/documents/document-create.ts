import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { requestHashOf } from '../concepts/concept-identity.js';
import { getDb, type Database } from '../db/index.js';
import { conceptOperationRequests as requests, documents, type DocumentRow } from '../db/schema.js';
import { AppError } from '../errors.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

interface CreateResult {
  document: DocumentRow;
  replay: boolean;
}

// Like review feedback, use the existing per-user request ledger. Store only
// the ID in it, never the document, answer, signed URLs or model credentials.
export async function createOnce(
  userId: string,
  operation: 'document_create' | 'document_chat',
  input: { requestId?: string | undefined },
  prepare: () => Promise<void>,
  insert: (tx: Tx, id: string) => Promise<DocumentRow>,
): Promise<CreateResult> {
  const db = getDb();
  const requestId = input.requestId;
  if (!requestId) {
    await prepare();
    return { document: await db.transaction(tx => insert(tx, randomUUID())), replay: false };
  }

  const requestHash = requestHashOf(input);
  const replay = async (reader: Pick<Database, 'select'>): Promise<CreateResult | null> => {
    const [receipt] = await reader.select().from(requests)
      .where(and(eq(requests.userId, userId), eq(requests.operation, operation), eq(requests.requestId, requestId)))
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestHash !== requestHash) throw AppError.of(409, 'DOCUMENT_REQUEST_CONFLICT');
    const { documentId } = receipt.responseJson as { documentId: string };
    const [document] = await reader.select().from(documents).where(and(
      eq(documents.id, documentId), eq(documents.userId, userId), isNull(documents.deletedAt),
    )).limit(1);
    if (!document) throw AppError.of(404, 'DOCUMENT_NOT_FOUND');
    return { document, replay: true };
  };

  // Acknowledged operations survive later model removal or topic archival.
  const previous = await replay(db);
  if (previous) return previous;
  await prepare();
  return db.transaction(async tx => {
    const documentId = randomUUID();
    // A competing insert waits on the unique constraint. If the first writer
    // rolls back (including enqueue failures), this transaction can take over.
    const [claim] = await tx.insert(requests).values({
      userId, operation, requestId, requestHash, responseJson: { documentId },
    }).onConflictDoNothing().returning({ id: requests.id });
    if (claim) return { document: await insert(tx, documentId), replay: false };
    const result = await replay(tx);
    if (!result) throw AppError.of(500, 'INTERNAL_ERROR');
    return result;
  });
}
