import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from '../src/routes.js';
import { assertResponseText } from './helpers/fake-d1.mjs';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

test('remote receive route requires RECEIVE_TOKEN in production URLs', async () => {
  const router = createRouter();
  const request = new Request('https://veil.test/receive', { method: 'POST', body: '{}' });
  const response = await router.handle(request, { request, env: {}, ctx: {} });

  await assertResponseText(response, 500, /缺少 RECEIVE_TOKEN 配置/);
});

test('receive route rejects an incorrect token before opening the database', async () => {
  const router = createRouter();
  const request = new Request('https://veil.test/receive', {
    method: 'POST',
    headers: { 'X-Receive-Token': 'wrong' },
    body: '{}',
  });
  const response = await router.handle(request, { request, env: { RECEIVE_TOKEN: 'receive-secret' }, ctx: {} });

  await assertResponseText(response, 401, /Unauthorized/);
});

test('receive route stores normalized mail rows and the raw EML object', async (t) => {
  const { db, sqlite } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec("INSERT INTO mailboxes(id,address,local_part,domain) VALUES (31,'box@example.com','box','example.com')");
  const r2Puts = [];
  const env = {
    RECEIVE_TOKEN: 'receive-secret',
    TEMP_MAIL_DB: db,
    MAIL_EML: { put: async (...args) => r2Puts.push(args) },
  };
  const request = new Request('https://veil.test/receive', {
    method: 'POST',
    headers: { Authorization: 'Bearer receive-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: 'Box <box@example.com>',
      from: 'Sender <sender@example.net>',
      subject: 'Your login code is 654321',
      text: 'Use 654321 to sign in.',
      html: '<p>Use <b>654321</b> to sign in.</p>',
    }),
  });

  const response = await createRouter().handle(request, { request, env, ctx: {} });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.equal(r2Puts.length, 1);
  assert.match(r2Puts[0][0], /box@example\.com\/\d{6}-[a-f0-9-]+\.eml$/);
  assert.match(r2Puts[0][1], /Subject: Your login code is 654321/);
  assert.deepEqual(r2Puts[0][2], { httpMetadata: { contentType: 'message/rfc822' } });
  const rows = sqlite.prepare('SELECT * FROM messages').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mailbox_id, 31);
  assert.equal(rows[0].sender, 'sender@example.net');
  assert.equal(rows[0].to_addrs, 'box@example.com');
  assert.equal(rows[0].subject, 'Your login code is 654321');
  assert.equal(rows[0].verification_code, '654321');
  assert.match(rows[0].preview, /Use 654321 to sign in/);
  assert.equal(rows[0].r2_bucket, 'mail-eml');
  assert.equal(rows[0].r2_object_key, r2Puts[0][0]);
});
