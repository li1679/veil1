import { buildMockMailboxes } from '../mockData.js';
import { toSearchLike } from './mailboxUtils.js';

export async function handleListMailboxes(ctx) {
  const query = readMailboxListQuery(ctx.url);
  if (ctx.isMock) {
    return Response.json(buildMockMailboxes(query.limit, query.offset, ctx.mailDomains));
  }

  try {
    if (ctx.isStrictAdmin() && !query.ownOnly) {
      return await listAllMailboxes(ctx, query);
    }
    return await listOwnedMailboxes(ctx, query);
  } catch (error) {
    console.error('查询邮箱列表失败:', error);
    return new Response('查询邮箱列表失败', { status: 500 });
  }
}

function readMailboxListQuery(url) {
  const scope = String(url.searchParams.get('scope') || '').trim().toLowerCase();
  return {
    limit: Math.max(1, Math.min(parseInt(url.searchParams.get('limit'), 10) || 10, 100)),
    offset: Math.max(parseInt(url.searchParams.get('offset'), 10) || 0, 0),
    q: String(url.searchParams.get('q') || '').trim().toLowerCase(),
    domain: String(url.searchParams.get('domain') || '').trim().toLowerCase(),
    canLoginParam: String(url.searchParams.get('can_login') || '').trim(),
    createdByUserId: Number(String(url.searchParams.get('created_by') || '').trim() || 0),
    creator: (url.searchParams.get('creator') || '').trim().toLowerCase(),
    ownOnly: scope === 'own' || scope === 'mine' || scope === 'self'
  };
}

async function listAllMailboxes(ctx, query) {
  const payload = ctx.getJwtPayload();
  const adminUid = Number(payload?.userId || 0);
  const filters = buildMailboxFilters(query);
  const listBindParams = [adminUid || ctx.adminName, ...filters.params, query.limit, query.offset];
  const list = ctx.db.prepare(`
    WITH page AS (
      SELECT m.id, m.address, m.created_at, m.expires_at, COALESCE(m.remark, '') AS remark,
             COALESCE(um.is_pinned, 0) AS is_pinned, m.created_by_user_id,
             CASE WHEN (m.password_hash IS NULL OR m.password_hash = '') THEN 1 ELSE 0 END AS password_is_default,
             COALESCE(m.can_login, 0) AS can_login
      FROM mailboxes m
      LEFT JOIN user_mailboxes um ON um.mailbox_id = m.id
        AND um.user_id = ${adminUid ? '?' : '(SELECT id FROM users WHERE username = ?)'}
      ${filters.whereClause}
      ORDER BY is_pinned DESC, m.created_at DESC, m.id DESC
      LIMIT ? OFFSET ?
    )
    SELECT page.*, COALESCE(cu.username, '') AS created_by_username,
           (SELECT COUNT(*) FROM messages WHERE mailbox_id = page.id) AS email_count
    FROM page LEFT JOIN users cu ON cu.id = page.created_by_user_id
    ORDER BY page.is_pinned DESC, page.created_at DESC, page.id DESC
  `).bind(...listBindParams);
  const count = ctx.db.prepare(`SELECT COUNT(*) AS total FROM mailboxes m ${filters.whereClause}`);
  const [page, totals] = await ctx.db.batch([list, filters.params.length ? count.bind(...filters.params) : count]);
  const results = page.results;
  const total = Number(totals.results[0].total);
  return Response.json({
    mailboxes: results,
    pagination: buildPagination(query, total, results || [])
  });
}

function buildMailboxFilters(query, baseConditions = [], baseParams = [], includeCreatedBy = true) {
  const conditions = [...baseConditions];
  const params = [...baseParams];
  if (query.q) {
    conditions.push('m.address LIKE ?');
    params.push(toSearchLike(query.q));
  }
  if (query.domain) {
    conditions.push('m.domain = ?');
    params.push(query.domain);
  }
  if (query.canLoginParam === 'true') conditions.push('m.can_login = 1');
  else if (query.canLoginParam === 'false') conditions.push('m.can_login = 0');
  if (includeCreatedBy && query.createdByUserId > 0) {
    conditions.push('m.created_by_user_id = ?');
    params.push(query.createdByUserId);
  } else if (includeCreatedBy && query.creator) {
    conditions.push('m.created_by_user_id IN (SELECT id FROM users WHERE instr(username, ?) > 0)');
    params.push(query.creator);
  }
  return {
    whereClause: conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '',
    params
  };
}

function buildPagination(query, total, rows) {
  const safeLimit = Math.max(1, query.limit);
  return {
    total,
    limit: query.limit,
    offset: query.offset,
    page: Math.floor(query.offset / safeLimit) + 1,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    hasMore: query.offset + rows.length < total
  };
}

async function listOwnedMailboxes(ctx, query) {
  const uid = await resolveOwnedUserId(ctx);
  if (!uid) return Response.json([]);

  const filters = buildMailboxFilters(query, ['um.user_id = ?'], [uid], false);
  const bindParams = [...filters.params, query.limit, query.offset];
  const { results } = await ctx.db.prepare(`
    SELECT m.id, m.address, m.created_at, m.expires_at, COALESCE(m.remark, '') AS remark, um.is_pinned,
           CASE WHEN (m.password_hash IS NULL OR m.password_hash = '') THEN 1 ELSE 0 END AS password_is_default,
           COALESCE(m.can_login, 0) AS can_login,
           (SELECT COUNT(1) FROM messages WHERE mailbox_id = m.id) AS email_count
    FROM user_mailboxes um
    JOIN mailboxes m ON m.id = um.mailbox_id
    ${filters.whereClause}
    ORDER BY um.is_pinned DESC, m.created_at DESC, m.id DESC
    LIMIT ? OFFSET ?
  `).bind(...bindParams).all();
  return Response.json(results || []);
}

async function resolveOwnedUserId(ctx) {
  const payload = ctx.getJwtPayload();
  let uid = Number(payload?.userId || 0);
  if (uid || !ctx.isStrictAdmin()) return uid;

  const adminName = String(ctx.adminName || payload?.username || '').trim().toLowerCase();
  if (!adminName) return 0;
  const { results } = await ctx.db.prepare('SELECT id FROM users WHERE username = ? LIMIT 1').bind(adminName).all();
  return Number(results?.[0]?.id || 0);
}
