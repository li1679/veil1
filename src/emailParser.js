import { extractCode } from '../public/js/verification-code.js';
import { decodeBodyWithCharset, decodeMimeHeader, decodeTransferEncodingToBytes } from './emailParserDecoding.js';
import { withEmailMimeBytes } from './emailMimeWasm.js';
import { guessHtmlFromRaw, hasHtmlTagPair, stripHtml, textToHtml } from './emailParserHtml.js';
import {
  buildCidLookup,
  getBoundary,
  getDispositionType,
  getMimeType,
  normalizeContentId,
  normalizeRawEmailSource,
  splitHeadersAndBody,
  splitMultipart,
} from './emailParserSource.js';

export { decodeMimeHeader } from './emailParserDecoding.js';

const EMPTY_BODY = Object.freeze({ text: '', html: '' });

function withSource(raw, read) {
  const indexed = withEmailMimeBytes(raw, read);
  return indexed === undefined ? read(stringEntity(normalizeRawEmailSource(raw))) : indexed;
}

// Keep the string reader for callers that supply text and environments
// without a loaded Wasm module. Both readers share MIME selection rules.
function stringEntity(source) {
  const { headers, body } = splitHeadersAndBody(source);
  return {
    headers,
    decode: (encoding) => decodeTransferEncodingToBytes(body, encoding),
    htmlSource: () => body,
    *children() {
      const type = headers['content-type'] || '';
      if (/^message\/rfc822/i.test(type)) {
        yield stringEntity(body);
      } else {
        const boundary = getBoundary(type);
        if (boundary) {
          for (const part of splitMultipart(body, boundary)) yield stringEntity(part);
        }
      }
    },
  };
}

export function parseEmailBody(raw) {
  return withSource(raw, (root) => readEntity(root, null, true));
}

// The ingress path needs neither the full envelope nor any attachment bytes.
export function parseEmailForDelivery(raw) {
  return withSource(raw, (root) => ({
    subject: decodeMimeHeader(root.headers.subject),
    ...readEntity(root, null, true),
  }));
}

export function parseEmailMessage(raw, { indexOnly = false } = {}) {
  return withSource(raw, (root) => {
    const { headers } = root;
    const parts = [];
    const content = readEntity(root, parts, true);
    return {
      headers,
      subject: decodeMimeHeader(headers.subject),
      from: decodeMimeHeader(headers.from),
      to: decodeMimeHeader(headers.to),
      ...content,
      inlineAttachments: indexOnly
        ? parts.map(({ entity, ...metadata }) => ({ ...metadata, range: entity.range }))
        : parts.map(decodeAttachment).filter(Boolean),
    };
  });
}

// A cold CID request walks headers only, then decodes the one chosen leaf.
export function parseInlineAttachment(raw, cid) {
  return withSource(raw, (root) => {
    const parts = [];
    readEntity(root, parts, false);
    const part = buildCidLookup(parts)(cid);
    return part ? decodeAttachment(part) : null;
  });
}

function decodeAttachment({ contentId, contentType, disposition, entity, encoding }) {
  const bytes = entity.decode(encoding);
  if (!bytes.length) return null;
  return { contentId, contentType, disposition, bytes: entity.range ? bytes.slice() : bytes };
}

function readEntity(entity, attachments, wantBody) {
  const { headers } = entity;
  const type = (headers['content-type'] || '').toLowerCase();
  if (type.includes('rfc822-headers')) return EMPTY_BODY;
  if (type.startsWith('message/rfc822')) {
    // A forwarded message has its own CID namespace.
    if (wantBody) {
      for (const child of entity.children()) return readEntity(child, null, true);
    }
    return EMPTY_BODY;
  }
  if (type.startsWith('multipart/')) return readMultipart(entity, attachments, wantBody);

  const isText = type.includes('text/plain') || !type;
  const isHtml = type.includes('text/html');
  const encoding = (headers['content-transfer-encoding'] || '').trim().toLowerCase();
  if (!isText && !isHtml) {
    const contentId = normalizeContentId(headers['content-id']);
    const disposition = getDispositionType(headers['content-disposition']);
    if (attachments && contentId && entity.range?.length !== 0) {
      attachments.push({ contentId, contentType: getMimeType(type), disposition, encoding, entity });
    }
    // Never try a sequence of character sets on image or attachment bytes.
    if (contentId || disposition === 'attachment' || /^(?:image|audio|video|font)\//.test(type)
      || /^application\/(?:octet-stream|zip|gzip|pdf)\b/.test(type)) return EMPTY_BODY;
  }
  if (!wantBody) return EMPTY_BODY;
  const decoded = decodeBodyWithCharset(entity.decode(encoding), type);
  const guessedHtml = guessHtmlFromRaw(decoded || entity.htmlSource());
  return { text: isText ? decoded : '', html: guessedHtml || (isHtml ? decoded : '') };
}

function readMultipart(entity, attachments, wantBody) {
  let text = '';
  let html = '';
  for (const child of entity.children()) {
    const readBody = wantBody && !(text && html);
    if (!readBody && !attachments) break;
    // Resolve inline images even when the text and HTML precede them.
    const part = readEntity(child, attachments, readBody);
    text ||= part.text;
    html ||= part.html;
  }
  if (!wantBody) return EMPTY_BODY;
  if (!html) {
    const raw = entity.htmlSource();
    html = guessHtmlFromRaw(raw) || (hasHtmlTagPair(raw) ? raw : '');
  }
  return { text, html: html || (text ? textToHtml(text) : '') };
}

export function extractVerificationCode({ subject = '', text = '', html = '' } = {}) {
  const content = [subject || '', text || '', stripHtml(html)].join(' ');
  return extractCode(content) || '';
}
