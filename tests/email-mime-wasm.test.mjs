import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';
import { decodeMimeHeader, parseEmailForDelivery, parseEmailMessage, parseInlineAttachment } from '../src/emailParser.js';
import { createApiContext } from '../src/apiContext.js';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleEmailDetail } from '../src/handlers/emailDetailHandlers.js';
import { handleInlineEmailAsset } from '../src/handlers/emailAssetHandlers.js';
import { rewriteInlineCidUrls } from '../src/handlers/emailUtils.js';
import { configureEmailMimeWasm, withEmailMimeBytes } from '../src/emailMimeWasm.js';

const wasmPath = new URL('../rust/email-mime/target/wasm32-unknown-unknown/release/email_mime.wasm', import.meta.url);
assert.ok(existsSync(wasmPath), 'Build the Rust Wasm target first (see wrangler.toml)');
const wasm = new WebAssembly.Module(readFileSync(wasmPath));
configureEmailMimeWasm(wasm);
const plain = (text, headers = []) => ['Content-Type: text/plain; charset=utf-8', ...headers, '', text].join('\r\n');
const multipart = (boundary, parts, close = true) => [
  `Content-Type: multipart/mixed; boundary="${boundary}"`, '', 'Preamble',
  ...parts.flatMap((part) => [`  --${boundary} \t`, part]),
  ...(close ? [`--${boundary}--`] : []),
].join('\r\n');
const binary = Buffer.from([0, 1, 2, 255, 128, 160]).toString('base64').repeat(500);
const attachment = ['Content-Type: image/png', 'Content-ID: <TEST@EXAMPLE>', 'Content-Transfer-Encoding: base64', '', binary].join('\r\n');
const qp = plain('=E9=82=AE=E4=BB=B6\r\n=4=\r\n1=RR'.repeat(90), ['Content-Transfer-Encoding: quoted-printable']);
const html = ['Content-Type: text/html', '', '<html><img src="cid:TEST@EXAMPLE"></html>'].join('\r\n');
const related = multipart('outer', [attachment, multipart('inner', [qp, html])]);

test('Wasm MIME scan and decoding match the JS byte contract', () => {
  const samples = [
    `Subject: =?UTF-8?Q?=E9=82=AE=E4=BB=B6?=\r\nFrom: Sender\r\n <sender@example.test>\r\n${qp}`,
    ['Content-Type: text/plain; charset=gbk', 'Content-Transfer-Encoding: quoted-printable', '', '=D6=D0=CE=C4'.repeat(120)].join('\n'),
    plain('验证码 123456。'.repeat(170)),
    plain(('abc=+\xa0\x80!!').repeat(200), ['Content-Transfer-Encoding: base64']),
    plain('Y\xa0 Q'.repeat(550), ['Content-Transfer-Encoding: base64']),
    related,
    related.replace(/\r\n/g, '\n'),
    multipart('outer', [attachment, qp], false),
    multipart('outer', [`Content-Type: message/rfc822\r\n\r\n${qp}`]),
    ['a', 'b', 'c', 'd', 'e'].reduce((part, name) => multipart(name, [part]), qp),
    'without any headers '.repeat(100),
    related.replace('; boundary=', ';\r\n\tBoUnDaRy = '),
    plain('short MIME'),
    multipart('x', [plain('line 1\r\nline 2'), html, attachment]),
  ];
  for (const [index, sample] of samples.entries()) {
    const bytes = Buffer.from(sample, index === 3 || index === 4 ? 'latin1' : 'utf8');
    const expected = parseEmailMessage(bytes.toString('latin1'));
    const padded = Buffer.concat([Buffer.from('prefix'), bytes, Buffer.from('suffix')]);
    const input = new DataView(padded.buffer, padded.byteOffset + 6, bytes.length);
    assert.equal(withEmailMimeBytes(input, () => true), true, `sample ${index} must enter Wasm`);
    assert.deepEqual(parseEmailMessage(input), expected, `sample ${index}`);
  }
  const bytes = Buffer.from(related);
  const parsed = parseEmailMessage(bytes);
  assert.equal(parsed.inlineAttachments.length, 1);
  parseEmailMessage(Buffer.from(qp.repeat(50)));
  assert.deepEqual(parsed.inlineAttachments[0].bytes, new Uint8Array(Buffer.from(binary, 'base64')));
  assert.equal(withEmailMimeBytes(new Uint8Array(4 * 1024 * 1024 + 1), () => true), true);
});

