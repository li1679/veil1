import { getMailboxIdByAddress, toggleMailboxPin } from '../database.js';
import { encryptMailboxPassword } from '../cryptoUtils.js';
import { readBoolean, RequestValidationError } from '../requestValidation.js';
import {
  MAX_BATCH_MAILBOXES,
  MAX_REMARK_LENGTH,
  validateMailboxPassword
} from './mailboxUtils.js';

export async function handleResetMailboxPassword(ctx) {
  if (ctx.isMock) return Response.json({ success: true, mock: true });
  if (!ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });

  try {
    const address = readSearchAddress(ctx);
    if (!address) return new Response('缺少 address 参数', { status: 400 });
    await ctx.db.prepare('UPDATE mailboxes SET password_hash = NULL, password_enc = NULL WHERE address = ?').bind(address).run();
    return Response.json({ success: true });
  } catch (_) {
    return new Response('重置失败', { status: 500 });
  }
}

export async function handleUpdateMailboxRemark(ctx, body) {
  if (ctx.isMock) return new Response('演示模式不可操作', { status: 403 });
  if (!ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });

  try {
    const payload = body ?? await ctx.readJsonBody();
    const address = String(payload.address || '').trim().toLowerCase();
    const remark = String(payload.remark ?? '').trim();
    if (!address) return new Response('缺少 address 参数', { status: 400 });
    if (remark.length > MAX_REMARK_LENGTH) return new Response('备注最多200字', { status: 400 });
    const result = await ctx.db.prepare('UPDATE mailboxes SET remark = ? WHERE address = ?')
      .bind(remark ? remark : null, address).run();
    if (!result.meta.changes) return new Response('邮箱不存在', { status: 404 });
    return Response.json({ success: true, remark });
  } catch (e) {
    return new Response('操作失败: ' + e.message, { status: 500 });
  }
}

export async function handleToggleMailboxPin(ctx) {
  if (ctx.isMock) return new Response('演示模式不可操作', { status: 403 });

  const address = ctx.url.searchParams.get('address');
  if (!address) return new Response('缺少 address 参数', { status: 400 });
  try {
    const uid = await ctx.resolveAdminUserId();
    if (!uid) return new Response('未登录', { status: 401 });
    return Response.json({ success: true, ...(await toggleMailboxPin(ctx.db, address, uid)) });
  } catch (e) {
    return new Response('操作失败: ' + String(e?.message || e || '操作失败'), { status: statusFromMailboxError(e) });
  }
}

export async function handleToggleMailboxLogin(ctx, body) {
  if (ctx.isMock) return new Response('演示模式不可操作', { status: 403 });
  if (!ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });

  try {
    const payload = body ?? await ctx.readJsonBody();
    const address = String(payload.address || '').trim().toLowerCase();
    const canLogin = readBoolean(payload.can_login, 'can_login');
    if (!address) return new Response('缺少 address 参数', { status: 400 });
    const result = await ctx.db.prepare('UPDATE mailboxes SET can_login = ? WHERE address = ?').bind(canLogin ? 1 : 0, address).run();
    if (!result.meta.changes) return new Response('邮箱不存在', { status: 404 });
    return Response.json({ success: true, can_login: canLogin });
  } catch (e) {
    if (e instanceof RequestValidationError) return new Response(e.message, { status: 400 });
    return new Response('操作失败: ' + e.message, { status: 500 });
  }
}

export async function handleChangeMailboxPassword(ctx, body) {
  if (ctx.isMock) return new Response('演示模式不可操作', { status: 403 });
  if (!ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });

  try {
    const payload = body ?? await ctx.readJsonBody();
    const address = String(payload.address || '').trim().toLowerCase();
    const newPassword = payload.new_password;
    if (!address) return new Response('缺少 address 参数', { status: 400 });
    const validation = validateMailboxPassword(newPassword);
    if (validation) return validation;
    if (!await mailboxExists(ctx, address)) return new Response('邮箱不存在', { status: 404 });

    await setMailboxPassword(ctx, address, newPassword);
    return Response.json({ success: true });
  } catch (e) {
    return new Response('操作失败: ' + e.message, { status: 500 });
  }
}

