import { generateRandomId } from '../commonUtils.js';
import { checkMailboxOwnership } from '../database.js';
import { drawAddresses, insertMailboxes } from '../mailboxCreation.js';
import { generateHumanNamePrefix } from '../nameGenerator.js';
import { readInteger, RequestValidationError } from '../requestValidation.js';
import {
  chooseMailboxDomain,
  getDomains,
  MAX_BULK_GENERATE_COUNT_ADMIN,
  MAX_BULK_GENERATE_COUNT_USER,
  normalizeLocalPart,
  resolveExpiresAt,
  validateLocalPart
} from './mailboxUtils.js';

const QUOTA_EXHAUSTED = '已达到邮箱上限';
const NO_ADDRESS = '暂无可用地址，请增加前缀长度或更换域名';

export async function handleGenerate(ctx, body) {
  return generate(ctx, body, false);
}

export async function handleGenerateBulk(ctx, body) {
  return generate(ctx, body, true);
}

async function generate(ctx, body, bulk) {
  try {
    const payload = body ?? await ctx.readJsonBody();
    const next = buildAddressGenerator(payload, getDomains(ctx), bulk);
    const expiresAt = resolveExpiresAt(payload.expiry);
    const count = bulk ? readInteger(payload.count, {
      name: 'count', min: 1, max: MAX_BULK_GENERATE_COUNT_ADMIN
    }) : 1;
    const userId = ctx.isMock ? 0 : await ctx.resolveAdminUserId();
    if (!ctx.isMock && !userId) return new Response('未登录', { status: 401 });
    if (count > MAX_BULK_GENERATE_COUNT_USER && !await canGenerateAdminBatch(ctx, userId)) {
      return new Response(`count必须为 1-${MAX_BULK_GENERATE_COUNT_USER} 的整数`, { status: 400 });
    }

    const { created, quota, failure } = await generateAddresses(ctx, { userId, expiresAt, next, count });
    const reason = failure || (quota && quota.used >= quota.limit ? QUOTA_EXHAUSTED : NO_ADDRESS);
    if (!bulk) {
      if (!created.length) return new Response(reason, { status: 400 });
      return Response.json({ address: created[0].address, quota });
    }

    const failed = Array.from({ length: count - created.length }, (_, i) => ({
      index: created.length + i, reason
    }));
    return Response.json({
      total: count, successCount: created.length, failedCount: failed.length, created, failed, quota
    });
  } catch (error) {
    return creationError(error);
  }
}

async function canGenerateAdminBatch(ctx, userId) {
  if (ctx.isMock || ctx.isStrictAdmin()) return true;
  const { results } = await ctx.db.prepare('SELECT role FROM users WHERE id = ?').bind(userId).all();
  return results[0]?.role?.toLowerCase() === 'admin';
}

function buildAddressGenerator(payload, domains, bulk) {
  const mode = payload.prefix_mode ?? payload.prefixMode ?? 'random';
  if (mode === 'custom') {
    throw new RequestValidationError(bulk ? '自定义前缀模式不支持批量生成' : '自定义前缀请使用创建邮箱接口');
  }
  if (mode !== 'random' && mode !== 'name') throw new RequestValidationError('无效的前缀模式');
  const length = readInteger(payload.length, { name: 'length', min: 4, max: 32, defaultValue: 12 });
  const prefix = mode === 'name' ? generateHumanNamePrefix : generateRandomId;
  return () => `${prefix(length)}@${chooseMailboxDomain(payload, domains)}`;
}

async function generateAddresses(ctx, { userId, expiresAt, next, count }) {
  const created = [];
  const seen = new Set();
  let quota;
  for (let attempt = 0; attempt < 4 && created.length < count; attempt++) {
    const addresses = drawAddresses(count - created.length, next, seen);
    if (!addresses.length) break;
    try {
      const result = ctx.isMock
        ? { rows: addresses.map(address => ({ address })) }
        : await insertMailboxes(ctx.db, addresses, { userId, expiresAt });
      for (const { address } of result.rows) created.push({ address, expires: expiresAt });
      quota = result.quota;
      if (quota && quota.used >= quota.limit) break;
    } catch (error) {
      if (!created.length) throw error;
      // A previous transaction committed. Report it even if the request for
      // replacement candidates failed, and don't retry an ambiguous write.
      console.error('补充可用邮箱失败:', error);
      return { created, quota, failure: '创建结果未确认，请刷新邮箱列表核对' };
    }
  }
  return { created, quota };
}

export async function handleCreate(ctx, body) {
  try {
    const payload = body ?? await ctx.readJsonBody();
    const local = normalizeLocalPart(payload);
    const validation = validateLocalPart(local);
    if (validation) return validation;

    const domain = chooseMailboxDomain(payload, getDomains(ctx));
    const address = `${local}@${domain}`.toLowerCase();
    const expiresAt = resolveExpiresAt(payload.expiry);
    if (ctx.isMock) return Response.json({ address, expires: expiresAt });

    const userId = await ctx.resolveAdminUserId();
    if (!userId) return new Response('未登录', { status: 401 });
    const { rows, quota } = await insertMailboxes(ctx.db, [address], { userId, expiresAt });
    if (rows.length) return Response.json({ address, quota });

    // A conflict is exceptional. Only this path needs the ownership-specific
    // message; pre-checking every INSERT would add a race and a round trip.
    const ownership = await checkMailboxOwnership(ctx.db, address, userId);
    if (!ownership.exists) return new Response('已达到邮箱创建上限', { status: 429 });
    const message = ownership.ownedByUser
      ? '邮箱地址已存在，使用其他地址'
      : '邮箱地址已被占用，请向管理员申请或使用其他地址';
    return new Response(message, { status: 409 });
  } catch (error) {
    return creationError(error);
  }
}

function creationError(error) {
  if (error instanceof RequestValidationError) return new Response(error.message, { status: 400 });
  console.error('创建邮箱失败:', error);
  return new Response('创建失败', { status: 500 });
}
