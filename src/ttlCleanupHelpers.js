import { invalidateMailboxCache, invalidateSystemStatCache, invalidateUserQuotaCache } from './cacheHelper.js';

export function readCleanupOptions(options) {
  return {
    maxRuntime: Math.max(1, Number(options.maxRuntimeMs) || 25000),
    mailboxBatchSize: batchSize(options.mailboxBatchSize, 50),
    messageBatchSize: batchSize(options.messageBatchSize, 200)
  };
}

function batchSize(value, fallback) {
  return Math.min(1000, Math.max(1, Math.floor(Number(value) || fallback)));
}

// All three statements use the same cutoff and cohort inside one transaction.
// The partial expiry index also orders by rowid, so no table scan is needed.
const EXPIRED = `
  SELECT id FROM mailboxes WHERE expires_at IS NOT NULL AND expires_at <= ?
  ORDER BY expires_at, id LIMIT ?
`;

export async function deleteExpiredBatch(db, cutoff, { mailboxBatchSize, messageBatchSize }) {
  const [messages, owners, mailboxes] = await db.batch([
    db.prepare(`
      DELETE FROM messages WHERE id IN (
        SELECT id FROM messages WHERE mailbox_id IN (${EXPIRED}) LIMIT ?
      ) RETURNING id
    `).bind(cutoff, mailboxBatchSize, messageBatchSize),
    db.prepare(`
      SELECT DISTINCT user_id FROM user_mailboxes WHERE mailbox_id IN (${EXPIRED})
    `).bind(cutoff, mailboxBatchSize),
    db.prepare(`
      DELETE FROM mailboxes WHERE id IN (${EXPIRED})
        AND NOT EXISTS (SELECT 1 FROM messages WHERE mailbox_id = mailboxes.id)
      RETURNING address
    `).bind(cutoff, mailboxBatchSize)
  ]);

  // A large mailbox can span several batches. It keeps its bindings until
  // its last message is gone; each removed EML has already entered the queue.
  const deleted = mailboxes.results.length;
  const removed = messages.results.length;
  if (deleted) {
    for (const { address } of mailboxes.results) invalidateMailboxCache(db, address);
    for (const { user_id } of owners.results) invalidateUserQuotaCache(db, user_id);
    invalidateSystemStatCache(db, 'total_mailboxes');
  }
  return { deleted, removed, pending: deleted === mailboxBatchSize || removed === messageBatchSize };
}
