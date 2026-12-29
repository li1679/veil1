import { authenticatePublicApiRequest } from './requestPublicApiAuth.js';
import { checkRootAdminOverride, readRootToken, verifyJwtWithCache } from './requestAuthTokens.js';
import { verifyActiveUserStatus } from './requestUserStatus.js';

const PUBLIC_PATHS = new Set(['/api/login', '/api/logout', '/api/health', '/receive']);

export async function authMiddleware(context) {
  const { request, env } = context;
  const url = context.url || new URL(request.url);
  if (PUBLIC_PATHS.has(url.pathname)) return null;

  const root = checkRootAdminOverride(request, readRootToken(env));
  if (root) {
    context.authPayload = root;
    return null;
  }

  if (url.pathname.startsWith('/api/public/')) return authenticatePublicApiRequest(context);
  // A failed script credential must not silently act on a browser session.
  if (['Authorization', 'X-API-Key', 'X-Admin-Token'].some(name => request.headers.has(name))) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return authenticateSessionRequest(context, env.JWT_TOKEN || env.JWT_SECRET || '');
}

async function authenticateSessionRequest(context, jwtSecret) {
  const payload = await verifyJwtWithCache(jwtSecret, context.request.headers.get('Cookie') || '');
  if (!payload) {
    // Use the session probe, not an extra request, to set up optional Turnstile.
    const siteKey = context.env.TURNSTILE_SECRET_KEY && context.env.TURNSTILE_SITE_KEY;
    const headers = context.url?.pathname === '/api/session' && siteKey
      ? { 'X-Turnstile-Site-Key': siteKey } : undefined;
    return new Response('Unauthorized', { status: 401, headers });
  }

  const statusFailure = await verifyActiveUserStatus(context.env, payload, context.db);
  if (statusFailure) return statusFailure;
  context.authPayload = payload;
  return null;
}

export async function resolveAuthPayload(request, jwtSecret, rootAdminToken = '') {
  const root = checkRootAdminOverride(request, rootAdminToken);
  if (root) return root;
  return await verifyJwtWithCache(jwtSecret, request.headers.get('Cookie') || '');
}
