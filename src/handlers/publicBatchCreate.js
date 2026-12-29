import { generateRandomId } from '../commonUtils.js';
import { drawAddresses, insertMailboxes } from '../mailboxCreation.js';
import { readInteger, RequestValidationError } from '../requestValidation.js';
import { MAILBOX_LOCAL_PATTERN } from './mailboxUtils.js';

export async function handlePublicBatchCreateEmails(ctx, body) {
  try {
    const payload = body ?? await ctx.readJsonBody();
    const request = buildBatchCreateRequest(ctx, payload);
    const userId = ctx.isStrictAdmin() ? await ctx.resolveAdminUserId() : null;
    const emails = await createPublicEmails(ctx.db, request, userId);
    return Response.json({ emails });
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error('批量创建邮箱失败:', error);
    return Response.json({ error: '创建邮箱失败' }, { status: 500 });
  }
}

function buildBatchCreateRequest(ctx, payload) {
  const count = readInteger(payload.count, { name: 'count', min: 1, max: 20, defaultValue: 1 });
  const expiryDays = readInteger(payload.expiryDays, { name: 'expiryDays', min: 1, max: 30, defaultValue: 7 });
  const domain = choosePublicDomain(ctx.availableDomains, payload.domain);
  const basePrefix = readValidPrefix(payload.prefix);
  if (count > 1 && basePrefix.length > 58) throw new RequestValidationError('批量创建时邮箱前缀最多58位');
  return {
    count, domain, basePrefix,
    expiresAt: ctx.formatD1Timestamp(Date.now() + expiryDays * 86400000)
  };
}

function choosePublicDomain(domains, preferredDomain) {
  if (!domains.length) throw new RequestValidationError('未配置邮箱域名');
  if (preferredDomain === undefined) return domains[0];
  if (typeof preferredDomain !== 'string') throw new RequestValidationError('邮箱域名必须为字符串');
  const normalized = preferredDomain.trim().toLowerCase();
  if (!domains.includes(normalized)) throw new RequestValidationError('无效的邮箱域名');
  return normalized;
}

function readValidPrefix(prefix) {
  if (prefix === undefined || prefix === '') return '';
  if (typeof prefix !== 'string') throw new RequestValidationError('邮箱前缀必须为字符串');
  const requested = prefix.trim().toLowerCase();
  if (!MAILBOX_LOCAL_PATTERN.test(requested)) throw new RequestValidationError('非法邮箱前缀');
  return requested;
}

async function createPublicEmails(db, { count, domain, basePrefix, expiresAt }, userId) {
  const fixed = count === 1 && !!basePrefix;
  const next = () => {
    const suffix = fixed ? '' : generateRandomId(basePrefix ? 6 : 12);
    return `${basePrefix}${suffix}@${domain}`;
  };
  for (let attempt = 0; attempt < 20; attempt++) {
    const addresses = drawAddresses(count, next);
    if (addresses.length < count) break;
    try {
      const { rows } = await insertMailboxes(db, addresses, { userId, expiresAt, requireAll: true });
      if (!rows.length) throw new RequestValidationError('邮箱配额不足');
      return rows.map(row => ({ address: row.address, expiresAt, createdAt: row.created_at }));
    } catch (error) {
      // The whole INSERT was rolled back; never retry an ambiguous write.
      if (!/UNIQUE constraint failed: mailboxes\.address/i.test(error.message)) throw error;
      if (fixed) throw new RequestValidationError('邮箱地址已存在');
    }
  }
  throw new RequestValidationError('无法生成足够的可用邮箱，请更换前缀');
}
