import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleFetchRequest } from '../src/workerFetch.js';

function fixture(t) {
  const { sqlite, db, counters } = createSqliteD1();
  t.after(() => sqlite.close());
  const root = crypto.randomUUID();
  const limited = crypto.randomUUID();
  const env = {
    MAIL_DOMAIN: 'example.test', TEMP_MAIL_DB: db, JWT_TOKEN: crypto.randomUUID(),
    ROOT_ADMIN_TOKEN: root, PUBLIC_API_KEY: limited, MAIL_EML: { async put() {} }
  };
  const call = (path, body, { key = root, method = body ? 'POST' : 'GET', headers = {} } = {}) =>
    handleFetchRequest(new Request('http://localhost' + path, {
      method, body: JSON.stringify(body), headers: { Authorization: 'Bearer ' + key, ...headers }
    }), env);
  return { call, sqlite, counters, limited, root };
}

test('a single admin key operates on a fresh account, with no browser session', async t => {
  const { call, sqlite, counters, limited, root } = fixture(t);
  const info = await call('/api/public/api-key/info');
  assert.equal((await info.json()).access, 'admin');
  assert.equal(counters.trips, 0);
  assert.equal((await call('/api/users', undefined, { key: limited })).status, 401);
  assert.equal((await call('/receive', {}, { key: limited })).status, 401);
  assert.equal((await call('/api/session', undefined, { headers: { Authorization: '', 'X-API-Key': root } })).status, 200);
  const created = await call('/api/create', { prefix: 'inbox', expiry: '24h' });
  assert.equal(created.status, 200);
  const { address } = await created.json();
  assert.equal((await call('/api/mailboxes/pin?address=' + address, {}, {})).status, 200);
  const { mailboxes } = await (await call('/api/mailboxes')).json();
  assert.equal(mailboxes[0].is_pinned, 1);
  const inject = await call('/receive', { to: address, from: 'service@example.test', subject: 'Your verification code is 482193' });
  assert.equal(inject.status, 200);
  const path = '/api/emails?mailbox=' + address;
  const first = await call(path);
  const [item] = await first.json();
  const headers = { 'If-None-Match': first.headers.get('etag') };
  assert.equal(item.verification_code, '482193');
  assert.equal((await call(path, undefined, { headers })).status, 304);
  assert.equal((await call(path, undefined, { key: limited, headers })).status, 401);
  const codePath = '/api/public/code?mailbox=' + address;
  assert.equal((await (await call(codePath)).json()).code, '482193');
  assert.equal((await (await call(codePath + '&after=' + item.id)).json()).code, null);
  assert.equal((await (await call(path + '&after=' + item.id)).json()).length, 0);
  const result = await call('/api/mailboxes/batch-delete', { ids: [mailboxes[0].id, 9999] });
  assert.equal((await result.json()).fail_count, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM r2_delete_queue').get().n, 1);
  assert.equal((await (await call(codePath)).json()).code, null);
});

test('50 addresses, 21 messages each: one SQL, stable ties, 20-row boundary, nulls and duplicates', async t => {
  const { call, sqlite, counters, limited } = fixture(t);
  const addresses = Array.from({ length: 50 }, (_, i) => 'box' + i + '@example.test');
  const box = sqlite.prepare("INSERT INTO mailboxes(address,local_part,domain) VALUES(?,?,'example.test')");
  const mail = sqlite.prepare("INSERT INTO messages(mailbox_id,sender,subject,verification_code,received_at) VALUES(?,'sender','mail',?,'2026-04-05 10:00:00')");
  addresses.forEach((address, i) => {
    box.run(address, 'box' + i);
    for (let position = 21; position >= 1; position--) {
      mail.run(i + 1, position === [1, 5, 20, 21, -1][i % 5] ? ' A0-' + i + ' ' : '\t ');
    }
  });
  await call('/api/session');
  const before = { ...counters };
  const batch = async entries => (await call('/api/public/extract-codes', { addresses: entries }, { key: limited })).json();
  const results = await batch(addresses);
  assert.equal(counters.trips - before.trips, 1);
  assert.equal(counters.statements - before.statements, 1);
  assert.deepEqual(results.map(r => r.address), addresses);
  for (const [i, row] of results.entries()) {
    const position = [1, 5, 20, 21, -1][i % 5];
    assert.equal(row.code, i % 5 < 3 ? 'A0-' + i : null);
    assert.equal(row.messageId, i % 5 < 3 ? i * 21 + 22 - position : null);
  }
  const extra = await batch([addresses[4], 'missing@example.test', addresses[0].toUpperCase(), addresses[0]]);
  assert.equal(extra[1].code, null);
  assert.deepEqual(extra[2], extra[3]);
  assert.equal((await call('/api/public/extract-codes', { addresses: [...addresses, addresses[0]] })).status, 400);
});
