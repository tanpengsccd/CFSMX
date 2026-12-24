import { securityPaths, securityRead, handleSecurityAction } from '../handlers/security.js';
import { staticPaths, staticAction, isStaticRead } from '../services/staticActions.js';
import { authenticateHarnessRequest } from '../middleware/apiToken.js';
import { loadSiteSettings } from '../utils/settings.js';
import { buildOpenApiSpec } from '../services/openapiSpec.js';
import {
  ServiceError,
  batchDeleteServersForHarness,
  batchPatchServersForHarness,
  checkCloudflareTokenForHarness,
  configureDdnsForHarness,
  createServerForHarness,
  deleteServerForHarness,
  exportBackupForHarness,
  generateProbeCommandForHarness,
  getCloudflareUsageForHarness,
  getFleetOverview,
  getServerForHarness,
  getSettingsForHarness,
  importBackupForHarness,
  listDdnsForHarness,
  listServersForHarness,
  listThemesForHarness,
  patchServerForHarness,
  patchSettingsForHarness,
  queryAuditLogsForHarness,
  queryServerHistoryForHarness,
  reorderServersForHarness,
  runClearHistoryForHarness,
  runDatabaseUpgradeForHarness,
  sendTestNotificationForHarness,
  syncDdnsForHarness,
  testDdnsForHarness
} from '../services/assetManager.js';

const MAX_API_JSON_BYTES = 2 * 1024 * 1024;
const TOKEN_SCOPE_HEADER = 'X-CFSMX-Token-Scope';
const LEGACY_TOKEN_SCOPE_HEADER = 'X-CFSM-Token-Scope';

function formatExpiresAtIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (Number.isFinite(num) && num > 0) {
    const ms = num < 1e12 ? num * 1000 : num;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function withPrincipalHeaders(response, principal) {
  if (!response || !principal?.authenticated || !principal.scope) {
    return response;
  }
  const headers = new Headers(response.headers);
  const scopeVal = String(principal.scope);
  headers.set(TOKEN_SCOPE_HEADER, scopeVal);
  headers.set(LEGACY_TOKEN_SCOPE_HEADER, scopeVal);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders
    }
  });
}

function okResponse(data, status = 200, extraHeaders = {}) {
  return jsonResponse({ ok: true, data }, status, extraHeaders);
}

function parseTruthyQueryParam(value) {
  return value === 'true' || value === '1' ? true : undefined;
}

async function computeWeakEtag(serializedText) {
  const bytes = new TextEncoder().encode(serializedText);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest).slice(0, 8))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  return `W/"${hex}"`;
}

function stripWeakEtagPrefix(tag) {
  const trimmed = String(tag || '').trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/')
    ? trimmed.slice(2).trim()
    : trimmed;
}

function isIfNoneMatchSatisfied(headerValue, currentEtag) {
  if (!headerValue || !currentEtag) return false;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;

  const normalizedCurrent = stripWeakEtagPrefix(currentEtag);
  const tokens = trimmed.match(/(?:[Ww]\/)?"(?:\\.|[^"\\])*"/g) || trimmed.split(',');
  return tokens.some(token => stripWeakEtagPrefix(token) === normalizedCurrent);
}

async function okConditionalResponse(request, data, { etagData = data } = {}) {
  const bodyText = JSON.stringify({ ok: true, data });
  const etagText = etagData === data ? bodyText : JSON.stringify({ ok: true, data: etagData });
  const etag = await computeWeakEtag(etagText);
  const cacheHeaders = {
    'ETag': etag,
    'Cache-Control': 'private, no-cache',
    'Vary': 'Authorization, X-API-Key'
  };

  if (isIfNoneMatchSatisfied(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, {
      status: 304,
      headers: cacheHeaders
    });
  }

  return new Response(bodyText, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...cacheHeaders
    }
  });
}

function errResponse(code, message, status = 400, extraHeaders = {}) {
  return jsonResponse({ ok: false, error: { code, message } }, status, extraHeaders);
}

async function readOptionalJsonBody(request, { allowEmpty = false } = {}) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_API_JSON_BYTES) {
    throw new ServiceError('payload_too_large', 'Request body exceeds 2MB limit', 413);
  }
  const raw = await request.text();
  if (!raw || !raw.trim()) {
    if (allowEmpty) return {};
    throw new ServiceError('invalid_json', 'JSON request body is required', 400);
  }
  if (raw.length > MAX_API_JSON_BYTES) {
    throw new ServiceError('payload_too_large', 'Request body exceeds 2MB limit', 413);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ServiceError('invalid_json', 'Request body must be a JSON object', 400);
    }
    return parsed;
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError('invalid_json', 'Malformed JSON body', 400);
  }
}

