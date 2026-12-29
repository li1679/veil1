import { parseEmailMessage, parseInlineAttachment } from './emailParser.js';
import { normalizeContentId } from './emailParserSource.js';
import { decodeMimeRange } from './emailMimeWasm.js';

// Only offsets from an authenticated detail read. Never cache EML, bodies,
// credentials or byte views. Every inline request still runs the access guard.
const indexes = new WeakMap();
const MAX_MESSAGES = 16;
const MAX_CIDS = 16;

export async function loadParsedEmailFromR2(ctx, key) {
  if (!key || !ctx.r2) return null;
  const object = await ctx.r2.get(key);
  const raw = await readBytes(object);
  if (!raw) return null;
  const parsed = parseEmailMessage(raw, { indexOnly: true });
  rememberRanges(ctx.r2, key, object.etag, parsed.inlineAttachments);
  return parsed;
}

// A short substring of a large MIME header can otherwise retain the entire
// source string in V8. Only copy bounded fields into the cross-request cache.
function copyField(value) {
  return Array.from(value).join('');
}

function rememberRanges(bucket, key, etag, attachments) {
  if (!etag || etag.length > 128 || key.length > 512 || !attachments.length) return;
  const items = new Map();
  for (const { contentId, contentType, encoding, range } of attachments) {
    if (!range?.length || contentId.length > 256 || contentType.length > 128 || encoding.length > 32) continue;
    if (!items.has(contentId)) {
      items.set(copyField(contentId), { contentType: copyField(contentType), encoding: copyField(encoding), ...range });
    }
    if (items.size === MAX_CIDS) break;
  }
  if (!items.size) return;
  let cache = indexes.get(bucket);
  if (!cache) indexes.set(bucket, cache = new Map());
  cache.delete(key);
  cache.set(key, { etag, items });
  if (cache.size > MAX_MESSAGES) cache.delete(cache.keys().next().value);
}

export async function loadInlineAttachment(ctx, key, cid) {
  if (!key || !ctx.r2) return null;
  const cache = indexes.get(ctx.r2);
  const entry = cache?.get(key);
  const part = entry?.items.get(normalizeContentId(cid));
  if (part) {
    const hit = await readIndexedPart(ctx.r2, key, entry.etag, part);
    if (hit !== undefined) return hit;
    if (cache.get(key) === entry) cache.delete(key);
  }
  const raw = await readBytes(await ctx.r2.get(key));
  return raw ? parseInlineAttachment(raw, cid) : null;
}

// undefined: stale range, re-index the complete object. null: object gone.
async function readIndexedPart(bucket, key, etag, part) {
  const { offset, length, contentType } = part;
  let object;
  try {
    object = await bucket.get(key, { range: { offset, length } });
  } catch (error) {
    if (error.message?.endsWith('(10039)')) return undefined;
    throw error;
  }
  if (!object) return null;
  if (object.etag !== etag || object.range?.offset !== offset || object.range.length !== length) {
    await object.body?.cancel();
    return undefined;
  }
  const raw = await readBytes(object);
  if (raw?.byteLength !== length) return undefined;
  const bytes = decodeMimeRange(raw, part);
  return bytes ? { contentType, bytes } : undefined;
}

async function readBytes(object) {
  if (typeof object?.arrayBuffer === 'function') return object.arrayBuffer();
  return object?.body ? new Response(object.body).arrayBuffer() : null;
}
