import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleEmailEvent } from '../src/workerEmail.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

function createEmailMessage(rejects) {
  return {
    headers: new Headers({
      to: 'Box <box@example.com>',
      from: 'Sender <sender@example.net>',
      subject: 'Your login code is 654321',
    }),
    to: 'box@example.com',
    raw: 'From: Sender <sender@example.net>\r\nTo: Box <box@example.com>\r\nSubject: Your login code is 654321\r\n\r\nUse 654321 to sign in.',
    setReject: (reason) => rejects.push(reason),
  };
}

test('email event keeps receiving when raw EML archive storage is unavailable', async (t) => {
  const { db, sqlite } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec("INSERT INTO mailboxes(id,address,local_part,domain) VALUES (31,'box@example.com','box','example.com')");
  const rejects = [];
  const errorLogs = [];
  const originalError = console.error;

  try {
    console.error = (...args) => errorLogs.push(args.join(' '));
    await handleEmailEvent(createEmailMessage(rejects), { TEMP_MAIL_DB: db }, { waitUntil() {} });
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(rejects, []);
  assert.match(errorLogs.join('\n'), /Raw EML archive storage failed/);
  const messages = sqlite.prepare('SELECT * FROM messages').all();
  assert.equal(messages.length, 1);
  const row = messages[0];
  assert.equal(row.mailbox_id, 31);
  assert.equal(row.sender, 'sender@example.net');
  assert.equal(row.to_addrs, 'box@example.com');
  assert.equal(row.subject, 'Your login code is 654321');
  assert.equal(row.verification_code, '654321');
  assert.match(row.preview, /Use 654321 to sign in/);
  assert.equal(row.r2_bucket, 'mail-eml');
  assert.equal(row.r2_object_key, '');
});
