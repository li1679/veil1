import {
  invalidateSystemStatCache,
  invalidateUserQuotaCache,
  updateMailboxIdCache,
  userQuotaStatement
} from './cacheHelper.js';

// Evaluated by SQLite inside the write, never from a pre-request cache. In
// particular, lowering the quota below current usage must not yield LIMIT -1.
export const AVAILABLE_SLOTS = `COALESCE((
  SELECT MAX(0, mailbox_limit - (SELECT COUNT(*) FROM user_mailboxes WHERE user_id = users.id))
  FROM users WHERE id = ?
), 0)`;

// Addresses are validated and normalized at the handler boundary. json_each
// keeps the number of bindings constant even for a 100-address request.
export function prepareMailboxInsert(db, addresses, { userId, expiresAt, requireAll = false }) {
  const args = [userId || null, expiresAt ?? null, JSON.stringify(addresses)];
  let limit = '';
  if (userId) {
    args.push(userId);
    limit = `LIMIT ${AVAILABLE_SLOTS}`;
    if (requireAll) {
      limit = `LIMIT CASE WHEN ${AVAILABLE_SLOTS} >= ? THEN ? ELSE 0 END`;
      args.push(addresses.length, addresses.length);
    }
  }

  // Public API batches have no partial-failure field: a conflict must roll
  // them back. Regular batches return exactly the inserted rows, in any order.
  return db.prepare(`
    INSERT INTO mailboxes (address, local_part, domain, created_by_user_id, last_accessed_at, expires_at)
    SELECT value, substr(value, 1, instr(value, '@') - 1), substr(value, instr(value, '@') + 1),
           ?, CURRENT_TIMESTAMP, ?
    FROM json_each(?) WHERE true ORDER BY key
    ${limit}
    ${requireAll ? '' : 'ON CONFLICT(address) DO NOTHING'}
    RETURNING id, address, created_at
  `).bind(...args);
}

export async function insertMailboxes(db, addresses, options) {
  const insert = prepareMailboxInsert(db, addresses, options);
  const { userId } = options;
  let rows, quota;
  if (userId) {
    const [created, after] = await db.batch([insert, userQuotaStatement(db, userId)]);
    if (!after.results.length) throw new Error('用户不存在');
    rows = created.results;
    quota = after.results[0];
    invalidateUserQuotaCache(db, userId);
  } else {
    rows = (await insert.all()).results;
  }

  if (rows.length) invalidateSystemStatCache(db, 'total_mailboxes');
  const byAddress = new Map();
  for (const row of rows) {
    updateMailboxIdCache(db, row.address, row.id);
    byAddress.set(row.address, row);
  }
  return { rows: addresses.map(address => byAddress.get(address)).filter(Boolean), quota };
}

// A short human-name mode has a finite pool. Don't spend unbounded CPU trying
// to draw more distinct names than exist, or count a duplicate as a success.
export function drawAddresses(count, next, seen = new Set()) {
  const addresses = [];
  for (let i = 0; i < count * 5 + 15 && addresses.length < count; i++) {
    const address = next().toLowerCase();
    if (seen.has(address)) continue;
    seen.add(address);
    addresses.push(address);
  }
  return addresses;
}
