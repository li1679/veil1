import { extractEmail } from '../commonUtils.js';
import { readInteger, RequestValidationError } from '../requestValidation.js';

// Limit each indexed mailbox scan BEFORE checking the code: an older code
// must never displace any of the most recent 20 messages. The join only
// returns the matching row, not 20 previews per address.
const CODE_QUERY = `
  SELECT input.value AS address, hit.id AS messageId, hit.verification_code AS code, hit.received_at AS receivedAt
  FROM json_each(?) AS input
  LEFT JOIN mailboxes AS box ON box.address = input.value
  LEFT JOIN messages AS hit ON hit.id = (
    SELECT recent.id FROM (
      SELECT id, received_at, verification_code FROM messages
      WHERE mailbox_id = box.id
      ORDER BY received_at DESC, id DESC LIMIT 20
    ) AS recent
    WHERE recent.id > ? AND trim(recent.verification_code, ?) <> ''
    ORDER BY recent.received_at DESC, recent.id DESC LIMIT 1
  )`;

// SQLite trim defaults to ASCII space. Match String.trim() on imported codes too.
const WHITESPACE = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

function normalizeAddress(value) {
  const raw = String(value || '').trim().toLowerCase();
  return extractEmail(raw).trim() || raw;
}

async function findCodes(db, addresses, after) {
  const unique = [...new Set(addresses)];
  const { results } = await db.prepare(CODE_QUERY).bind(JSON.stringify(unique), after, WHITESPACE).all();
  const byAddress = new Map(results.map(row => [row.address, {
    address: row.address,
    code: row.code?.trim() || null,
    messageId: row.messageId,
    receivedAt: row.receivedAt,
  }]));
  return addresses.map(address => byAddress.get(address));
}

function readAfter(value) {
  return readInteger(value ?? 0, { name: 'after', min: 0, max: Number.MAX_SAFE_INTEGER });
}

function failure(error) {
  if (error instanceof RequestValidationError) return Response.json({ error: error.message }, { status: 400 });
  console.error('Code lookup failed', error.message);
  return Response.json({ error: '查询验证码失败' }, { status: 500 });
}

export async function handlePublicCode(ctx) {
  const address = normalizeAddress(ctx.url.searchParams.get('mailbox'));
  if (!address || address.length > 320) return Response.json({ error: '请提供 mailbox 邮箱地址' }, { status: 400 });
  try {
    const [result] = await findCodes(ctx.db, [address], readAfter(ctx.url.searchParams.get('after')));
    return Response.json(result);
  } catch (error) {
    return failure(error);
  }
}

export async function handlePublicExtractCodes(ctx, body) {
  try {
    const payload = body ?? await ctx.readJsonBody();
    const addresses = Array.isArray(payload.addresses) ? payload.addresses.map(normalizeAddress).filter(Boolean) : [];
    if (!addresses.length) return Response.json([]);
    if (addresses.length > 50) return Response.json({ error: 'too many addresses' }, { status: 400 });
    return Response.json(await findCodes(ctx.db, addresses, readAfter(payload.after)));
  } catch (error) {
    return failure(error);
  }
}
