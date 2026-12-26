import { guardAccess } from './services/cfAccessService.js';
import { archiveDays, utcDay } from './shared/latencyArchiveRollup.js';
import {
  isGuestMetricHidden,
  normalizeGuestHiddenMetrics,
  pruneHistoryRowForGuest,
  pruneLatencyArchiveForGuest
} from './shared/guestHiddenMetrics.js';
import { queryArchive, runDailyLatencyArchive, readState } from './services/latencyArchive.js';
import { checkDailyD1Storage } from './services/d1StorageGuard.js';
import { runScheduledStaticSnapshotPush, staticSnapshotDue } from './services/staticSnapshot.js';
import { guestVisit, SHIELD_PATHS } from './services/surgeShield.js';
import { encryptTurnstileData, isTurnstileVerified, ticketHeaders } from './utils/turnstileTicket.js';
import { authenticateHarnessRequest } from './middleware/apiToken.js';
import { matchAgentBackfillRoute, matchAgentReportRoute } from './shared/agentReport.js';
import { VISITOR_STATIC_PREFIXES, isVisitorAllowedRequest, isVisitorOnlyHost } from './shared/visitorHost.js';
import { loadReportSettings } from './utils/settings.js';
import { recordRouteSample } from './utils/routeSamples.js';
import { initDatabase, weeklyCleanup, getMetricsHistory, clearHistory } from './database/schema.js';
import { checkOfflineNodes, checkExpiringServers, checkResourceAlerts } from './services/notification.js';
import { updateDatabase } from './database/updateDatabase.js';
import { handleAdminAPI } from './handlers/admin.js';
import { handleApiV1Request } from './handlers/apiV1.js';
import { handleMcpIconRequest, handleMcpRequest } from './handlers/mcp.js';
import {
  applyMcpOAuthCors,
  createMcpOAuthOptionsResponse,
  handleOAuthRequest,
  isOAuthRoute
} from './handlers/oauth.js';
import { resolveConfiguredAdminThemeMode, serveFrontend } from './handlers/frontend.js';
import { handleUpdate, handleWebSocketUpgrade, handleUpdateWebSocketUpgrade } from './handlers/update.js';
import { handleAgentBackfill } from './handlers/backfill.js';
import { handleServerAPI, handleServersAPI } from './handlers/dashboard.js';
import { handleTheme } from './handlers/theme.js';
import { isValidThemeOptions, isLegacyBuiltinEmeraldThemeUrl, loadSettings, loadSiteSettings, loadAppearanceOptions, normalizeAdminTheme, normalizeFrontendWsTimeoutMinutes, normalizeLongHistoryPoints, saveThemeOptions, setDebug, debug } from './utils/settings.js';
import { omitNullLossProbeFields } from './handlers/dashboard.js';
import { checkAuth, checkWebSocketAuth, hasAppPasswordAccess, simpleAuthResponse } from './middleware/auth.js';
import { getDashboardServer, isCachedPublicServer, getMetricsHistoryCache, setMetricsHistoryCache, getCacheDuration } from './utils/cache.js';
import { AppError, createSuccessResponse, createUnauthorizedResponse, createBadRequestResponse, createNotFoundResponse, createErrorResponse } from './utils/errors.js';
import { verifyTurnstileToken } from './utils/common.js';
import { getCorsAllowedOrigins, createOptionsResponse, applyCors } from './utils/cors.js';
import { parseFrameAncestorOrigins } from './utils/csp.js';
import { getRemoteVersion } from './utils/version.js';
import {
  HISTORY_ALL_QUERY_COLUMNS
} from './utils/historyFields.js';
import {
  CURRENT_VERSION,
  DASHBOARD_LATENCY_WINDOW_HOURS,
  DASHBOARD_LATENCY_WINDOW_POINTS
} from './utils/config.js';
// Durable Objects: 实时指标广播
// 显式 import + extends，确保 wrangler 静态分析器能在入口文件直接识别此 DO 类
import { MetricsBroadcaster as _MetricsBroadcaster }
  from './durable/MetricsBroadcaster.js';

export class MetricsBroadcaster extends _MetricsBroadcaster {}

const AGENT_WRAPPER_SCRIPT_PATHS = new Set(['/install-agent.sh', '/install-agent.ps1']);

