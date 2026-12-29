import { createAssetManager } from './assetManager.js';
import { getMailDomains } from './commonUtils.js';
import { getDatabaseWithValidation } from './dbConnectionHelper.js';
import { authMiddleware, createRouter } from './routes.js';
import { checkSecurityRateLimit } from './securityRateLimit.js';
import { applyCorsIfNeeded, buildCorsPreflightResponse, getCorsConfig, isApiPath } from './workerCors.js';

const router = createRouter();
router.use(authMiddleware);
const configRoutes = new Set(['/api/public/domains', '/api/public/api-key/info']);

export async function handleFetchRequest(request, env, ctx) {
  const url = new URL(request.url);
  if (!isApiPath(url.pathname)) {
    return createAssetManager().handleAssetRequest(request, env, getMailDomains(env));
  }
  const corsConfig = getCorsConfig(env);
  if (request.method === 'OPTIONS') return buildCorsPreflightResponse(request, corsConfig);

  const rateLimit = await checkSecurityRateLimit(request, env);
  if (rateLimit) return applyCorsIfNeeded(rateLimit, request, corsConfig);

  const skipDatabase = request.method === 'GET' && configRoutes.has(url.pathname);
  const db = skipDatabase ? null : await openFetchDatabase(env);
  if (db instanceof Response) return applyCorsIfNeeded(db, request, corsConfig);
  const response = await router.handle(request, { request, url, env, ctx, db, skipDatabase });
  if (!response) return new Response('Not Found', { status: 404 });
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
  return applyCorsIfNeeded(response, request, corsConfig);
}

async function openFetchDatabase(env) {
  try {
    return await getDatabaseWithValidation(env);
  } catch (error) {
    console.error('数据库连接失败:', error.message);
    return new Response('数据库连接失败，请检查配置', { status: 500 });
  }
}
