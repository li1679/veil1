import { loadInlineAttachment } from '../emailMimeArchive.js';

export async function handleEmailDownload(ctx) {
  if (ctx.isMock) return new Response('演示模式不可下载', { status: 403 });
  const id = ctx.path.split('/')[3];
  const access = await ctx.ensureMessageAccess(id);
  if (access) return access;

  const objectKey = await loadMessageObjectKey(ctx, id);
  if (!objectKey) return new Response('未找到对象', { status: 404 });
  try {
    if (!ctx.r2) return new Response('R2 未绑定', { status: 500 });
    const obj = await ctx.r2.get(objectKey);
    if (!obj) return new Response('对象不存在', { status: 404 });
    return new Response(obj.body, { headers: buildDownloadHeaders(objectKey) });
  } catch (_) {
    return new Response('下载失败', { status: 500 });
  }
}

function buildDownloadHeaders(objectKey) {
  const headers = new Headers({ 'Content-Type': 'message/rfc822' });
  headers.set('Content-Disposition', 'attachment; filename="' + String(objectKey).split('/').pop() + '"');
  return headers;
}

export async function handleInlineEmailAsset(ctx) {
  if (ctx.isMock) return new Response('演示模式不可访问内嵌资源', { status: 403 });
  const params = readInlineParams(ctx.path);
  if (!params) return new Response('缺少参数', { status: 400 });

  try {
    const access = await ctx.ensureMessageAccess(params.emailId);
    if (access) return access;
    const objectKey = await loadMessageObjectKey(ctx, params.emailId);
    if (!objectKey) return new Response('未找到资源', { status: 404 });
    const attachment = await loadInlineAttachment(ctx, objectKey, params.cid);
    if (!attachment?.bytes?.length) return new Response('未找到资源', { status: 404 });
    return new Response(attachment.bytes, { headers: buildInlineHeaders(attachment) });
  } catch (error) {
    console.error('加载内嵌资源失败:', error);
    return new Response('加载资源失败', { status: 500 });
  }
}

function readInlineParams(path) {
  const parts = path.split('/');
  const emailId = parts[3];
  try {
    const cid = decodeURIComponent(parts.slice(5).join('/'));
    return emailId && cid ? { emailId, cid } : null;
  } catch {
    return null;
  }
}

async function loadMessageObjectKey(ctx, emailId) {
  const { results } = await ctx.db.prepare('SELECT r2_object_key FROM messages WHERE id = ? LIMIT 1').bind(emailId).all();
  return results?.[0]?.r2_object_key || '';
}

// A MIME type originates with an untrusted sender. In particular, don't
// serve active HTML or SVG as documents on the application's origin.
const INLINE_MEDIA = /^(?:image\/(?:png|gif|jpe?g|webp|avif|bmp|x-icon)|audio\/(?:mpeg|ogg|wav|mp4)|video\/(?:mp4|webm|ogg))$/;

function buildInlineHeaders({ contentType }) {
  const inline = INLINE_MEDIA.test(contentType);
  return new Headers({
    'Content-Type': inline ? contentType : 'application/octet-stream',
    'Content-Disposition': inline ? 'inline' : 'attachment',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=300',
    'Vary': 'Cookie, Authorization, X-API-Key, X-Admin-Token',
  });
}
