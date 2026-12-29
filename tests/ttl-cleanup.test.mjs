import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCachedMailboxId, getCachedUserQuota } from '../src/cacheHelper.js';
import { ttlCleanup } from '../src/ttlCleanup.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

test('cleanup continues across bounded batches, expires only due addresses and retries queued originals', async (t) => {
  const { db, sqlite } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO users(username) VALUES ('alice');
    INSERT INTO mailboxes(address,local_part,domain,created_by_user_id,expires_at) VALUES
      ('a@example.test','a','example.test',1,'2020-01-01'),
      ('b@example.test','b','example.test',1,'2021-01-01'),
      ('c@example.test','c','example.test',1,'2022-01-01'),
      ('d@example.test','d','example.test',1,'2999-01-01'),
      ('e@example.test','e','example.test',1,NULL);
    INSERT INTO messages(mailbox_id,sender,subject,r2_object_key) VALUES
      (1,'s','subject','a.eml'), (1,'s','subject','b.eml'), (1,'s','subject','c.eml'),
      (2,'s','subject',''), (3,'s','subject','d.eml'), (4,'s','subject','keep.eml');
  `);
  assert.equal(await getCachedMailboxId(db, 'a@example.test'), 1);
  assert.equal((await getCachedUserQuota(db, 1)).used, 5);
  const options = { mailboxBatchSize: 2, messageBatchSize: 2 };
  const first = await ttlCleanup(db, { delete: async () => { throw new Error('unavailable'); } }, options);
  assert.deepEqual(first, {
    expiredMailboxes: 3, deletedMessages: 5, deletedR2Objects: 0, errors: ['R2 cleanup failed: unavailable']
  });
  assert.deepEqual(sqlite.prepare('SELECT id FROM mailboxes ORDER BY id').all().map(row => row.id), [4, 5]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM r2_delete_queue').get().n, 4);
  assert.equal(await getCachedMailboxId(db, 'a@example.test'), null);
  assert.equal((await getCachedUserQuota(db, 1)).used, 2);

  const removed = [];
  const second = await ttlCleanup(db, { delete: async keys => removed.push(...keys) }, options);
  assert.deepEqual(second, { expiredMailboxes: 0, deletedMessages: 0, deletedR2Objects: 4, errors: [] });
  assert.deepEqual(removed.sort(), ['a.eml', 'b.eml', 'c.eml', 'd.eml']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM r2_delete_queue').get().n, 0);
  assert.equal(sqlite.prepare('SELECT r2_object_key FROM messages').get().r2_object_key, 'keep.eml');
});
