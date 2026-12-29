import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { getDatabaseWithValidation } from '../src/dbConnectionHelper.js';
import { initDatabase } from '../src/databaseLifecycle.js';
import { initializationSql, validateRequiredSchema } from '../src/databaseSchema.js';
import { handleListMailboxes } from '../src/handlers/mailboxList.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

test('manual and automatic fresh installs agree; repeated opens do not issue DDL', async (t) => {
  const manual = createSqliteD1();
  const fresh = createSqliteD1({ initialize: false });
  t.after(() => { manual.sqlite.close(); fresh.sqlite.close(); });
  const sql = readFileSync(new URL('../d1-init.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(sql, initializationSql());

  const env = { TEMP_MAIL_DB: manual.db };
  await Promise.all([getDatabaseWithValidation(env), getDatabaseWithValidation(env)]);
  await initDatabase(manual.db);
  assert.deepEqual(manual.counters, { trips: 1, statements: 1 });

  await initDatabase(fresh.db);
  assert.equal(fresh.counters.trips, 2);
  assert.equal(await validateRequiredSchema(fresh.db), true);

  const plan = fresh.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT id FROM mailboxes
    WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, id LIMIT 50`).all();
  assert.ok(plan.some(row => /SEARCH .*idx_mailboxes_expiry/.test(row.detail)));
});

test('an incompatible existing schema is rejected rather than silently rewritten', async (t) => {
  const { sqlite, db } = createSqliteD1({ initialize: false });
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE mailboxes (id INTEGER PRIMARY KEY)');
  await assert.rejects(initDatabase(db), /mailboxes/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n, 1);
});

test('domain filtering targets the indexed column and normalizes case', async (t) => {
  const { sqlite, db } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO mailboxes (address, local_part, domain)
    VALUES ('user@a.test','user','a.test'), ('user@b.test','user','b.test')`);
  const response = await handleListMailboxes({
    db, url: new URL('https://veil.test/api/mailboxes?domain=A.TEST'),
    isStrictAdmin: () => true, getJwtPayload: () => ({ userId: 7 })
  });
  const { mailboxes, pagination } = await response.json();
  assert.deepEqual(mailboxes.map(row => row.address), ['user@a.test']);
  assert.equal(pagination.total, 1);
  const plan = sqlite.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM mailboxes WHERE domain = ?').all('a.test');
  assert.ok(plan.some(row => /SEARCH .*idx_mailboxes_domain_created/.test(row.detail)));
});
