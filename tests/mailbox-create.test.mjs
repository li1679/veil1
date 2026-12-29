import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApiContext } from '../src/apiContext.js';
import { getCachedUserQuota } from '../src/cacheHelper.js';
import { handleCreate, handleGenerate, handleGenerateBulk } from '../src/handlers/mailboxCreate.js';
import { handlePublicBatchCreateEmails } from '../src/handlers/publicBatchCreate.js';
import { assignMailboxToUser, listUsersWithCounts } from '../src/userRepository.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

function fixture(t) {
  const { db, sqlite, counters } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO users (id, username, mailbox_limit, role) VALUES
    (1, 'alice', 60, 'user'), (2, 'bob', 1, 'user'), (3, 'owner', 200, 'admin')`);
  const context = (userId) => createApiContext(
    new Request('https://veil.test/api/generate-bulk', { method: 'POST' }), db, ['example.test'],
    { adminName: 'owner', authPayload: userId === 3
      ? { role: 'admin', userId, username: 'owner' }
      : { role: 'user', userId, username: 'alice' } }
  );
  return { db, sqlite, counters, context };
}

test('50 new addresses use one D1 transaction with exact quota and creator bindings', async (t) => {
  const { db, sqlite, counters, context } = fixture(t);
  const response = await handleGenerateBulk(context(1), { count: 50, expiry: '24h' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(counters, { trips: 1, statements: 2 });
  assert.equal(result.successCount, 50);
  assert.deepEqual(result.quota, { used: 50, limit: 60 });
  const bound = sqlite.prepare(`SELECT m.address, m.expires_at FROM mailboxes m
    JOIN user_mailboxes um ON um.mailbox_id = m.id AND um.user_id = m.created_by_user_id
    WHERE um.user_id = 1 ORDER BY m.id`).all();
  assert.deepEqual(bound.map(row => ({ address: row.address, expires: row.expires_at })), result.created);
  assert.equal((await listUsersWithCounts(db)).find(u => u.id === 1).mailbox_count, 50);
  assert.equal((await handleGenerateBulk(context(1), { count: 51 })).status, 400);
  assert.equal((await (await handleGenerateBulk(context(3), { count: 100 })).json()).successCount, 100);
  assert.equal((await handleGenerateBulk(context(3), { count: 101 })).status, 400);
});

test('overlapping requests cannot oversubscribe or leave partially allocated mailboxes', async (t) => {
  const { db, sqlite, context } = fixture(t);
  await getCachedUserQuota(db, 2);
  const [a, b] = await Promise.all([handleGenerateBulk(context(2), { count: 3 }), handleGenerate(context(2), {})]);
  const result = await a.json();
  assert.equal(result.successCount + Number(b.ok), 1);
  assert.equal(result.failedCount, 3 - result.successCount);
  assert.deepEqual(result.quota, { used: 1, limit: 1 });
  assert.deepEqual(await getCachedUserQuota(db, 2), result.quota);
  sqlite.exec('UPDATE users SET mailbox_limit = 0 WHERE id = 2');
  assert.equal((await handleCreate(context(2), { prefix: 'over' })).status, 429);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mailboxes').get().n, 1);
});

test('address conflicts never grant access; explicit admin assignment can share within quota', async (t) => {
  const { db, sqlite, context } = fixture(t);
  const created = await handleCreate(context(1), { prefix: 'First' });
  assert.deepEqual(await created.json(), { address: 'first@example.test', quota: { used: 1, limit: 60 } });
  assert.equal((await handleCreate(context(2), { prefix: 'first' })).status, 409);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM user_mailboxes WHERE user_id = 2').get().n, 0);
  await assignMailboxToUser(db, { userId: 2, address: 'first@example.test' });
  await assert.rejects(assignMailboxToUser(db, { userId: 2, address: 'extra@example.test' }), /上限/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mailboxes').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM user_mailboxes').get().n, 2);
});

test('public batches are atomic, and root-created addresses belong to the administrator', async (t) => {
  const { db, sqlite, counters, context } = fixture(t);
  const response = await handlePublicBatchCreateEmails(context(0), { count: 20, prefix: 'loan' });
  assert.equal((await response.json()).emails.length, 20);
  assert.deepEqual(counters, { trips: 1, statements: 1 });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM user_mailboxes').get().n, 0);
  const admin = context(3);
  const created = await handlePublicBatchCreateEmails(admin, { prefix: 'my-box' });
  assert.equal((await created.json()).emails[0].address, 'my-box@example.test');
  assert.equal((await handlePublicBatchCreateEmails(admin, { prefix: 'my-box' })).status, 400);
  assert.deepEqual(await getCachedUserQuota(db, 3), { used: 1, limit: 200 });
  sqlite.exec('UPDATE users SET mailbox_limit = 2 WHERE id = 3');
  assert.equal((await handlePublicBatchCreateEmails(admin, { count: 2 })).status, 400);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mailboxes').get().n, 21);
});
