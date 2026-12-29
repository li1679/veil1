import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleApiRequest } from '../src/apiHandlers.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

function setup(t) {
  const { db, sqlite } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO users(id,username,can_send) VALUES (42,'writer',1),(43,'blocked',0);
    INSERT INTO mailboxes(address,local_part,domain,created_by_user_id) VALUES
      ('owned@example.com','owned','example.com',42),('other@example.net','other','example.net',42),
      ('stolen@example.com','stolen','example.com',43);
  `);
  function send(payload, uid = 42) {
    const path = Array.isArray(payload) ? '/api/send/batch' : '/api/send';
    return handleApiRequest(new Request('https://veil.test' + path, {
      method: 'POST', body: JSON.stringify(payload),
    }), db, ['example.com','example.net'], {
      resendApiKey: 'example.com=resend-key,example.net=second-key',
      authPayload: { role: 'user', userId: uid, username: uid === 42 ? 'writer' : 'blocked' },
      adminName: 'admin',
    });
  }
  return { sqlite, send };
}

const email = { from: 'Owned <owned@example.com>', fromName: 'Tester', to: 'target@example.net', subject: 'Hello', text: 'Body' };

test('send uses only an authorized sender and logs the correct account', async t => {
  const { sqlite, send } = setup(t);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.headers.Authorization, JSON.parse(options.body)]);
    return Response.json({ id: 'resend_123' });
  });
  const blocked = await send({ ...email, from: 'stolen@example.com' }, 43);
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /未授权发件/);
  const stolen = await send({ ...email, from: 'stolen@example.com' });
  assert.equal(stolen.status, 403);
  assert.match(await stolen.text(), /from 地址不属于当前用户/);
  const response = await send(email);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, id: 'resend_123' });
  assert.deepEqual(calls, [['https://api.resend.com/emails', 'Bearer resend-key', {
    from: 'Tester <owned@example.com>', to: [email.to], subject: email.subject, text: email.text,
  }]]);
  const rows = sqlite.prepare('SELECT user_id,resend_id,from_name,from_addr,to_addrs,subject,html_content,text_content,status,scheduled_at FROM sent_emails').all();
  assert.deepEqual(rows.map(Object.values), [[42,'resend_123','Tester','owned@example.com','target@example.net','Hello',null,'Body','delivered',null]]);
});

test('multi-domain receipts stay in request order, partial failures never echo provider secrets', async t => {
  const { sqlite, send } = setup(t);
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const second = options.headers.Authorization === 'Bearer second-key';
    if (second && fail) return Response.json({ message: 'second-key' }, { status: 500 });
    return Response.json({ data: second ? [{ id: 'b' }] : [{ id: 'a' },{ id: 'c' }] });
  });
  const items = [email, { ...email, from: 'other@example.net' }, email];
  const response = await send(items);
  assert.deepEqual((await response.json()).result.map(r => r.id), ['a','b','c']);
  assert.equal(sqlite.prepare("SELECT from_addr FROM sent_emails WHERE resend_id='b'").get().from_addr, 'other@example.net');
  fail = true;
  const partial = await send(items);
  assert.equal(partial.status, 207);
  assert.doesNotMatch(await partial.text(), /second-key|resend-key/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sent_emails').get().n, 5);
});
