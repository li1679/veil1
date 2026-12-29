import { invalidateSystemStatCache, invalidateUserQuotaCache, updateMailboxIdCache } from './cacheHelper.js';
import { AVAILABLE_SLOTS, prepareMailboxInsert } from './mailboxCreation.js';
import { checkMailboxOwnership } from './mailboxRepository.js';

export async function createUser(db, {
  username,
  name = '',
  passwordHash = null,
  role = 'user',
  mailboxLimit = 10,
  canSend = 0,
  status = 'Active'
}) {
  const uname = String(username || '').trim().toLowerCase();
  if (!uname) throw new Error('用户名不能为空');

  const { results } = await db.prepare(`
    INSERT INTO users (username, name, password_hash, role, can_send, mailbox_limit, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    RETURNING id, username, name, role, can_send, mailbox_limit, status, created_at
  `).bind(uname, normalizeUserName(name, uname), passwordHash, role, canSend ? 1 : 0,
    Number(mailboxLimit), normalizeUserStatus(status)).all();
  return results[0];
}

function normalizeUserStatus(status) {
  return String(status || '').trim().toLowerCase() === 'inactive' ? 'Inactive' : 'Active';
}

function normalizeUserName(name, username) {
  const trimmed = String(name || '').trim();
  return trimmed || String(username || '').trim().toLowerCase();
}

export async function updateUser(db, userId, fields) {
  const nextFields = normalizeUserFields(fields);
  const update = buildUserUpdate(nextFields);
  if (!update) return;

  await db.prepare(`UPDATE users SET ${update.setClauses.join(', ')} WHERE id = ?`)
    .bind(...update.values, userId).run();
  if ('mailbox_limit' in nextFields) invalidateUserQuotaCache(db, userId);
}

function normalizeUserFields(fields) {
  const nextFields = { ...(fields || {}) };
  if ('username' in nextFields) nextFields.username = String(nextFields.username || '').trim().toLowerCase();
  if ('name' in nextFields) nextFields.name = String(nextFields.name || '').trim();
  if ('status' in nextFields) nextFields.status = normalizeUserStatus(nextFields.status);
  return nextFields;
}

function buildUserUpdate(fields) {
  const allowed = ['username', 'name', 'mailbox_limit', 'password_hash', 'can_send', 'status'];
  const setClauses = [];
  const values = [];
  for (const key of allowed) {
    if (key in fields) {
      setClauses.push(`${key} = ?`);
      values.push(fields[key]);
    }
  }
  return setClauses.length ? { setClauses, values } : null;
}

export async function deleteUser(db, userId) {
  await db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
  invalidateUserQuotaCache(db, userId);
}

export async function listUsersWithCounts(db, { limit = 50, offset = 0, sort = 'desc' } = {}) {
  const order = sort === 'asc' ? 'ASC' : 'DESC';
  const { results } = await db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.mailbox_limit, u.can_send, u.status, u.created_at,
           (SELECT COUNT(*) FROM user_mailboxes WHERE user_id = u.id) AS mailbox_count
    FROM users u
    ORDER BY u.created_at ${order}, u.id ${order}
    LIMIT ? OFFSET ?
  `).bind(Math.max(1, Math.min(100, Number(limit) || 50)), Math.max(0, Number(offset) || 0)).all();
  return results;
}

export async function assignMailboxToUser(db, { userId = null, username = null, address, expiresAt }) {
  const normalized = normalizeMailboxAssignmentAddress(address);
  const uid = await resolveUserId(db, { userId, username });

  // Only this explicit admin action may share an existing mailbox. A new
  // mailbox was already bound by the creator trigger in the first statement.
  const [created, assigned] = await db.batch([
    prepareMailboxInsert(db, [normalized], { userId: uid, expiresAt }),
    db.prepare(`
      INSERT INTO user_mailboxes (user_id, mailbox_id)
      SELECT ?, m.id FROM mailboxes m WHERE m.address = ?
        AND NOT EXISTS (SELECT 1 FROM user_mailboxes WHERE user_id = ? AND mailbox_id = m.id)
        AND ${AVAILABLE_SLOTS} > 0
      RETURNING mailbox_id
    `).bind(uid, normalized, uid, uid),
    db.prepare(`
      UPDATE mailboxes SET created_by_user_id = ?
      WHERE address = ? AND created_by_user_id IS NULL
        AND EXISTS (SELECT 1 FROM user_mailboxes WHERE user_id = ? AND mailbox_id = mailboxes.id)
    `).bind(uid, normalized, uid)
  ]);
  const id = created.results[0]?.id || assigned.results[0]?.mailbox_id;
  if (!id && !(await checkMailboxOwnership(db, normalized, uid)).ownedByUser) {
    throw new Error('已达到邮箱上限');
  }
  if (created.results.length) invalidateSystemStatCache(db, 'total_mailboxes');
  if (id) updateMailboxIdCache(db, normalized, id);
  invalidateUserQuotaCache(db, uid);
  return { success: true };
}

function normalizeMailboxAssignmentAddress(address) {
  const normalized = String(address || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(normalized)) throw new Error('邮箱地址无效');
  return normalized;
}

async function resolveUserId(db, { userId = null, username = null }) {
  if (userId) return userId;
  const uname = String(username || '').trim().toLowerCase();
  if (!uname) throw new Error('缺少用户标识');

  const result = await db.prepare('SELECT id FROM users WHERE username = ? LIMIT 1').bind(uname).all();
  if (!result.results?.length) throw new Error('用户不存在');
  return result.results[0].id;
}

export async function getUserMailboxes(db, userId, limit = 100) {
  const sql = `
    SELECT m.id, m.address, m.created_at, um.is_pinned,
           COALESCE(m.can_login, 0) AS can_login
    FROM user_mailboxes um
    JOIN mailboxes m ON m.id = um.mailbox_id
    WHERE um.user_id = ?
    ORDER BY um.is_pinned DESC, m.created_at DESC, m.id DESC
    LIMIT ?
  `;
  const { results } = await db.prepare(sql).bind(userId, Math.min(limit, 200)).all();
  return results || [];
}

export async function unassignMailboxFromUser(db, { userId = null, username = null, address }) {
  const normalized = normalizeMailboxAssignmentAddress(address);
  const uid = await resolveUserId(db, { userId, username });
  const { results } = await db.prepare(`
    DELETE FROM user_mailboxes
    WHERE user_id = ? AND mailbox_id = (SELECT id FROM mailboxes WHERE address = ?)
    RETURNING mailbox_id
  `).bind(uid, normalized).all();
  if (!results.length) {
    const { exists } = await checkMailboxOwnership(db, normalized, uid);
    throw new Error(exists ? '该邮箱未分配给该用户' : '邮箱不存在');
  }
  invalidateUserQuotaCache(db, uid);
  return { success: true };
}