export async function handleBatchToggleLogin(ctx, body) {
  if (ctx.isMock) return new Response('演示模式不可操作', { status: 403 });
  if (!ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });

  try {
    const payload = body ?? await ctx.readJsonBody();
    const prepared = prepareBatchTogglePayload(payload);
    if (prepared instanceof Response) return prepared;

    const { addressMap, failures, canLogin } = prepared;
    const { results } = await ctx.db.prepare(`
      UPDATE mailboxes SET can_login = ?
      WHERE address IN (SELECT value FROM json_each(?)) RETURNING address
    `).bind(canLogin ? 1 : 0, JSON.stringify([...addressMap.keys()])).all();
    const updated = new Set(results.map(row => row.address));
    const successes = [];
    for (const address of addressMap.keys()) {
      if (updated.has(address)) successes.push({ address, success: true, updated: true });
      else failures.push({ address, success: false, error: '邮箱不存在' });
    }
    return Response.json({
      success: !failures.length, total: payload.addresses.length,
      success_count: successes.length, fail_count: failures.length, results: [...failures, ...successes]
    });
  } catch (e) {
    if (e instanceof RequestValidationError) return new Response(e.message, { status: 400 });
    return new Response('操作失败: ' + e.message, { status: 500 });
  }
}

function prepareBatchTogglePayload(payload) {
  const addresses = payload.addresses || [];
  if (!Array.isArray(addresses) || addresses.length === 0) return new Response('缺少 addresses 参数或地址列表为空', { status: 400 });
  if (addresses.length > MAX_BATCH_MAILBOXES) return new Response('单次最多处理100个邮箱', { status: 400 });

  const addressMap = new Map();
  const failures = [];
  for (const address of addresses) {
    const normalizedAddress = String(address || '').trim().toLowerCase();
    if (!normalizedAddress) failures.push({ address, success: false, error: '地址为空' });
    else if (addressMap.has(normalizedAddress)) failures.push({ address, success: false, error: '地址重复' });
    else addressMap.set(normalizedAddress, address);
  }
  return { addressMap, failures, canLogin: readBoolean(payload.can_login, 'can_login') };
}


export async function handleBatchDeleteMailboxes(ctx, body) {
  if (ctx.isMock || !ctx.isStrictAdmin()) return new Response('Forbidden', { status: 403 });
  const { ids } = body ?? await ctx.readJsonBody();
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BATCH_MAILBOXES ||
      new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return Response.json({ error: 'ids 必须包含 1–100 个不重复的邮箱数字 ID' }, { status: 400 });
  }
  try {
    // Target immutable ids so a re-created address is not deleted. The message
    // trigger queues object deletion in this same transaction.
    const keys = JSON.stringify(ids);
    const [owners, , deleted] = await ctx.db.batch([
      ctx.db.prepare('DELETE FROM user_mailboxes WHERE mailbox_id IN (SELECT value FROM json_each(?)) RETURNING user_id').bind(keys),
      ctx.db.prepare('DELETE FROM messages WHERE mailbox_id IN (SELECT value FROM json_each(?))').bind(keys),
      ctx.db.prepare('DELETE FROM mailboxes WHERE id IN (SELECT value FROM json_each(?)) RETURNING id, address').bind(keys)
    ]);
    const { invalidateMailboxCache, invalidateSystemStatCache, invalidateUserQuotaCache } = await import('../cacheHelper.js');
    for (const row of owners.results) invalidateUserQuotaCache(ctx.db, row.user_id);
    for (const row of deleted.results) invalidateMailboxCache(ctx.db, row.address);
    invalidateSystemStatCache(ctx.db, 'total_mailboxes');
    const removed = new Set(deleted.results.map(row => row.id));
    const results = ids.map(id => removed.has(id)
      ? { id, success: true } : { id, success: false, error: '邮箱不存在' });
    return Response.json({
      total: ids.length, success: removed.size === ids.length, success_count: removed.size,
      fail_count: ids.length - removed.size, results
    });
  } catch (error) {
    console.error('Bulk mailbox deletion failed', error.message);
    return Response.json({ error: '批量删除失败' }, { status: 500 });
  }
}

export async function handleDeleteMailbox(ctx) {
  if (ctx.isMock) return new Response('演示模式不可删除', { status: 403 });

  try {
    const target = await resolveDeleteTarget(ctx);
    if (target instanceof Response) return target;

    const authorization = await authorizeMailboxDeletion(ctx, target);
    if (authorization instanceof Response) return authorization;

    const result = await executeMailboxDeletion(ctx, target, authorization);
    await invalidateDeletionCaches(ctx.db, target, authorization, result.deleted);
    return Response.json({ success: true, deleted: result.deleted, unassigned: result.unassigned });
  } catch (_) {
    return new Response('删除失败', { status: 500 });
  }
}

