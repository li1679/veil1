import { extractEmail } from '../commonUtils.js';
import { readInteger, RequestValidationError } from '../requestValidation.js';
import { buildMockEmailDetail, buildMockEmails } from '../mockData.js';
import { buildBatchEmailScope, getMailboxTimeWindow, parseEmailIds } from './emailUtils.js';

export async function handleEmailList(ctx) {
  const mailbox = ctx.url.searchParams.get('mailbox');
  if (!mailbox) return new Response('缺少 mailbox 参数', { status: 400 });
  try {
    if (ctx.isMock) return Response.json(buildMockEmails(6));
    const normalized = extractEmail(mailbox).trim().toLowerCase();
    return await queryEmailList(ctx, normalized);
  } catch (e) {
    if (e instanceof RequestValidationError) return new Response(e.message, { status: 400 });
    console.error('查询邮件失败:', e);
    return new Response('查询邮件失败', { status: 500 });
  }
}

async function queryEmailList(ctx, address) {
  const window = getMailboxTimeWindow(ctx);
  const params = ctx.url.searchParams;
  const limit = Math.min(50, readInteger(params.get('limit') ?? 20, { name: 'limit', min: 1, max: Number.MAX_SAFE_INTEGER }));
  const after = readInteger(params.get('after') ?? 0, { name: 'after', min: 0, max: Number.MAX_SAFE_INTEGER });
  const scope = await mailboxScope(ctx, address);
  if (scope instanceof Response) return scope;
  const { results } = await ctx.db.prepare(`
    SELECT id, sender, subject, received_at, is_read, preview, verification_code
    FROM messages
    WHERE mailbox_id = ${scope.sql}${window.timeFilter}${after ? ' AND id > ?' : ''}
    ORDER BY received_at DESC, id DESC
    LIMIT ?
  `).bind(scope.value, ...window.timeParam, ...(after ? [after] : []), limit).all();
  // Message contents are immutable. Only read state and page membership can change.
  const tag = 'W/"inbox-' + results.map(row => row.id.toString(36) + (row.is_read ? 'r' : 'u')).join('.') + '"';
  const headers = { ETag: tag, 'Cache-Control': 'private, no-store' };
  if (ctx.request.headers.get('If-None-Match') === tag) return new Response(null, { status: 304, headers });
  return Response.json(results, { headers });
}

async function mailboxScope(ctx, address) {
  if (ctx.isStrictAdmin()) return { sql: '(SELECT id FROM mailboxes WHERE address = ?)', value: address };
  const auth = ctx.getAuthContext();
  if (ctx.isMailboxOnly) {
    // The request middleware already checked id, address, login status and expiry.
    if (auth.mailboxAddress !== address || !auth.mailboxId) return new Response('Forbidden', { status: 403 });
    return { sql: '?', value: auth.mailboxId };
  }
  if (!auth.uid) return new Response('Forbidden', { status: 403 });
  const row = await ctx.db.prepare(`
    SELECT m.id, um.user_id FROM mailboxes m
    LEFT JOIN user_mailboxes um ON um.mailbox_id = m.id AND um.user_id = ?
    WHERE m.address = ?
  `).bind(auth.uid, address).first();
  if (!row) return Response.json([]);
  if (!row.user_id) return new Response('无权访问此邮箱', { status: 403 });
  return { sql: '?', value: row.id };
}

export async function handleBatchEmails(ctx) {
  try {
    const ids = parseEmailIds(ctx.url.searchParams.get('ids'));
    if (!ids.length) return Response.json([]);
    if (ids.length > 50) return new Response('单次最多查询50封邮件', { status: 400 });
    if (ctx.isMock) return Response.json(ids.map((id) => buildMockEmailDetail(id)));
    const access = validateBatchAccess(ctx);
    if (access) return access;
    return await queryBatchEmails(ctx, ids);
  } catch (error) {
    console.error('批量查询邮件失败:', error);
    return new Response('批量查询失败', { status: 500 });
  }
}

function validateBatchAccess(ctx) {
  const auth = ctx.getAuthContext();
  if (ctx.isStrictAdmin()) return null;
  if (auth.role === 'mailbox' && !auth.mailboxId) return new Response('Forbidden', { status: 403 });
  if (auth.role !== 'mailbox' && !auth.uid) return new Response('Forbidden', { status: 403 });
  return null;
}

async function queryBatchEmails(ctx, ids) {
  const scope = buildBatchEmailScope(ctx, ids);
  const { results } = await ctx.db.prepare(`
    SELECT msg.id as id, msg.sender as sender, msg.to_addrs as to_addrs, msg.subject as subject,
           msg.verification_code as verification_code, msg.preview as preview, msg.r2_bucket as r2_bucket,
           msg.r2_object_key as r2_object_key, msg.received_at as received_at, msg.is_read as is_read
    ${scope.fromSql}
  `).bind(...scope.bindArgs).all();
  return Response.json(results || []);
}
