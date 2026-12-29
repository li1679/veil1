import { bytesToBinaryString } from './emailParserSource.js';

export function decodeTransferEncodingToBytes(body, transferEncoding) {
  if (!body) return new Uint8Array(0);
  const enc = transferEncoding.trim();
  if (enc === 'base64') return decodeBase64ToBytes(body);
  if (enc === 'quoted-printable') return decodeQuotedPrintableToBytes(body);
  return latin1StringToBytes(body);
}

function decodeBase64ToBytes(body) {
  try {
    const bin = atob(body.replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch (_) {
    return new TextEncoder().encode(body);
  }
}

function latin1StringToBytes(body) {
  const bytes = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i++) bytes[i] = body.charCodeAt(i) & 0xFF;
  return bytes;
}

export function decodeBodyWithCharset(rawBytes, contentType) {
  const match = /charset\s*=\s*"?([^";]+)/i.exec(contentType || '');
  const charset = (match?.[1] || '').trim() || 'utf-8';
  return rawBytes.length ? decodeBytesWithCharset(rawBytes, charset) : '';
}

export function decodeQuotedPrintableToBytes(input) {
  return decodeQEncodingToBytes(String(input || '').replace(/=\r?\n/g, ''));
}

function decodeHeaderQToBytes(input) {
  return decodeQEncodingToBytes(String(input || '').replace(/_/g, ' '));
}

function decodeQEncodingToBytes(input) {
  const bytes = [];
  for (let i = 0; i < input.length; i++) {
    const decoded = tryReadHexByte(input, i);
    if (decoded) {
      bytes.push(decoded.value);
      i += 2;
    } else {
      bytes.push(input.charCodeAt(i) & 0xFF);
    }
  }
  return new Uint8Array(bytes);
}

function tryReadHexByte(input, index) {
  if (input[index] !== '=' || index + 2 >= input.length) return null;
  const hex = input.substring(index + 1, index + 3);
  return /^[0-9A-Fa-f]{2}$/.test(hex) ? { value: parseInt(hex, 16) } : null;
}

function normalizeCharset(charset) {
  const normalized = String(charset || '').trim().toLowerCase();
  if (!normalized) return 'utf-8';
  return CHARSET_ALIASES[normalized] || normalized;
}

const CHARSET_ALIASES = Object.freeze({
  utf8: 'utf-8',
  gbk: 'gb18030',
  gb2312: 'gb18030',
  'gb_2312': 'gb18030',
  gb18030: 'gb18030',
  'x-gbk': 'gb18030',
  'x-gb2312': 'gb18030',
  big5: 'big5',
  'big-5': 'big5',
  latin1: 'windows-1252',
  'iso-8859-1': 'windows-1252',
  'iso8859-1': 'windows-1252',
});

const FALLBACK_CHARSETS = ['utf-8', 'gb18030', 'big5', 'windows-1252'];
const commonDecoders = new Map();

function scoreDecodedText(text) {
  if (!text.includes('\uFFFD') && !text.includes('\0')) return 0;
  let score = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) score += 100;
    else if (code === 0) score += 10;
  }
  return score;
}

export function decodeBytesWithCharset(rawBytes, charset) {
  const preferred = normalizeCharset(charset);
  let best = tryDecodeBytes(rawBytes, preferred);
  let score = best ? scoreDecodedText(best) : Infinity;
  if (!score) return best;

  for (const candidate of FALLBACK_CHARSETS) {
    if (candidate === preferred) continue;
    const decoded = tryDecodeBytes(rawBytes, candidate);
    if (!decoded) continue;
    const next = scoreDecodedText(decoded);
    if (!next) return decoded;
    if (next < score) {
      best = decoded;
      score = next;
    }
  }
  return best || bytesToBinaryString(rawBytes);
}

function tryDecodeBytes(rawBytes, charset) {
  try {
    let decoder = commonDecoders.get(charset);
    if (!decoder) {
      decoder = new TextDecoder(charset, { fatal: false });
      if (FALLBACK_CHARSETS.includes(charset)) commonDecoders.set(charset, decoder);
    }
    return decoder.decode(rawBytes);
  } catch (_) {
    return '';
  }
}

export function decodeMimeHeader(value) {
  const input = String(value || '');
  if (!input.includes('=?')) return input;
  const compact = input.replace(/(\?=)\s+(=\?)/g, '$1$2');
  return compact.replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, decodeMimeHeaderToken);
}

function decodeMimeHeaderToken(_, charset, encoding, encodedText) {
  try {
    const rawBytes = String(encoding).toUpperCase() === 'B'
      ? decodeTransferEncodingToBytes(encodedText, 'base64')
      : decodeHeaderQToBytes(encodedText);
    return decodeBytesWithCharset(rawBytes, charset);
  } catch (_) {
    return encodedText;
  }
}