test('delivery skips attachments; detail indexes trailing CIDs; cold lookup decodes the exact ID', () => {
  const raw = Buffer.from(multipart('outer', [
    plain('验证码 123456'), html,
    attachment.replace('TEST@EXAMPLE', 'test@other').replace(binary, 'YQ=='),
    attachment,
  ]));
  const original = Buffer.from(raw);
  const delivery = parseEmailForDelivery(raw);
  const detail = parseEmailMessage(raw, { indexOnly: true });
  assert.equal(delivery.text, '验证码 123456');
  assert.equal(delivery.html, detail.html);
  assert.equal(delivery.inlineAttachments, undefined);
  assert.equal(detail.inlineAttachments.length, 2);
  assert.equal(detail.inlineAttachments[1].bytes, undefined);
  assert.match(rewriteInlineCidUrls(detail.html, 7, detail.inlineAttachments), /\/api\/email\/7\/inline\/test%40example/);
  assert.deepEqual(parseInlineAttachment(raw, 'TEST@EXAMPLE').bytes, new Uint8Array(Buffer.from(binary, 'base64')));
  assert.equal(parseInlineAttachment(raw, 'absent'), null);
  assert.deepEqual(raw, original);
});

test('CID ranges require permission, matching ETag and exact span; active content is not served inline', async (t) => {
  const { db, sqlite } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec("INSERT INTO mailboxes (id,address,local_part,domain) VALUES (1,'box@test.dev','box','test.dev');" +
    "INSERT INTO messages (id,mailbox_id,sender,subject,r2_object_key) VALUES (7,1,'a@test.dev','CID','mail.eml')");
  let data = Buffer.from(related);
  let etag = 'v1';
  const reads = [];
  const r2 = {
    async get(key, { range } = {}) {
      assert.equal(key, 'mail.eml');
      reads.push(range);
      const span = range ? data.subarray(range.offset, range.offset + range.length) : data;
      return { etag, range, arrayBuffer: async () => Uint8Array.from(span).buffer };
    },
  };
  const context = (path, authPayload) => createApiContext(new Request('https://veil.test' + path), db, [], { authPayload, r2 });
  const admin = { role: 'admin', username: '__root__' };
  const detail = await handleEmailDetail(context('/api/email/7', admin));
  assert.equal(detail.status, 200);
  assert.equal(sqlite.prepare('SELECT is_read FROM messages WHERE id = 7').get().is_read, 1);
  const path = '/api/email/7/inline/test%40example';
  const denied = await handleInlineEmailAsset(context(path, { role: 'user', userId: 8 }));
  assert.equal(denied.status, 403);
  assert.equal(reads.length, 1);

  const ctx = context(path, admin);
  const image = await handleInlineEmailAsset(ctx);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(binary, 'base64'));
  assert.deepEqual(reads[1], { offset: data.indexOf(binary), length: binary.length });

  etag = 'v2';
  data = Buffer.from(related.replace(binary, 'PHN2Zy8+').replace('image/png', 'image/svg+xml'));
  const changed = await handleInlineEmailAsset(ctx);
  assert.equal(changed.headers.get('content-disposition'), 'attachment');
  assert.equal(changed.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await changed.text(), '<svg/>');
  assert.equal(reads.length, 4);
  assert.equal(reads[3], undefined);
});

test('RFC 6532 raw UTF-8 headers survive delivery and detail with or without Wasm', (t) => {
  t.after(() => configureEmailMimeWasm(wasm));
  const raw = Buffer.from([
    'Subject: 中文主题 📮',
    '\t发送给你',
    'From: 账号 =?GBK?Q?=D6=D0=CE=C4?= <sender@test.dev>',
    'To: =?UTF-8?B?5Lit?=',
    '\t=?UTF-8?Q?=E6=96=87?= <box@test.dev>',
    '', '正文',
  ].join('\r\n'));
  for (const module of [undefined, wasm]) {
    configureEmailMimeWasm(module);
    const detail = parseEmailMessage(raw, { indexOnly: true });
    assert.equal(detail.subject, '中文主题 📮 发送给你');
    assert.equal(parseEmailForDelivery(raw).subject, detail.subject);
    assert.equal(detail.from, '账号 中文 <sender@test.dev>');
    assert.equal(detail.to, '中文 <box@test.dev>');
    assert.equal(detail.text, '正文');
  }
  assert.equal(decodeMimeHeader('Ã©'), 'Ã©'); // A Worker header is already Unicode.
});