function cleanThemeAssetResponse(response) {
  const headers = new Headers(response.headers);
  headers.delete('X-CFSMX-Theme-Asset');
  headers.delete('X-CFSM-Theme-Asset');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function fetchHistoryData(env, request, id, hours, columns, sys = null, access = {}) {
  if (!id) return createBadRequestResponse('Missing ID');

  // 游客域按权限上限统一拒绝超长窗口，包括未列入预设的时长。
  if (access.visitorOnly && hours > 24) return createUnauthorizedResponse();
  const ALLOWED_HOURS = [0.167, 0.5, 1, 6, 12, 24, 48, 96, 168];
  if (!ALLOWED_HOURS.includes(hours)) {
    return createBadRequestResponse('Invalid hours parameter');
  }
  
  if (!sys) {
    sys = await loadSiteSettings(env.DB);
  }
  const isLoggedIn = access.visitorOnly ? false : (access.admin ?? await checkAuth(request, env, sys));
  // App 口令与登录态等价，只放宽只读范围：私有站点、隐藏服务器与超过 24 小时的历史。
  // 游客专用域强制剥离一切认证态，绝不放行私有数据或超 24 小时历史。
  const canViewPrivate = access.visitorOnly ? false : (access.authenticated || isLoggedIn || hasAppPasswordAccess(request, sys));
  
  if (sys.is_public !== 'true' && !canViewPrivate) {
    return simpleAuthResponse();
  }
  
  if (hours > 24 && !canViewPrivate) {
    return createUnauthorizedResponse();
  }

  // 最多查询7天数据
  const clampedHours = Math.min(hours, 168);
  const cacheDuration = getCacheDuration(clampedHours);
  const longHistoryPoints = clampedHours > 1
    ? Number(normalizeLongHistoryPoints(sys.long_history_points))
    : null;

  const cached = getMetricsHistoryCache(id, clampedHours, columns, longHistoryPoints);
  const exemptGuestPrune = !access.visitorOnly && isLoggedIn;
  const projectHistory = (rows) => {
    if (exemptGuestPrune || !Array.isArray(rows)) return rows;
    return rows.map(row => pruneHistoryRowForGuest(row, sys.guest_hidden_metrics));
  };
  if (!canViewPrivate && access.shield && access.shield.reason !== 'always_static') {
    // A cached admin history is usable only if current visibility is known without I/O.
    const hit = isCachedPublicServer(id) && Array.isArray(cached?.data);
    return createSuccessResponse({ data: hit ? projectHistory(cached.data.map(omitNullLossProbeFields)) : [],
      shieldDegraded: !hit, shield: access.shield }, { 'Cache-Control': 'private, no-store', 'X-Cache': hit ? 'HIT' : 'MISS' });
  }
  const server = await getDashboardServer(env.DB, id, canViewPrivate);
  if (!server) return createNotFoundResponse();
  const historyResponse = (data, hit) => createSuccessResponse(
    access.shield ? { data: projectHistory(data), shield: access.shield, shieldDegraded: false } : projectHistory(data),
    { 'X-Cache': hit ? 'HIT' : 'MISS' });
  if (cached && Date.now() - cached.timestamp < cacheDuration) {
    const cachedData = Array.isArray(cached.data)
      ? cached.data.map(omitNullLossProbeFields)
      : cached.data;
    return historyResponse(cachedData, true);
  }
  
  let data;
  try {
    data = await getMetricsHistory(
      env.DB,
      id,
      clampedHours,
      columns,
      server,
      longHistoryPoints
    );
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    if (/invalid history partition id/i.test(message)) {
      debug('[History] 服务器未分配历史分区，无法按主键范围查询:', message);
      return new Response(JSON.stringify({
        message: 'historyPartitionNotAssigned'
      }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (/no such column/i.test(message)) {
      debug('[History] 数据库字段缺失，可能尚未升级数据库:', message);
      return new Response(JSON.stringify({
        message: 'databaseUpgradeRequired'
      }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw e;
  }
  
  const sanitizedData = Array.isArray(data)
    ? data.map(omitNullLossProbeFields)
    : data;
  setMetricsHistoryCache(id, clampedHours, columns, sanitizedData, longHistoryPoints);
  
  return historyResponse(sanitizedData, false);
}

async function runHistoryRotation(db, now) {
  const result = await weeklyCleanup(db, now);
  if (result.success) debug('[Cron] history rotation', result);
  else console.error('[Cron] history rotation failed', result);
}

async function dispatch(request, env, ctx, url) {
    setDebug(env.DEBUG);
    const method = request.method;
    const path = url.pathname;

    let policy;
    try {
      policy = await loadReportSettings(env);
    } catch {
      // Never fall through to panel content when the isolation policy is unavailable.
      return new Response(null, { status: 503 });
    }
    const visitorOnly = isVisitorOnlyHost(url.hostname, policy);
    const backfill = visitorOnly ? null : matchAgentBackfillRoute(url, policy);
    if (backfill === false) {
      return new Response(null, { status: 404 });
    }
    const report = (visitorOnly || backfill === true) ? null : matchAgentReportRoute(url, policy);
    if (report === false || (report && method !== 'GET' && method !== 'POST')) {
      return new Response(null, { status: 404 });
    }
    const denied = await guardAccess(request, policy);
    if (denied) return denied;
    const corsAllowedOrigins = getCorsAllowedOrigins(env);

    // 游客专用域严格 404 隔离：仅放行公开只读白名单路径，零泄露管理后台/API/MCP/脚本/上报入口
    if (visitorOnly) {
      if (method === 'OPTIONS') {
        if (!isVisitorAllowedRequest('GET', path)) {
          return new Response(null, { status: 404 });
        }
        return createOptionsResponse(request, corsAllowedOrigins);
      }
      if (!isVisitorAllowedRequest(method, path)) {
        return new Response(null, { status: 404 });
      }
      if (VISITOR_STATIC_PREFIXES.some(prefix => path.startsWith(prefix)) || path === '/favicon.ico' || path === '/manifest.json') {
        if (env.ASSETS) {
          try {
            const assetRes = await env.ASSETS.fetch(new Request(`http://static${path}`, { method }));
            if (assetRes && assetRes.ok) {
              return applyCors(assetRes, request, corsAllowedOrigins);
            }
          } catch (_) {
            // fall through to 404
          }
        }
        return new Response(null, { status: 404 });
      }
    }

    if (!env.API_SECRET || env.API_SECRET.length === 0) {
      const response = createBadRequestResponse('API_SECRET is required');
      return applyCors(response, request, corsAllowedOrigins);
    }
    
    if (backfill === true) {
      if (method === 'OPTIONS') {
        return createOptionsResponse(request, corsAllowedOrigins);
      }
      if (method !== 'POST') {
        return applyCors(new Response(JSON.stringify({ ok: false, error: 'Method Not Allowed', code: 405 }), {
          status: 405,
          headers: { 'Content-Type': 'application/json', Allow: 'POST' }
        }), request, corsAllowedOrigins);
      }
      const response = await handleAgentBackfill(request, env, ctx);
      return applyCors(response, request, corsAllowedOrigins);
    }

    if (report) {
      const response = method === 'GET'
        ? await handleUpdateWebSocketUpgrade(request, env, policy)
        : await handleUpdate(request, env, ctx);
      return response.status === 101 ? response : applyCors(response, request, corsAllowedOrigins);
    }

    if (method === 'OPTIONS') {
      if (isOAuthRoute(path) || path === '/mcp' || path === '/api/mcp') {
        return createMcpOAuthOptionsResponse(request);
      }
      return createOptionsResponse(request, corsAllowedOrigins);
    }

    if (path === '/mcp/icon.svg' || path === '/api/mcp/icon.svg') {
      return handleMcpIconRequest(request);
    }

    if (isOAuthRoute(path)) {
      return handleOAuthRequest(request, env, null);
    }

    if (method === 'GET' && path === '/admin/') {
      const target = new URL(request.url);
      const search = target.search;
      target.pathname = '/admin';
      target.search = '';
      // 与前端入口地址统一为 #/admin 形式；旧式 #admin 由前端归一化兼容
      target.hash = `/admin${search}`;
      return Response.redirect(target.toString(), 302);
    }

    if (method === 'GET' && (path.startsWith('/assets/') || path.startsWith('/admin/assets/'))) {
      try {
        const asset = await serveFrontend(request, env, await loadSettings(env.DB));
        return applyCors(cleanThemeAssetResponse(asset), request, corsAllowedOrigins);
      } catch {
        return new Response(null, { status: 502 });
      }
    }

    if ((method === 'GET' || method === 'HEAD') && AGENT_WRAPPER_SCRIPT_PATHS.has(path)) {
      let assetRes = await env.ASSETS?.fetch(new Request(`http://static/static/files${path}.txt`, { method }));
      // 兼容直接挂载 public 的开发环境及旧构建产物。
      if (assetRes?.status === 404) {
        assetRes = await env.ASSETS.fetch(new Request(`http://static${path}`, { method }));
      }
      if (assetRes && assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        headers.set('Content-Type', 'text/plain; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=300');
        headers.set('X-Content-Type-Options', 'nosniff');
        return applyCors(new Response(method === 'HEAD' ? null : assetRes.body, {
          status: 200,
          headers
        }), request, corsAllowedOrigins);
      }
      return applyCors(new Response('Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff'
        }
      }), request, corsAllowedOrigins);
    }

    const access = visitorOnly ? { visitorOnly: true, admin: false, authenticated: false } : {};
    let setTurnstileVerified = false;
    let sys = null;

    async function ensureSiteSettings() {
      if (!sys) {
        sys = await loadSiteSettings(env.DB);
      }
      return sys;
    }

    async function ensureFullSettings() {
      sys = await loadSettings(env.DB);
      return sys;
    }

    if (path === '/mcp' || path === '/api/mcp') {
      const mcpResponse = await handleMcpRequest(request, env, sys, ctx);
      return applyMcpOAuthCors(applyCors(mcpResponse, request, corsAllowedOrigins));
    }

    if (path === '/api/v1' || path.startsWith('/api/v1/')) {
      const apiV1Response = await handleApiV1Request(request, env, sys, ctx);
      return applyCors(apiV1Response, request, corsAllowedOrigins);
    }

    const routes = [
      { method: 'GET', path: '/__do/health', handler: async () => {
        const principal = await authenticateHarnessRequest(request, env, null, ctx);
        if (!principal.authenticated || !principal.canMutate) return simpleAuthResponse();
        if (!env.METRICS_BROADCASTER) {
          return createSuccessResponse({ ok: false, reason: 'DO not bound' });
        }
        try {
          const id = env.METRICS_BROADCASTER.idFromName('global');
          const stub = env.METRICS_BROADCASTER.get(id);
          return await stub.fetch('http://internal/health');
        } catch (e) {
          return createSuccessResponse({ ok: false, reason: e.message });
        }
      }},
      { method: 'GET', path: '/api/config', handler: async () => {
        await ensureSiteSettings();
        const appearanceOptions = await loadAppearanceOptions(env.DB);
        const turnstileEnabled = sys.turnstile_enabled === 'true';
        const turnstileLoginEnabled = sys.turnstile_login_enabled === 'true';
        const isLoggedIn = access.visitorOnly ? false : await checkAuth(request, env, sys);
        let verified = false;
        let turnstileVerified = null;

        if (turnstileEnabled) {
          verified = setTurnstileVerified || isLoggedIn || await isTurnstileVerified(request, env, sys);
          if (setTurnstileVerified) {
            turnstileVerified = await encryptTurnstileData(request, env, sys);
          }
        }

        const remoteVersion = isLoggedIn ? await getRemoteVersion() : null;

        const normalizedAdminTheme = normalizeAdminTheme(appearanceOptions.admin_theme);
        const adminThemeMode = resolveConfiguredAdminThemeMode({ ...sys, ...appearanceOptions });
        const publicAdminTheme = isLoggedIn
          ? normalizedAdminTheme
          : (['builtin', 'follow'].includes(normalizedAdminTheme)
            ? normalizedAdminTheme
            : (isLegacyBuiltinEmeraldThemeUrl(normalizedAdminTheme) ? 'builtin' : 'external'));

        return createSuccessResponse({
          version: CURRENT_VERSION,
          ...(isLoggedIn ? {
            last_workers_version: remoteVersion?.workers || null,
            last_agent_version: remoteVersion?.agent || null
          } : {}),
          is_public: sys.is_public === 'true',
          authorization: isLoggedIn,
          guest_hidden_metrics: normalizeGuestHiddenMetrics(sys.guest_hidden_metrics),
          ...(access.visitorOnly ? { visitor_only: true } : {}),
          ...(access.shield ? { shield: access.shield } : {}),
          turnstile_enabled: turnstileEnabled,
          turnstile_login_enabled: turnstileEnabled || turnstileLoginEnabled,
          turnstile_site_key: sys.turnstile_site_key || '',
          custom_ct_name: sys.custom_ct_name || '电信',
          custom_cu_name: sys.custom_cu_name || '联通',
          custom_cm_name: sys.custom_cm_name || '移动',
          custom_bd_name: sys.custom_bd_name || 'BGP',
          node_1_name: sys.node_1_name || 'Node 1',
          node_2_name: sys.node_2_name || 'Node 2',
          node_3_name: sys.node_3_name || 'Node 3',
          node_4_name: sys.node_4_name || 'Node 4',
          site_title: appearanceOptions.site_title || '',
          display_mode: appearanceOptions.display_mode || 'bar',
          preferred_theme: appearanceOptions.preferred_theme || 'auto',
          default_language: appearanceOptions.default_language || 'auto',
          admin_theme: publicAdminTheme,
          admin_theme_mode: adminThemeMode,
          theme_options: appearanceOptions.theme_options || {},
          embed_allowed_origins: parseFrameAncestorOrigins(appearanceOptions.csp_frame_ancestors),
          admin_embed_allowed_origins: parseFrameAncestorOrigins(appearanceOptions.csp_admin_frame_ancestors),
          verified: verified,
          turnstile_verified: turnstileVerified,
          frontend_ws_timeout_minutes: Number(normalizeFrontendWsTimeoutMinutes(sys.frontend_ws_timeout_minutes)),
          long_history_points: Number(normalizeLongHistoryPoints(sys.long_history_points)),
          latency_window: {
            points: DASHBOARD_LATENCY_WINDOW_POINTS,
            hours: DASHBOARD_LATENCY_WINDOW_HOURS
          }
        }, ticketHeaders(turnstileVerified));
      }},
      { method: 'GET', path: '/theme', handler: async () => {
        const themeResult = await handleTheme()
        if (!themeResult.ok) {
          return new Response(JSON.stringify({
            error: themeResult.error || 'themeStoreProxyFailed',
            code: 502,
            fallback: 'client'
          }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' }
          })
        }

        return createSuccessResponse(themeResult.themeStore, {
          'X-CFSMX-Theme-Source': themeResult.cached ? 'cache' : 'raw'
        })
      }},
      { method: 'POST', path: '/api/theme_options', handler: async () => {
        await ensureSiteSettings();
        if (!await checkAuth(request, env, sys)) {
          return simpleAuthResponse();
        }

        let data;
        try {
          data = await request.json();
        } catch (_) {
          return createBadRequestResponse('invalidJson');
        }

        const themeOptions = data?.theme_options;
        if (!isValidThemeOptions(themeOptions)) {
          return createBadRequestResponse('invalidThemeOptionsFormat');
        }

        const saved = await saveThemeOptions(env.DB, themeOptions);
        return createSuccessResponse({
          success: true,
          theme_options: saved,
          message: 'updateSuccess'
        });
      }},
      { method: 'GET', path: '/api/server', handler: async () => {
        await ensureFullSettings();
        return handleServerAPI(request, env, sys, access);
      }},
      { method: 'GET', path: '/api/servers', handler: async () => {
        await ensureFullSettings();
        return handleServersAPI(request, env, sys, access);
      }},
      { method: 'GET', path: '/api/ws', handler: async () => handleWebSocketUpgrade(request, env, access) },

      { method: 'GET', path: '/api/history/archive', handler: async () => {
        await ensureSiteSettings();
        const id = url.searchParams.get('id');
        const days = Number(url.searchParams.get('days'));
        if (!id || !archiveDays.includes(days)) return createBadRequestResponse('invalid_archive_query');
        const isLoggedIn = access.visitorOnly ? false : (access.admin ?? await checkAuth(request, env, sys));
        const privateAccess = !access.visitorOnly && (access.authenticated || isLoggedIn || hasAppPasswordAccess(request, sys));
        if (!privateAccess && sys.is_public !== 'true') return simpleAuthResponse();
        if (!privateAccess && access.shield && access.shield.reason !== 'always_static')
          return createSuccessResponse({ points: [], shieldDegraded: true });
        if (!await getDashboardServer(env.DB, id, privateAccess)) return createNotFoundResponse();
        const exemptGuestPrune = !access.visitorOnly && isLoggedIn;
        if (!exemptGuestPrune && isGuestMetricHidden(sys.guest_hidden_metrics, 'probes')) {
          return createSuccessResponse(
            pruneLatencyArchiveForGuest({ id, days, granularity: days >= 365 ? 'week' : 'day', totalDays: 0, sinceDay: null, points: [] }, sys.guest_hidden_metrics),
            { 'Cache-Control': 'private, no-store' }
          );
        }
        return createSuccessResponse(await queryArchive(env.DB, id, days), { 'Cache-Control': 'private, no-store' });
      }},
      { method: 'GET', path: '/api/history/all', handler: async () => {
        await ensureSiteSettings();
        const id = url.searchParams.get('id');
        const hours = parseFloat(url.searchParams.get('hours') || '24');
        const allColumns = HISTORY_ALL_QUERY_COLUMNS.join(', ');
        // 后续版本可以删掉region 字段，用于升级数据库提示
        return fetchHistoryData(env, request, id, hours, allColumns, sys, access);
      }},
      { method: 'POST', path: '/admin/api', handler: async () => {
        await ensureSiteSettings();
        return handleAdminAPI(request, env, sys, ensureFullSettings, ctx);
      }},
      { method: 'POST', path: '/updateDatabase', handler: async () => {
        await ensureSiteSettings();
        if (!await checkAuth(request, env, sys)) {
          return simpleAuthResponse();
        }
        const result = await updateDatabase(env.DB);
        return createSuccessResponse(result);
      }},
      { method: 'POST', path: '/clearHistory', handler: async () => {
        await ensureSiteSettings();
        if (!await checkAuth(request, env, sys)) {
          return simpleAuthResponse();
        }
        const result = await clearHistory(env.DB);
        return createSuccessResponse(result);
      }}
    ];

    const route = routes.find(item => item.method === method && item.path === path);
    const isApiRequest = path.startsWith('/api/') || path === '/api' || path === '/admin/api';
    if (!route) {
      if (isApiRequest) return applyCors(createNotFoundResponse(), request, corsAllowedOrigins);
      if (method === 'GET' && (path === '/' || path === '/admin')) {
        const frontend = await serveFrontend(request, env, await loadSettings(env.DB));
        return applyCors(frontend, request, corsAllowedOrigins);
      }
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
    }

    if (path === '/api/config' || path === '/api/theme_options' || path === '/clearHistory') {
      await initDatabase(env.DB);
    }

    if (method === 'GET' && SHIELD_PATHS.has(path)) {
      await ensureSiteSettings();
      if (access.visitorOnly) {
        access.admin = false;
        access.authenticated = false;
        access.shield = guestVisit(env, sys, ctx);
      } else {
        access.admin = path === '/api/ws' ? await checkWebSocketAuth(request, env, sys) : await checkAuth(request, env, sys);
        access.authenticated = access.admin || hasAppPasswordAccess(request, sys);
        if (!access.authenticated && (request.headers.has('X-API-Key') || request.headers.has('Authorization'))) {
          try {
            const principal = await authenticateHarnessRequest(request, env, sys, ctx);
            access.authenticated = principal.authenticated && principal.canRead;
          } catch (e) {
            console.warn('[Auth] Harness credential check failed on shielded route:', e?.name || 'Error', e?.message || 'unknown');
            access.authenticated = false;
          }
        }
        if (!access.authenticated) access.shield = guestVisit(env, sys, ctx);
      }
    }

    // 配置探测由处理器报告旧票状态。提交新挑战时仍必须经过 Siteverify。
    const isConfig = method === 'GET' && path === '/api/config';
    const turnstileToken = request.headers.get('X-Turnstile-Token');
    const bypass = path === '/admin/api' || path === '/api/ws' || (isConfig && !turnstileToken);
    if (isApiRequest && !bypass) {
      sys = await loadSiteSettings(env.DB);
      const turnstileEnabled = sys.turnstile_enabled === 'true';
      const turnstileSecretKey = sys.turnstile_secret_key || '';

      // 全局 Turnstile 验证：仅 turnstile_enabled 开启时拦截所有 API 请求
      // turnstile_login_enabled 仅在登录时验证，不在此处拦截
      // 携带正确 App 访问口令的第三方客户端与已通过管理员登录鉴权的会话放行（游客专用域强制按匿名访客校验）。
      if ((access.visitorOnly && turnstileEnabled) || (turnstileEnabled && !hasAppPasswordAccess(request, sys) && !access.authenticated)) {
        const alreadyVerified = (!turnstileToken && await isTurnstileVerified(request, env, sys))
          || (!access.visitorOnly && await checkAuth(request, env, sys));

        if (!alreadyVerified) {
          const isVerified = await verifyTurnstileToken(turnstileToken, turnstileSecretKey);

          if (!isVerified) {
            const response = createErrorResponse(new AppError('Turnstile verification failed', 403));
            response.headers.set('Cache-Control', 'private, no-store');
            return applyCors(response, request, corsAllowedOrigins);
          }

          setTurnstileVerified = true;
        }
      }
    }

    const response = await route.handler();
    if (response.status === 101) return response;
    if (access.authenticated || access.shield || isConfig || path === '/admin/api' || (isApiRequest &&
        (turnstileToken || request.headers.has('X-Turnstile-Verified') || sys?.turnstile_enabled === 'true' ||
          normalizeGuestHiddenMetrics(sys?.guest_hidden_metrics).length > 0))) {
      response.headers.set('Cache-Control', 'private, no-store');
    }
    return applyCors(response, request, corsAllowedOrigins);
}

async function purgeExpiredTransientRows(db, now) {
  if (!db) return;
  const nowSec = Math.floor(now.getTime() / 1000);
  const nowMs = now.getTime();
  // 仅清理已创建的瞬态过期凭据/挑战表，严格走过期时间索引（零全表 SCAN）
  for (const [sql, param] of [
    ['DELETE FROM theme_preview_tickets WHERE expires <= ?', nowSec],
    ['DELETE FROM passkey_challenges WHERE id IN (SELECT id FROM passkey_challenges WHERE expires_at < ? LIMIT 200)', nowMs]
  ]) {
    try {
      await db.prepare(sql).bind(param).run();
    } catch (_) {
      // 表尚未初始化时安全跳过，避免冷启动产生无关 DDL
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let response;
    try {
      response = await dispatch(request, env, ctx, url);
      return response;
    } catch (error) {
      console.error('[Worker] Unhandled request error:', JSON.stringify({
        path: url.pathname,
        method: request.method,
        name: error?.name || 'Error',
        message: String(error?.message || 'Internal Server Error').slice(0, 200)
      }));
      const isApiPath = url.pathname.startsWith('/api/')
        || url.pathname === '/api'
        || url.pathname === '/admin/api'
        || url.pathname === '/mcp'
        || url.pathname === '/api/mcp';
      response = isApiPath
        ? new Response(JSON.stringify({ error: 'Internal Server Error', code: 500 }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
        })
        : new Response('Internal Server Error', {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' }
        });
      return response;
    } finally {
      recordRouteSample(url.pathname, request.method, request.headers.get('Upgrade'), response?.status ?? 500);
    }
  },

  async scheduled(event, env, ctx) {
    const cron = event.cron;
    debug(`[Cron] 定时任务触发: ${cron}`);

    const defaultBudgetMs = cron === '*/1 * * * *' ? 25000 : 50000;
    const rawBudget = env?.CRON_DEADLINE_MS;
    const budgetMs = rawBudget !== undefined && Number.isFinite(Number(rawBudget)) && Number(rawBudget) >= 0
      ? Number(rawBudget)
      : defaultBudgetMs;

    const deadlineController = new AbortController();
    let deadlineTimer = null;
    if (budgetMs === 0) {
      deadlineController.abort(new Error('cron_deadline_exceeded'));
    } else {
      deadlineTimer = setTimeout(() => {
        deadlineController.abort(new Error('cron_deadline_exceeded'));
      }, budgetMs);
      deadlineTimer.unref?.();
    }

    const { signal } = deadlineController;
    const checkDeadline = (step) => {
      if (signal.aborted) {
        console.warn(`[Cron] 已达墙钟截止时间 (${budgetMs}ms)，跳过步骤: ${step}`);
        return true;
      }
      return false;
    };

    try {
      const now = new Date();
      const day = now.getUTCDay();
      const hour = now.getUTCHours();
      const minute = now.getUTCMinutes();

      if (cron === '*/1 * * * *') {
        if (day === 0 && hour === 0 && minute < 5) {
          debug('[Cron] 每周日0:00-0:05表轮换期间，跳过离线节点检测');
        } else {
          if (checkDeadline('loadSiteSettings')) return;
          // 两项检测共用本轮设置，避免偶数分钟再次强制刷新。
          const siteSettings = await loadSiteSettings(env.DB, {
            forceRefresh: !!env.METRICS_BROADCASTER && minute % 2 === 0
          });
          if (checkDeadline('checkOfflineNodes')) return;
          debug('[Cron] 开始执行离线节点检测');
          await checkOfflineNodes(env.DB, { siteSettings, signal });
          debug('[Cron] 离线节点检测完成');
          if (checkDeadline('checkResourceAlerts')) return;
          debug('[Cron] 开始执行资源负载告警检测');
          await checkResourceAlerts(env, { siteSettings, signal });
          debug('[Cron] 资源负载告警检测完成');
          if (checkDeadline('staticSnapshotPush')) return;
          try {
            if (await staticSnapshotDue(env.DB, siteSettings, +now)) {
              const fresh = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
              if (!checkDeadline('runScheduledStaticSnapshotPush')) {
                await runScheduledStaticSnapshotPush(env, fresh, +now, { signal });
              }
            }
          } catch {
            console.warn('[Cron] 静态快照推送失败');
          }
        }
      } else if (cron === '0 * * * *') {
        let archived = false, sys;
        if (!checkDeadline('runDailyLatencyArchive')) {
          try {
            sys = await loadSettings(env.DB);
            const state = await runDailyLatencyArchive(env, sys, now);
            archived = state.backfilled;
          } catch { console.error('[Cron] 延迟归档失败'); }
        }
        if (!checkDeadline('checkDailyD1Storage')) {
          try {
            await checkDailyD1Storage(env, sys ?? await loadSettings(env.DB), now);
          } catch { console.error('[Cron] 容量检查或通知失败，下个整点重试'); }
        }
        if (!checkDeadline('runHistoryRotation') && day === 0 && archived && (hour === 0 || !(await readState(env.DB, 'history_rotation:' + utcDay(now), null)))) {
          debug('[Cron] 开始执行每周数据清理任务（表轮换）');
          await runHistoryRotation(env.DB, new Date());
        }
        if (!checkDeadline('checkExpiringServers')) {
          debug('[Cron] 检查是否到达服务器到期检测时间');
          await checkExpiringServers(env.DB, { scheduled: true, now: now.getTime(), signal });
        }
        if (!checkDeadline('purgeExpiredTransientRows')) {
          await purgeExpiredTransientRows(env.DB, now);
        }
      } else if (env.DEBUG == 1) {
        if (cron === '0 0 * * 0') {
          if (checkDeadline('debugWeeklyRotation')) return;
          debug('[Cron DEBUG] 开始执行每周数据清理任务（表轮换）');
          const state = await runDailyLatencyArchive(env, await loadSettings(env.DB), now);
          if (state.backfilled && !checkDeadline('debugRunHistoryRotation')) await runHistoryRotation(env.DB, now);
        } else if (cron === '0 12 * * *') {
          if (checkDeadline('debugExpiringServers')) return;
          debug('[Cron DEBUG] 开始执行服务器到期检测');
          await checkExpiringServers(env.DB, { signal });
          debug('[Cron DEBUG] 服务器到期检测完成');
        }
      }
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }
};