// 入口路径与方法白名单同时供 OpenAPI 一致性测试使用。固定路径优先于节点 ID。
const actionMethods = (paths, isRead) => Object.fromEntries(
  Object.entries(paths).map(([path, action]) => [path, [isRead(action) ? 'GET' : 'POST']])
);
export const apiV1Routes = Object.freeze({
  '/openapi.json': ['GET'], '/me': ['GET'], '/overview': ['GET'], '/servers': ['GET', 'POST'],
  '/servers/order': ['PUT', 'POST'], '/servers/batch-patch': ['POST'], '/servers/batch-delete': ['POST'],
  '/servers/{id}': ['GET', 'PATCH', 'PUT', 'DELETE'], '/servers/{id}/history': ['GET'],
  '/servers/{id}/ddns': ['PUT', 'PATCH'], '/servers/{id}/agent-command': ['POST'],
  '/agent-command/auto-discovery': ['POST'], '/settings': ['GET', 'PATCH', 'PUT'],
  '/notifications/test': ['POST'], '/usage': ['GET', 'POST'], '/themes': ['GET'],
  '/backup/export': ['GET'], '/backup/import': ['POST'], '/maintenance/upgrade-db': ['POST'],
  '/maintenance/clear-history': ['POST'], '/ddns': ['GET'], '/ddns/sync': ['POST'],
  '/ddns/test': ['POST'], '/cloudflare/token-check': ['POST'], '/audit-logs': ['GET'],
  ...actionMethods(securityPaths, securityRead), ...actionMethods(staticPaths, isStaticRead),
});

export async function handleApiV1Request(request, env, sys = null, ctx = null) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const subPath = url.pathname.slice('/api/v1'.length).replace(/\/+$/, '') || '/';

  const route = Object.hasOwn(apiV1Routes, subPath) ? subPath : subPath.replace(/^\/servers\/[^/]+/, '/servers/{id}');
  const methods = apiV1Routes[route];
  if (!methods || (route === '/openapi.json' && !methods.includes(method))) {
    return errResponse('not_found', 'Unknown API endpoint', 404);
  }
  if (route === '/openapi.json') {
    return jsonResponse(buildOpenApiSpec(url.origin), 200, {
      'Cache-Control': 'public, max-age=300'
    });
  }

  let principal = null;
  try {
    principal = await authenticateHarnessRequest(request, env, sys, ctx);
    if (!principal.authenticated) {
      return errResponse(principal.code || 'unauthorized', principal.message || 'Unauthorized', 401, {
        'WWW-Authenticate': 'Bearer realm="CFSMX"'
      });
    }

    if (!methods.includes(method)) {
      return withPrincipalHeaders(errResponse('method_not_allowed', 'Method not allowed', 405, { Allow: methods.join(', ') }), principal);
    }
    const response = await dispatchAuthenticatedApiV1(request, env, ctx, url, method, subPath, principal);
    return withPrincipalHeaders(response, principal);
  } catch (e) {
    if (e instanceof ServiceError) {
      return withPrincipalHeaders(errResponse(e.code, e.message, e.status), principal);
    }
    console.error('[API v1 Error]:', e);
    return withPrincipalHeaders(errResponse('internal_error', e?.message || 'Internal server error', 500), principal);
  }
}

