import {
  getCachedMailboxId,
  getCachedSystemStat,
  invalidateSystemStatCache,
  updateMailboxIdCache
} from './cacheHelper.js';
import { insertMailboxes } from './mailboxCreation.js';

// Injection can create an unassigned mailbox. User-facing creation must use
// insertMailboxes instead: it never treats a pre-existing address as a success.
export async function getOrCreateMailboxId(db, address, options = {}) {
  const normalized = normalizeMailboxAddress(address);
  const { localPart, domain } = parseMailboxAddress(normalized);
  const expiresAt = normalizeOptionalD1Timestamp(options.expiresAt);
  const userId = Number(options.createdByUserId || 0);
  if (userId) {
    const { rows } = await insertMailboxes(db, [normalized], { userId, expiresAt });
    if (rows.length) return rows[0].id;
    const existing = await checkMailboxOwnership(db, normalized, userId);
    if (!existing.exists) throw new Error('已达到邮箱上限');
    if (!existing.ownedByUser) throw new Error('邮箱已被占用');
    return existing.mailboxId;
  }

  const { results } = await db.prepare(`
    INSERT INTO mailboxes (address, local_part, domain, last_accessed_at, expires_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(address) DO UPDATE SET last_accessed_at = CURRENT_TIMESTAMP
    RETURNING id
  `).bind(normalized, localPart, domain, expiresAt).all();
  const id = results[0].id;
  updateMailboxIdCache(db, normalized, id);
  invalidateSystemStatCache(db, 'total_mailboxes');
  return id;
}

function normalizeMailboxAddress(address) {
  const normalized = String(address || '').trim().toLowerCase();
  if (!normalized) throw new Error('无效的邮箱地址');
  return normalized;
}

function parseMailboxAddress(address) {
  const at = address.indexOf('@');
  const localPart = at > 0 && at < address.length - 1 ? address.slice(0, at) : '';
  const domain = at > 0 && at < address.length - 1 ? address.slice(at + 1) : '';
  if (!localPart || !domain) throw new Error('无效的邮箱地址');
  return { localPart, domain };
}

function normalizeOptionalD1Timestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return formatD1Timestamp(value);
  if (typeof value === 'number' && Number.isFinite(value)) return formatD1Timestamp(new Date(value));

  const text = String(value || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return text;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? text : formatD1Timestamp(new Date(ms));
}

function formatD1Timestamp(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export async function getMailboxIdForReceive(db, address) {
  const normalized = String(address || '').trim().toLowerCase();
  if (!normalized || !isValidMailboxAddress(normalized)) return null;

  const { results } = await db.prepare(`
    UPDATE mailboxes SET last_accessed_at = CURRENT_TIMESTAMP
    WHERE address = ? AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
    RETURNING id
  `).bind(normalized).all();
  const id = results[0]?.id;
  if (!id) return null;
  updateMailboxIdCache(db, normalized, id);
  return id;
}

function isValidMailboxAddress(address) {
  try {
    parseMailboxAddress(address);
    return true;
  } catch (_) {
    return false;
  }
}

export async function getMailboxIdByAddress(db, address) {
  return getCachedMailboxId(db, address);
}

export async function checkMailboxOwnership(db, address, userId = null) {
  const normalized = String(address || '').trim().toLowerCase();
  if (!normalized) return { exists: false, ownedByUser: false, mailboxId: null };
  const { results } = await db.prepare(`
    SELECT m.id, EXISTS(
      SELECT 1 FROM user_mailboxes um WHERE um.user_id = ? AND um.mailbox_id = m.id
    ) AS owned
    FROM mailboxes m WHERE m.address = ?
  `).bind(userId, normalized).all();
  const row = results[0];
  return { exists: !!row, ownedByUser: !!row?.owned, mailboxId: row?.id ?? null };
}

export async function toggleMailboxPin(db, address, userId) {
  const normalized = normalizeMailboxAddress(address);
  const uid = Number(userId || 0);
  if (!uid) throw new Error('未登录');
  const { results } = await db.prepare(`
    UPDATE user_mailboxes SET is_pinned = 1 - is_pinned
    WHERE user_id = ? AND mailbox_id = (SELECT id FROM mailboxes WHERE address = ?)
    RETURNING is_pinned
  `).bind(uid, normalized).all();
  if (results.length) return results[0];
  const { exists } = await checkMailboxOwnership(db, normalized, uid);
  throw new Error(exists ? '无权操作该邮箱' : '邮箱不存在');
}

export async function getTotalMailboxCount(db) {
  return getCachedSystemStat(db, 'total_mailboxes', async (database) => {
    const result = await database.prepare('SELECT COUNT(*) AS count FROM mailboxes').all();
    return result.results[0].count;
  });
}
