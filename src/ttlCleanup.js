import { formatD1Timestamp } from './apiContextBody.js';
import { deleteExpiredBatch, readCleanupOptions } from './ttlCleanupHelpers.js';
import { drainR2DeleteQueue } from './r2DeleteQueue.js';

// Bound subrequests even on a fast database, and interleave both queues so a
// backlog of expired mailboxes cannot indefinitely starve object deletion.
const MAX_ROUNDS = 100;

export async function ttlCleanup(db, r2, options = {}) {
  const started = Date.now();
  const config = readCleanupOptions(options);
  const cutoff = formatD1Timestamp(started);
  const deadline = started + config.maxRuntime;
  const stats = { expiredMailboxes: 0, deletedMessages: 0, deletedR2Objects: 0, errors: [] };
  let expiredPending = true;
  let queuePending = true;
  let queueFailed = false;

  for (let i = 0; i < MAX_ROUNDS && Date.now() < deadline; i++) {
    if (expiredPending) {
      try {
        const batch = await deleteExpiredBatch(db, cutoff, config);
        stats.expiredMailboxes += batch.deleted;
        stats.deletedMessages += batch.removed;
        expiredPending = batch.pending;
        if (!queueFailed && batch.removed) queuePending = true;
      } catch (error) {
        stats.errors.push(`Mailbox cleanup failed: ${error.message}`);
        expiredPending = false;
      }
    }
    if (queuePending && Date.now() < deadline) {
      try {
        const batch = await drainR2DeleteQueue(db, r2, { limit: Math.min(100, config.messageBatchSize) });
        stats.deletedR2Objects += batch.deleted;
        queuePending = batch.pending;
      } catch (error) {
        stats.errors.push(`R2 cleanup failed: ${error.message}`);
        queueFailed = true;
        queuePending = false;
      }
    }
    if (!expiredPending && !queuePending) return stats;
  }
  stats.errors.push('Cleanup budget reached; pending rows will resume on the next run');
  return stats;
}