async function dispatchAuthenticatedApiV1(request, env, ctx, url, method, subPath, principal) {
    if (Object.hasOwn(securityPaths, subPath)) {
      const action = securityPaths[subPath];
      const read = securityRead(action);
      if (!principal.canMutate) return errResponse('forbidden', 'Full scope required', 403);
      const body = read ? Object.fromEntries(url.searchParams) : await readOptionalJsonBody(request, { allowEmpty: true });
      const response = await handleSecurityAction(request, env, null, { ...body, action }, ctx, principal);
      const result = await response.json();
      return result.success ? okResponse(result) : jsonResponse({ ok: false, error: { ...result, code: result.error } }, result.status || 422);
    }
    if (Object.hasOwn(staticPaths, subPath)) {
      const action = staticPaths[subPath];
      const read = isStaticRead(action);
      if (!(read ? principal.canRead : principal.canMutate)) return errResponse('forbidden', 'Insufficient scope', 403);
      const body = read ? {} : await readOptionalJsonBody(request, { allowEmpty: true });
      const result = await staticAction(env, principal, action, body, url.hostname);
      return result.success ? okResponse(result) : jsonResponse({ ok: false, error: { ...result, code: result.error } }, result.status || 422);
    }
    // GET /api/v1/me (zero D1/DO overhead; reflects cached authenticated principal)
    if (subPath === '/me') {
      if (!principal.canRead) return errResponse('unauthorized', 'Authentication required', 401);
      return okResponse({
        kind: principal.kind || null,
        id: principal.id ?? null,
        name: principal.name ?? null,
        token_prefix: principal.tokenPrefix ?? null,
        scope: principal.scope,
        expires_at: formatExpiresAtIso(principal.expiresAt),
        capabilities: {
          can_read: Boolean(principal.canRead),
          can_mutate: Boolean(principal.canMutate),
          can_manage_credentials: Boolean(principal.canManageCredentials)
        }
      }, 200, {
        'Cache-Control': 'private, no-store'
      });
    }

    // GET /api/v1/overview
    if (method === 'GET' && subPath === '/overview') {
      const data = await getFleetOverview(env, principal, {
        expiring_within_days: url.searchParams.get('expiring_within_days') ?? undefined,
        include_do_health: url.searchParams.get('include_do_health') ?? undefined
      });
      const { timestamp: _volatileTimestamp, ...stableOverview } = data;
      return await okConditionalResponse(request, data, { etagData: stableOverview });
    }

    // GET / POST /api/v1/servers
    if (subPath === '/servers') {
      if (method === 'GET') {
        const rawView = url.searchParams.get('view');
        const data = await listServersForHarness(env, principal, {
          status: url.searchParams.get('status') ?? undefined,
          group: url.searchParams.get('group') ?? undefined,
          region: url.searchParams.get('region') ?? undefined,
          tag: url.searchParams.get('tag') ?? undefined,
          provider: url.searchParams.get('provider') ?? undefined,
          purpose: url.searchParams.get('purpose') ?? undefined,
          search: url.searchParams.get('search') ?? undefined,
          expiring_within_days: url.searchParams.get('expiring_within_days') ?? undefined,
          compact: url.searchParams.get('compact') ?? undefined,
          view: rawView === 'card' ? 'card' : undefined,
          include_ddns: parseTruthyQueryParam(url.searchParams.get('include_ddns')),
          live: parseTruthyQueryParam(url.searchParams.get('live')),
          refresh: url.searchParams.get('refresh') ?? undefined
        });
        return await okConditionalResponse(request, data);
      }
      if (method === 'POST') {
        const body = await readOptionalJsonBody(request);
        const data = await createServerForHarness(env, ctx, principal, body, request);
        return okResponse(data, 201);
      }
      return errResponse('method_not_allowed', `Method ${method} not allowed on /api/v1/servers`, 405);
    }

    // POST /api/v1/servers/batch-patch
    if (subPath === '/servers/batch-patch') {
      const body = await readOptionalJsonBody(request);
      const data = await batchPatchServersForHarness(env, ctx, principal, body);
      return okResponse(data);
    }

    // POST /api/v1/servers/batch-delete
    if (subPath === '/servers/batch-delete') {
      const body = await readOptionalJsonBody(request);
      const data = await batchDeleteServersForHarness(env, principal, body);
      return okResponse(data);
    }

    // PUT / POST /api/v1/servers/order
    if (subPath === '/servers/order') {
      const body = await readOptionalJsonBody(request);
      const data = await reorderServersForHarness(env, principal, body);
      return okResponse(data);
    }

    // /api/v1/servers/:id/history
    const historyMatch = subPath.match(/^\/servers\/([^/]+)\/history$/);
    if (historyMatch) {
      const id = decodeURIComponent(historyMatch[1]);
      const data = await queryServerHistoryForHarness(env, principal, id, {
        hours: url.searchParams.get('hours') ?? 24,
        metrics: url.searchParams.get('metrics') ?? 'all'
      });
      return okResponse(data);
    }

    // /api/v1/servers/:id/ddns
    const serverDdnsMatch = subPath.match(/^\/servers\/([^/]+)\/ddns$/);
    if (serverDdnsMatch) {
      const id = decodeURIComponent(serverDdnsMatch[1]);
      const body = await readOptionalJsonBody(request);
      const data = await configureDdnsForHarness(env, principal, id, body);
      return okResponse(data);
    }

    // /api/v1/servers/:id/agent-command
    const agentCmdMatch = subPath.match(/^\/servers\/([^/]+)\/agent-command$/);
    if (agentCmdMatch) {
      const id = decodeURIComponent(agentCmdMatch[1]);
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const data = await generateProbeCommandForHarness(env, principal, {
        ...body,
        mode: body.mode || 'install',
        server_id: id
      }, request);
      return okResponse(data);
    }

    // /api/v1/servers/:id
    const serverItemMatch = subPath.match(/^\/servers\/([^/]+)$/);
    if (serverItemMatch) {
      const id = decodeURIComponent(serverItemMatch[1]);
      if (method === 'GET') {
        const data = await getServerForHarness(env, principal, id, {
          include_ddns: parseTruthyQueryParam(url.searchParams.get('include_ddns'))
        });
        return okResponse(data);
      }
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readOptionalJsonBody(request);
        const data = await patchServerForHarness(env, ctx, principal, id, body);
        return okResponse(data);
      }
      if (method === 'DELETE') {
        const body = await readOptionalJsonBody(request, { allowEmpty: true });
        const confirm = body.confirm !== undefined ? body.confirm : url.searchParams.get('confirm');
        const data = await deleteServerForHarness(env, principal, id, { confirm });
        return okResponse(data);
      }
      return errResponse('method_not_allowed', `Method ${method} not allowed`, 405);
    }

    // POST /api/v1/agent-command/auto-discovery
    if (subPath === '/agent-command/auto-discovery') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const data = await generateProbeCommandForHarness(env, principal, {
        ...body,
        mode: 'auto_discovery'
      }, request);
      return okResponse(data);
    }

    // GET / PATCH /api/v1/settings
    if (subPath === '/settings') {
      if (method === 'GET') {
        const data = await getSettingsForHarness(env, principal, {
          includeSecrets: url.searchParams.get('include_secrets')
        });
        return okResponse(data, 200, { 'Cache-Control': 'private, no-store' });
      }
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readOptionalJsonBody(request);
        const data = await patchSettingsForHarness(env, ctx, principal, body, request);
        return okResponse(data);
      }
      return errResponse('method_not_allowed', 'Use GET or PATCH', 405);
    }

    // POST /api/v1/notifications/test
    if (subPath === '/notifications/test') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const data = await sendTestNotificationForHarness(env, principal, body);
      return okResponse(data);
    }

    // GET / POST /api/v1/usage
    if (subPath === '/usage') {
      if (method === 'GET') {
        const data = await getCloudflareUsageForHarness(env, principal);
        return okResponse(data);
      }
      if (method === 'POST') {
        const body = await readOptionalJsonBody(request, { allowEmpty: true });
        const data = await getCloudflareUsageForHarness(env, principal, body);
        return okResponse(data);
      }
      return errResponse('method_not_allowed', 'Use GET or POST', 405);
    }

    // GET /api/v1/themes
    if (subPath === '/themes') {
      const data = await listThemesForHarness(principal);
      return okResponse(data);
    }

    // GET /api/v1/backup/export
    if (subPath === '/backup/export') {
      const data = await exportBackupForHarness(env, principal);
      return okResponse(data);
    }

    // POST /api/v1/backup/import
    if (subPath === '/backup/import') {
      const body = await readOptionalJsonBody(request);
      const data = await importBackupForHarness(env, ctx, principal, body);
      return okResponse(data);
    }

    // POST /api/v1/maintenance/upgrade-db
    if (subPath === '/maintenance/upgrade-db') {
      const data = await runDatabaseUpgradeForHarness(env, principal);
      return okResponse(data);
    }

    // POST /api/v1/maintenance/clear-history
    if (subPath === '/maintenance/clear-history') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const confirm = body.confirm !== undefined ? body.confirm : url.searchParams.get('confirm');
      const data = await runClearHistoryForHarness(env, principal, { confirm });
      return okResponse(data);
    }

    // GET /api/v1/ddns
    if (subPath === '/ddns') {
      const data = await listDdnsForHarness(env, principal);
      return okResponse(data);
    }

    // POST /api/v1/ddns/sync
    if (subPath === '/ddns/sync') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const data = await syncDdnsForHarness(env, principal, body);
      return okResponse(data);
    }

    // POST /api/v1/ddns/test
    if (subPath === '/ddns/test') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      const data = await testDdnsForHarness(env, principal, body);
      return okResponse(data);
    }

    // POST /api/v1/cloudflare/token-check
    if (subPath === '/cloudflare/token-check') {
      const body = await readOptionalJsonBody(request, { allowEmpty: true });
      if (body.persist === true && principal.canMutate) {
        const response = await handleSecurityAction(request, env, null, { ...body, action: 'cf_token_check' }, ctx, principal);
        const result = await response.json();
        return result.success ? okResponse(result) : errResponse(result.error, result.message, 422);
      }
      const data = await checkCloudflareTokenForHarness(env, principal, body, request);
      return okResponse(data);
    }

    // GET /api/v1/audit-logs
    if (subPath === '/audit-logs') {
      const data = await queryAuditLogsForHarness(env, principal, {
        limit: url.searchParams.get('limit') ?? 50,
        action: url.searchParams.get('action') ?? '',
        target_type: url.searchParams.get('target_type') ?? ''
      });
      return okResponse(data);
    }

    return errResponse('not_found', `Unknown API v1 endpoint: ${method} /api/v1${subPath}`, 404);
}