async function resolveDeleteTarget(ctx) {
  const normalized = String(ctx.url.searchParams.get('address') || '').trim().toLowerCase();
  if (!normalized) return new Response('缺少 address 参数', { status: 400 });

  const mailboxId = await getMailboxIdByAddress(ctx.db, normalized);
  if (!mailboxId) {
    return new Response(JSON.stringify({ success: false, message: '邮箱不存在' }), { status: 404 });
  }
  const { results } = await ctx.db.prepare('SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?').bind(mailboxId).all();
  return { address: normalized, mailboxId, ownerIds: (results || []).map((row) => row.user_id).filter(Boolean) };
}

async function authorizeMailboxDeletion(ctx, target) {
  const payload = ctx.getJwtPayload();
  const role = String(payload?.role || '');
  const uid = Number(payload?.userId || 0);
  const strict = ctx.isStrictAdmin();
  if (strict) return { strict, uid };
  if (!uid || (role !== 'admin' && role !== 'user')) return new Response('Forbidden', { status: 403 });

  const own = await ctx.db.prepare('SELECT 1 FROM user_mailboxes WHERE user_id = ? AND mailbox_id = ? LIMIT 1')
    .bind(uid, target.mailboxId).all();
  if (!own?.results?.length) return new Response('Forbidden', { status: 403 });
  return { strict, uid };
}

async function executeMailboxDeletion(ctx, target, authorization) {
  if (authorization.strict) {
    const results = await ctx.db.batch([
      ctx.db.prepare('DELETE FROM user_mailboxes WHERE mailbox_id = ?').bind(target.mailboxId),
      ctx.db.prepare('DELETE FROM messages WHERE mailbox_id = ?').bind(target.mailboxId),
      ctx.db.prepare('DELETE FROM mailboxes WHERE id = ?').bind(target.mailboxId)
    ]);
    return { deleted: (results[2]?.meta?.changes || 0) > 0, unassigned: false };
  }

  const results = await ctx.db.batch([
    ctx.db.prepare('DELETE FROM user_mailboxes WHERE user_id = ? AND mailbox_id = ?').bind(authorization.uid, target.mailboxId),
    ctx.db.prepare('DELETE FROM messages WHERE mailbox_id = ? AND NOT EXISTS (SELECT 1 FROM user_mailboxes WHERE mailbox_id = ?)').bind(target.mailboxId, target.mailboxId),
    ctx.db.prepare('DELETE FROM mailboxes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM user_mailboxes WHERE mailbox_id = ?)').bind(target.mailboxId, target.mailboxId)
  ]);
  return { deleted: (results[2]?.meta?.changes || 0) > 0, unassigned: true };
}

async function invalidateDeletionCaches(db, target, authorization, deleted) {
  const { invalidateMailboxCache, invalidateUserQuotaCache, invalidateSystemStatCache } = await import('../cacheHelper.js');
  if (deleted) {
    invalidateMailboxCache(db, target.address);
    invalidateSystemStatCache(db, 'total_mailboxes');
  }
  if (authorization.strict) target.ownerIds.forEach((id) => invalidateUserQuotaCache(db, id));
  else if (authorization.uid) invalidateUserQuotaCache(db, authorization.uid);
}

async function mailboxExists(ctx, address) {
  const { results } = await ctx.db.prepare('SELECT id FROM mailboxes WHERE address = ?').bind(address).all();
  return Boolean(results?.length);
}

function readSearchAddress(ctx) {
  return String(ctx.url.searchParams.get('address') || '').trim().toLowerCase();
}

function statusFromMailboxError(error) {
  const msg = String(error?.message || error || '操作失败');
  if (msg.includes('未登录')) return 401;
  if (msg.includes('无权')) return 403;
  if (msg.includes('不存在')) return 404;
  return 500;
}

async function setMailboxPassword(ctx, address, newPassword) {
  const { hashPassword } = await import('../authentication.js');
  const newPasswordHash = await hashPassword(newPassword);
  const newPasswordEnc = await encryptMailboxPassword(newPassword, ctx.passwordEncryptionKey);
  await ctx.db.prepare('UPDATE mailboxes SET password_hash = ?, password_enc = ? WHERE address = ?')
    .bind(newPasswordHash, newPasswordEnc, address).run();
}
