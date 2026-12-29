import { verifyJwt, timingSafeEqual } from './authentication.js';

const JWT_CACHE_MAX = 500;
const JWT_CACHE_TTL_MS = 30 * 60 * 1000;
const jwtCache = new Map();

export async function verifyJwtWithCache(jwtSecret, cookieHeader) {
  if (!jwtSecret) return false;
  const token = extractSessionToken(cookieHeader);
  const now = Date.now();
  // Bound eviction on insert; don't walk every live session on a cache hit.
  const cached = jwtCache.get(token);
  if (cached && cached.secret === jwtSecret && cached.expiresAt > now) return cached.payload;
  if (cached) jwtCache.delete(token);

  const payload = await verifyJwt(jwtSecret, cookieHeader);
  if (token && payload) {
    jwtCache.set(token, { payload, secret: jwtSecret, expiresAt: Math.min(now + JWT_CACHE_TTL_MS, payload.exp * 1000) });
    if (jwtCache.size > JWT_CACHE_MAX) jwtCache.delete(jwtCache.keys().next().value);
  }
  return payload;
}

function extractSessionToken(cookieHeader) {
  return (cookieHeader.split(';').find((item) => item.trim().startsWith('iding-session=')) || '').split('=')[1] || '';
}

export function readRootToken(env) {
  return env.ROOT_ADMIN_TOKEN || env.ROOT_TOKEN || env.ADMIN_API_TOKEN || env.ADMIN_TOKEN || '';
}

export function readBearer(request) {
  const authorization = request.headers.get('Authorization') || '';
  return /^Bearer\s+(.+)$/i.exec(authorization)?.[1].trim() || '';
}

export function checkRootAdminOverride(request, rootAdminToken) {
  if (!rootAdminToken) return null;
  const token = readBearer(request) || request.headers.get('X-Admin-Token') || request.headers.get('X-API-Key');
  return isTokenMatch(rootAdminToken, token)
    ? { role: 'admin', username: '__root__', userId: 0 }
    : null;
}

export function isTokenMatch(expected, actual) {
  if (!actual) return false;
  const encoder = new TextEncoder();
  const expectedBytes = encoder.encode(expected);
  const actualBytes = encoder.encode(actual);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}
