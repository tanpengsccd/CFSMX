import { filterImportedAppearance } from '../shared/appearanceUrl.js';
import { validateAppearanceUrls } from '../utils/settings.js';
import { guardStaticBinding } from '../services/staticBinding.js';
import { inspectD1Storage } from '../services/d1StorageGuard.js';
import { estimateQuota, detectQuotaAnomalies, parseR2Usage } from '../shared/quotaEstimator.js';
import { hasAccessSession } from '../services/cfAccessService.js';
import { validateStaticPatch } from '../shared/staticVisitor.js';
import { syncGuestHiddenPolicy, syncShieldSettings } from '../services/surgeShield.js';
import {
  normalizeGuestHiddenMetrics,
  validateGuestHiddenMetrics
} from '../shared/guestHiddenMetrics.js';
import { SECURITY_ACTIONS, handleSecurityAction, isSecurityWrite } from './security.js';
import { normalizeSecuritySettings, alignRoutingPatch } from '../shared/securitySettings.js';
import { readBoundedJson } from '../utils/requestBody.js';
import { reserveLogin } from '../utils/loginLimit.js';
import { REPORT_DEFAULTS, buildReportUrl, normalizeReportSettings } from '../shared/agentReport.js';
import {
  ADMIN_SECRET_FIELDS,
  computeSecretFingerprint,
  isSecretMaskSentinel,
  maskSecretPreview
} from '../shared/secretMask.js';
import { parseVisitorOnlyHosts, validateVisitorHostPolicy } from '../shared/visitorHost.js';
import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand,
  buildUninstallCommand
} from '../shared/installCommand.js';
import { hasInvalidInstanceChars } from '../shared/instanceCommand.js';
import { authenticateHarnessRequest } from '../middleware/apiToken.js';
import { REPORT_FIELDS } from '../utils/settings.js';
import { applyServerPatches, deleteServers, saveChangedOrder, ServiceError } from '../services/serverMutations.js';
import { summarizeDurableObjectsUsage, DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO } from '../utils/cfUsageClassifier.js';
export { estimateDurableObjectsBillableRequests, summarizeDurableObjectsUsage } from '../utils/cfUsageClassifier.js';
import { routeSampleSnapshot } from '../utils/routeSamples.js';
import { buildAuthCookie, buildClearAuthCookies, buildUaCookies, buildClearUaCookies, checkAuth, getAuthenticatedToken, issuePreviewTicket, simpleAuthResponse, validateCredentials, generateToken, hasAppPasswordAccess } from '../middleware/auth.js';
import { getLegacyEmeraldThemeStatus, isLegacyBuiltinEmeraldThemeUrl } from '../shared/themeFallback.js';
import { getLatestMetricsForAllServers } from '../database/schema.js';
import { getAllServers, getServerDetail, clearServersListCache } from '../utils/cache.js';
import { hasWssScheduleChange, getWssReportScheduleState, isValidThemeOptions, normalizeBooleanSetting, normalizeDefaultLanguage, normalizeExpireNotificationTime, normalizeExpireReminder, normalizeFrontendWsTimeoutMinutes, normalizeLongHistoryPoints, normalizeNotificationLanguage, normalizeNotificationTemplate, normalizeNotificationTimezone, normalizeNotificationWebhookBody, normalizeNotificationWebhookFormat, normalizeNotificationWebhookHeaders, normalizeNotificationWebhookMethod, normalizePreferredTheme, normalizeResourceAlertRules, normalizeTgNotify, normalizeWssReportHours, saveSiteOptions, saveAppearanceOptions, saveThemeOptions, validateAdminTheme, validateAppPassword, validateUserAgent, SITE_FIELDS, APPEARANCE_FIELDS, IMPORTABLE_SITE_FIELDS, IMPORTABLE_APPEARANCE_FIELDS, loadSiteSettings, loadAppearanceOptions } from '../utils/settings.js';
import { mergeMetricsIntoServer } from '../utils/metrics.js';
import { normalizePctOrNull, normalizeTrafficOveragePolicy } from '../utils/traffic.js';
import { verifyTurnstileToken, hashPassword } from '../utils/common.js';
import { AppError, createSuccessResponse, createBadRequestResponse, createUnauthorizedResponse, createNotFoundResponse, createErrorResponse } from '../utils/errors.js';
import { addServerColumns } from '../database/updateDatabase.js';
import { clearResourceAlertState, executeTestNotification, hasNotificationTarget, isSmtpNotificationTarget, resolveNotificationChannels } from '../services/notification.js';
import { maskNotificationChannels, prepareNotificationChannelsForSave } from '../shared/notificationChannels.js';
import { HISTORY_PARTITION_PICK_SQL, insertServerWithPartition } from '../database/indexOptimization.js';
import { agentProtocolState, normalizeConnectionMode, normalizePingMode, normalizeWssReportInterval, validatePingNode, validateNetworkInterfaces } from '../utils/agentConfig.js';
import { scheduleAgentReportModeChanged } from '../utils/agentConfigNotify.js';
import { detectBillingCycle, detectCurrencySymbol, normalizeBillingCycle, normalizeCurrency, normalizePrice, renewExpireDateIfNeeded } from '../utils/serverBilling.js';
import { THEME_PREVIEW_AUTH_TTL_SECONDS } from '../utils/config.js';
import { parseFrameAncestorOrigins } from '../utils/csp.js';
import { handlePasskeyAction } from './passkey.js';
import { handleApiTokenAdminAction } from './adminTokens.js';
import {
  isValidIpv4,
  isValidIpv6,
  listDdnsOverview,
  syncDdnsTargets,
  testCloudflareDdnsConnection
} from '../services/ddnsService.js';
import {
  autoSetupCloudflareTurnstile,
  deleteCloudflareTurnstileWidget,
  inspectCloudflareTurnstileWidget
} from '../services/turnstileService.js';
import {
  createEmptyAssetMeta,
  createEmptyDdnsConfig,
  getAssetMetaMap,
  invalidateAssetMetaCache,
  invalidateDdnsCache,
  isAssetMetaEmpty,
  loadCachedDdnsMap,
  recordAuditLog,
  upsertAssetMeta,
  upsertServerDdnsConfig
} from '../services/harnessStorage.js';

const PING_NODE_FIELDS = ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4'];
const THEME_PREVIEW_AUTH_COOKIE = 'cfsmx_theme_preview_auth';
const LEGACY_THEME_PREVIEW_AUTH_COOKIE = 'cfsm_theme_preview_auth';

// 导入服务器：分区号在同一条 INSERT 内分配，优先沿用文件里的 history_partition_id（若空闲），
// 否则取最小空闲值。与新增共用同一套表达式，避免与并发新增撞号。
const IMPORT_SERVER_SQL = `
  WITH pref(p) AS (SELECT ?),
  next AS (
    SELECT ${HISTORY_PARTITION_PICK_SQL} AS pid
    FROM pref
  )
  INSERT INTO servers (id, name, server_group, region, tags, note, price, billing_cycle, auto_renewal,
    currency, expire_date,
    traffic_limit, traffic_calc_type, "interface", reset_day, collect_interval, report_interval, wss_report_interval, connection_mode, ping_mode,
    auto_update, custom_ct, custom_cu, custom_cm, custom_bd, node_1, node_2, node_3, node_4, rx_correction, tx_correction,
    offline_notify_disabled, is_hidden, sort_order, history_partition_id, timestamp, traffic_alert_percent,
    traffic_overage_action, traffic_throttle_kbps)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, pid, ?, ?, ?, ?
  FROM next
  WHERE pid IS NOT NULL
`;

function normalizeBooleanFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? '1' : '0';
}

function normalizeServerRegion(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
}

function normalizeServerBillingData(data = {}) {
  const billingCycle = normalizeBillingCycle(data.billing_cycle || detectBillingCycle(data.price));
  const autoRenewal = normalizeBooleanFlag(data.auto_renewal);

  return {
    price: normalizePrice(data.price),
    billing_cycle: billingCycle,
    auto_renewal: autoRenewal,
    currency: normalizeCurrency(data.currency || detectCurrencySymbol(data.price) || '¥'),
    expire_date: renewExpireDateIfNeeded(
      data.expire_date || '',
      billingCycle,
      autoRenewal
    ).expire_date
  };
}

function isValidUUID(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

function isValidName(name) {
  return name && typeof name === 'string' && name.trim().length > 0 && name.length <= 100;
}

function isMissingColumnError(error) {
  const message = error?.message || String(error);
  return /no such column|has no column/i.test(message);
}

async function handleServerMutationError(db, error, fallbackMessage) {
  if (isMissingColumnError(error)) {
    console.warn('检测到数据库字段缺失，尝试添加缺失字段...');
    await addServerColumns(db);
    return createBadRequestResponse('dbColumnsAdded');
  }

  const errMsg = error?.message || String(error);
  return createBadRequestResponse(errMsg || fallbackMessage);
}

function sanitizeCspDomains(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .split(',')
    .map(s => s.trim())
    .map(normalizeCspOrigin)
    .filter(Boolean)
    .filter((domain, index, arr) => arr.indexOf(domain) === index)
    .join(',');
}

function sanitizeFrameAncestorDomains(input) {
  if (!input || typeof input !== 'string') return '';
  return parseFrameAncestorOrigins(input).join(',');
}

function normalizeCspOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\s;"']/.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    if (url.pathname && url.pathname !== '/') return '';
    return url.origin;
  } catch (_) {
    return '';
  }
}

function normalizePingNodeFields(source, fields = PING_NODE_FIELDS) {
  const values = {};
  for (const field of fields) {
    if (source?.[field] === undefined) continue;
    const result = validatePingNode(source[field]);
    if (!result.valid) {
      return { valid: false, field };
    }
    // Keep the disabled-node sentinel as text so D1 does not coerce it to 0.0 in TEXT columns.
    values[field] = source[field] === 0 || source[field] === '0' ? '0' : result.value;
  }
  return { valid: true, values };
}

function normalizeImportedPingNodeValue(value) {
  return value === null || value === undefined ? '' : value;
}

function normalizeNetworkInterfaceField(value) {
  const result = validateNetworkInterfaces(value);
  if (!result.valid) {
    return { valid: false, value: '' };
  }
  return { valid: true, value: result.value };
}

function hasAppearanceInput(settings) {
  if (settings.appearance_options !== undefined) return true;
  return APPEARANCE_FIELDS
    .filter(field => field !== 'theme_options')
    .some(field => settings[field] !== undefined);
}

function buildThemePreviewUrl(request, themeUrl, scope = 'visitor') {
  if (scope === 'admin') {
    const previewUrl = new URL('/admin', request.url);
    previewUrl.searchParams.set('admin_theme_url', themeUrl);
    return previewUrl.toString();
  }
  const previewUrl = new URL('/', request.url);
  previewUrl.searchParams.set('theme_url', themeUrl);
  return previewUrl.toString();
}

function buildThemePreviewAuthCookie(request, token) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${THEME_PREVIEW_AUTH_COOKIE}=${encodeURIComponent(token)}; Max-Age=${THEME_PREVIEW_AUTH_TTL_SECONDS}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function buildClearThemePreviewAuthCookie(request, cookieName = THEME_PREVIEW_AUTH_COOKIE) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function buildClearThemePreviewAuthCookies(request) {
  return [
    buildClearThemePreviewAuthCookie(request, THEME_PREVIEW_AUTH_COOKIE),
    buildClearThemePreviewAuthCookie(request, LEGACY_THEME_PREVIEW_AUTH_COOKIE)
  ];
}

function createSuccessResponseWithCookies(data, cookies = []) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const cookie of cookies) {
    if (cookie) headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(data), { status: 200, headers });
}

export function normalizeThemeUrl(value) {
  if (value === undefined) return undefined;
  const raw = String(value || '').trim();
  if (!raw) return '';

  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'github.com') return null;
    if (url.username || url.password || url.search || url.hash) return null;

    const parts = url.pathname.split('/').filter(Boolean);
    const ref = parts[3];
    if (
      parts.length < 4 ||
      parts[2] !== 'tree' ||
      !/^[A-Za-z0-9._-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9._-]+$/.test(parts[1]) ||
      !/^[A-Za-z0-9._-]+$/.test(ref) ||
      parts.some(part => part === '.' || part === '..' || /[%\\]/.test(part))
    ) {
      return null;
    }

    return `https://github.com/${parts.join('/')}`;
  } catch (_) {
    return null;
  }
}

function getThemeRawIndexUrl(themeUrl) {
  const normalized = normalizeThemeUrl(themeUrl);
  if (!normalized) return '';

  const url = new URL(normalized);
  const parts = url.pathname.split('/').filter(Boolean);
  const owner = parts[0];
  const repo = parts[1];
  const ref = parts[3];
  const themePath = [owner, repo, ref, ...parts.slice(4)]
    .map(part => encodeURIComponent(part))
    .join('/');
  return `https://raw.githubusercontent.com/${themePath}/index.html`;
}

export async function validateThemeUrlAvailable(themeUrl) {
  if (!themeUrl) return true;

  const rawIndexUrl = getThemeRawIndexUrl(themeUrl);
  if (!rawIndexUrl) return false;

  try {
    const res = await fetch(rawIndexUrl, {
      method: 'GET',
      headers: { 'User-Agent': 'CFSMX-Theme-Validate' }
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

function utcRange(time) {
  const date = new Date(time).toISOString().slice(0, 10);
  return { start: date, end: date, startTime: date + 'T00:00:00.000Z', endTime: new Date(time).toISOString() };
}

const dailyFields = {
  d1AnalyticsAdaptiveGroups: '(limit: 10000, filter: { date_geq: $start, date_leq: $end }) { sum { rowsRead rowsWritten } dimensions { databaseId } }',
  workersInvocationsAdaptive: '(limit: 10000, filter: { datetime_geq: $startTime, datetime_leq: $endTime }) { sum { requests subrequests errors } }',
  workersProject: ': workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $startTime, datetime_leq: $endTime, scriptName: $script }) { sum { requests subrequests errors } }',
  durableObjectsInvocationsAdaptiveGroups: '(limit: 10000, filter: { date_geq: $start, date_leq: $end }) { sum { requests } dimensions { type } }',
  durableObjectsPeriodicGroups: '(limit: 10000, filter: { date_geq: $start, date_leq: $end }) { sum { duration inboundWebsocketMsgCount outboundWebsocketMsgCount } }'
};
const usageFields = {
  ...dailyFields,
  r2OperationsAdaptiveGroups: '(limit: 10000, filter: { datetime_geq: $month, datetime_leq: $endTime }) { sum { requests } dimensions { actionType bucketName } }',
  r2StorageAdaptiveGroups: '(limit: 10000, filter: { datetime_geq: $prevstartTime, datetime_leq: $endTime }, orderBy: [datetime_DESC]) { max { payloadSize metadataSize objectCount } dimensions { bucketName datetime } }'
};

function usageQuery(keys, variables) {
  const fields = keys.map(key => key + usageFields[key]).join(' ');
  const previous = keys.filter(key => Object.hasOwn(dailyFields, key))
    .map(key => key + dailyFields[key].replace(/\$(start|end)/g, '$$prev$1')).join(' ');
  const scope = 'accounts(filter: { accountTag: $accountTag })';
  const body = `viewer { ${scope} { ${fields} } ${previous ? `previous: ${scope} { ${previous} }` : ''} }`;
  const types = { accountTag: 'string!', script: 'string!', month: 'Time!', start: 'Date', end: 'Date',
    startTime: 'Time!', endTime: 'Time!', prevstart: 'Date', prevend: 'Date', prevstartTime: 'Time!', prevendTime: 'Time!' };
  const names = [...new Set(body.match(/\$\w+/g))].map(name => name.slice(1));
  return { query: `query CloudflareUsage(${names.map(k => '$' + k + ': ' + types[k]).join(', ')}) { ${body} }`,
    variables: Object.fromEntries(names.map(k => [k, variables[k]])) };
}

const reasons = {
  redirect: ['已拒绝用量接口的重定向，请检查上游服务', 'Usage API redirect blocked. Check the upstream service.'],
  denied: ['请检查账号范围和 Account Analytics: Read 权限', 'Check the account scope and Account Analytics: Read permission'],
  limited: ['数据集受限，请检查套餐或稍后重试', 'Dataset restricted. Check your plan or retry later.'],
  unavailable: ['用量数据暂不可用，请稍后重试', 'Usage unavailable. Try again later.'],
  timeout: ['用量查询超时，请稍后重试', 'Usage query timed out. Try again later.']
};
function usageIssue(code, dataset) {
  const [zh, en] = reasons[code];
  return { code, dataset, zh, en };
}

async function queryUsage(token, variables) {
  const signal = AbortSignal.timeout(11000);
  const account = {}, previous = {}, issues = [];
  async function read(keys) {
    const dataset = keys.length === 1 ? keys[0] : 'Analytics';
    try {
      const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
        redirect: 'manual', signal, method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(usageQuery(keys, variables))
      });
      if (response.status >= 300 && response.status < 400) {
        issues.push(usageIssue('redirect', dataset));
        return;
      }
      const payload = await response.json().catch(() => null);
      const errors = Array.isArray(payload?.errors) ? payload.errors : [];
      const viewer = payload?.data?.viewer;
      const denied = [401, 403].includes(response.status) ||
        errors.some(e => /permission|not authorized|forbidden|access denied|authentication/i.test(e?.message));
      const code = denied ? 'denied' : response.status === 429 || errors.length ? 'limited' : 'unavailable';
      if (!response.ok || (!viewer?.accounts?.[0] && !viewer?.previous?.[0])) {
        // 整批被拒时仅对数据集错误做一次拆分，共用超时预算。
        if (keys.length > 1 && errors.length && (response.ok || response.status === 400) &&
            (!denied || keys.some(k => errors.some(e => e?.message?.includes(k))))) {
          await Promise.all(keys.map(k => read([k])));
        } else issues.push(usageIssue(code, dataset));
        return;
      }
      for (const key of keys) {
        for (const [scope, target] of [['accounts', account], ['previous', previous]]) {
          if (scope === 'previous' && !Object.hasOwn(dailyFields, key)) continue;
          const rows = viewer[scope]?.[0]?.[key];
          const failed = errors.some(e => Array.isArray(e?.path) && e.path.includes(scope) && e.path.includes(key));
          const valid = Array.isArray(rows) && rows.every(row => key === 'r2StorageAdaptiveGroups'
            ? row?.dimensions && row.max : row?.sum && (key !== 'r2OperationsAdaptiveGroups' || row.dimensions));
          if (!failed && valid) target[key] = rows;
          else issues.push(usageIssue(code, scope === 'previous' ? 'previous.' + key : key));
        }
      }
    } catch {
      issues.push(usageIssue(signal.aborted ? 'timeout' : 'unavailable', dataset));
    }
  }
  await read(Object.keys(usageFields));
  return { account, previous, issues };
}

function parseDailyUsage(account, scriptName) {
  const workers = groups => Array.isArray(groups) ? Object.fromEntries(['requests','subrequests','errors'].map(k =>
    [k, groups.reduce((sum, g) => sum + Number(g.sum?.[k] || 0), 0)])) : null;
  const project = workers(account.workersProject);
  // Empty analytics groups mean zero. Missing groups cannot establish usage.
  const d1 = Array.isArray(account.d1AnalyticsAdaptiveGroups);
  const invocations = Array.isArray(account.durableObjectsInvocationsAdaptiveGroups);
  const periodic = Array.isArray(account.durableObjectsPeriodicGroups);
  const groups = account.d1AnalyticsAdaptiveGroups || [];
  const usage = groups.reduce((total, group) => {
    total.rowsRead += Number(group.sum?.rowsRead || 0);
    total.rowsWritten += Number(group.sum?.rowsWritten || 0);
    return total;
  }, { rowsRead: 0, rowsWritten: 0 });
  const workersRequests = (account.workersInvocationsAdaptive || []).reduce((total, group) => {
    return total + Number(group.sum?.requests || 0);
  }, 0);
  const durableObjectsUsage = summarizeDurableObjectsUsage(
    account.durableObjectsInvocationsAdaptiveGroups || [],
    account.durableObjectsPeriodicGroups || []
  );
  const durableObjectsDuration = (account.durableObjectsPeriodicGroups || []).reduce((total, group) => {
    return total + Number(group.sum?.duration || 0);
  }, 0);
  return {
    workers: workers(account.workersInvocationsAdaptive),
    workersProject: project && { ...project, scriptName },
    rowsRead: d1 ? usage.rowsRead : null,
    rowsWritten: d1 ? usage.rowsWritten : null,
    workersRequests: Array.isArray(account.workersInvocationsAdaptive) ? workersRequests : null,
    durableObjectsRequests: invocations && periodic ? durableObjectsUsage.billableRequests : null,
    durableObjectsHttpRequests: durableObjectsUsage.httpRequests,
    durableObjectsHibernationWakeups: durableObjectsUsage.hibernationWakeups,
    durableObjectsInboundWebSocketMessages: durableObjectsUsage.inboundWebSocketMessages,
    durableObjectsOutboundWebSocketMessages: durableObjectsUsage.outboundWebSocketMessages,
    durableObjectsRawRequests: durableObjectsUsage.rawRequests,
    durableObjectsRequestsEstimated: true,
    durableObjectsRequestBillingRatio: DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO,
    durableObjectsDuration: periodic ? durableObjectsDuration : null,
    scope: {
      account: {
        workersScriptFiltered: false, durableObjectsNamespaceFiltered: false, d1DatabaseFiltered: false,
        available: {
          rowsRead: d1, rowsWritten: d1, workersRequests: Array.isArray(account.workersInvocationsAdaptive),
          durableObjectsRequests: invocations && periodic, durableObjectsDuration: periodic,
          invocations, periodic
        }
      },
      project: { workersRequests: project?.requests ?? null, durableObjectsRequests: null, durableObjectsDuration: null, rowsRead: null, rowsWritten: null }
    },
    raw: { ...usage, workersRequests, durableObjectsDuration, durableObjects: durableObjectsUsage.raw },
    estimated: { durableObjectsRequests: durableObjectsUsage.estimated },
    databaseCount: groups.length
  };
}

export async function getD1DailyUsage(token, accountId, db, sys = {}) {
  if (!token) throw new Error('cloudflareTokenRequired');
  if (!accountId) throw new Error('cloudflareAccountIdRequired');

  const now = Date.now();
  const todayRange = utcRange(now);
  const yesterdayRange = utcRange(Date.parse(todayRange.startTime) - 1);
  const script = (await resolveValidCfTokenCheckCache(sys))?.discoveredWorkerService || 'cf-server-monitor';
  const { account, previous, issues } = await queryUsage(token, {
    accountTag: accountId, script, month: todayRange.start.slice(0, 7) + '-01T00:00:00Z',
    ...todayRange, ...Object.fromEntries(Object.entries(yesterdayRange).map(([k,v]) => ['prev' + k, v]))
  });
  const today = parseDailyUsage(account, script);
  const yesterday = parseDailyUsage(previous, script);
  const bucket = [sys.static_visitor_r2_jurisdiction, sys.static_visitor_r2_bucket || 'cfsmx-static-visitor'].filter(Boolean).join('_');
  const r2 = parseR2Usage(account, bucket);
  for (const target of [r2, r2.bucket]) {
    if (!account.r2OperationsAdaptiveGroups) target.classA = target.classB = null;
    if (!account.r2StorageAdaptiveGroups) target.storageBytes = target.objectCount = null;
  }
  const result = { issues, today, yesterday, r2, workers: today.workers, workersProject: today.workersProject, routeSamples: routeSampleSnapshot() };
  if (!db) return result;
  const [d1Storage, counts] = await Promise.all([inspectD1Storage(db).catch(() => {
    issues.push(usageIssue('unavailable', 'D1'));
    return { dbBytes: null };
  }), db.prepare(`
    SELECT COUNT(*) AS actualServerCount, COUNT(CASE WHEN is_hidden = '0' THEN 1 END) AS publicServerCount,
      COALESCE(SUM(86400.0 / CASE WHEN report_interval > 0 THEN report_interval ELSE 60 END),0) AS dailyReports FROM servers`).first().catch(() => {
    issues.push(usageIssue('unavailable', 'servers'));
    return {};
  })]);
  const estimated = estimateQuota({ ...sys, ...counts, dbBytes: d1Storage.dbBytes });
  const anomalies = detectQuotaAnomalies(estimated, { ...today, workersRequests: today.workersProject?.requests ?? today.workersRequests,
    d1Bytes: d1Storage.dbBytes, classA: r2.classA, classB: r2.classB, r2Bytes: r2.storageBytes });
  return { ...result, ...counts, d1Storage, estimated, anomalies };
}

async function handleLoginAction({ request, env, sys, data }) {
  const { username, password } = data;

  if (!username || !password) {
    return createBadRequestResponse('missingCredentials');
  }

  const turnstileEnabled = sys && (sys.turnstile_enabled === 'true' || sys.turnstile_enabled === true);
  const turnstileLoginEnabled = sys && (sys.turnstile_login_enabled === 'true' || sys.turnstile_login_enabled === true);
  const turnstileSecretKey = sys && sys.turnstile_secret_key || '';

  // 携带正确 App 访问口令的第三方客户端（iOS 小组件、脚本等）可跳过人机验证，
  // 但仍需通过下方的用户名/口令校验，App 口令只放宽 Turnstile，不替代登录凭据。
  const appPasswordBypassesTurnstile = hasAppPasswordAccess(request, sys);

  if ((turnstileEnabled || turnstileLoginEnabled) && !appPasswordBypassesTurnstile) {
    const turnstileToken = request.headers.get('X-Turnstile-Token');
    const isTurnstileVerified = await verifyTurnstileToken(turnstileToken, turnstileSecretKey);

    if (!isTurnstileVerified) {
      return createErrorResponse(new AppError('verificationFailed', 403));
    }
  }

  const resetFailures = reserveLogin(request);
  if (!resetFailures) return Response.json({ error: 'rateLimited', code: 429 }, {
    status: 429, headers: { 'Retry-After': '900' }
  });
  const credentialResult = await validateCredentials(username, password, env, sys);

  if (!credentialResult.valid) {
    return createUnauthorizedResponse('invalidCredentials');
  }

  resetFailures();
  if (credentialResult.needsPasswordUpgrade) {
    try {
      const upgradedPasswordHash = await hashPassword(password);
      await saveSiteOptions(env.DB, { password: upgradedPasswordHash });
      if (sys) {
        sys.password = upgradedPasswordHash;
      }
    } catch (e) {
      console.error('Password hash upgrade failed:', e);
    }
  }

  try {
    const token = await generateToken(env, sys);
    return createSuccessResponseWithCookies({
      success: true,
      token: token,
      message: 'loginSuccessful'
    }, [
      buildAuthCookie(request, token),
      ...buildUaCookies(request, sys?.ua)
    ]);
  } catch (e) {
    return createErrorResponse(e);
  }
}

function handleLogoutAction({ request }) {
  return createSuccessResponseWithCookies({
    success: true
  }, [
    ...buildClearAuthCookies(request),
    ...buildClearUaCookies(request),
    ...buildClearThemePreviewAuthCookies(request)
  ]);
}

function handleClearThemePreviewAuthAction({ request }) {
  return createSuccessResponseWithCookies({
    success: true
  }, [
    ...buildClearThemePreviewAuthCookies(request)
  ]);
}

const PUBLIC_ADMIN_ACTION_HANDLERS = {
  login: handleLoginAction,
  passkey_login_options: handlePasskeyAction,
  passkey_login_verify: handlePasskeyAction,
  logout: handleLogoutAction,
  clear_theme_preview_auth: handleClearThemePreviewAuthAction
};

function parseStoredJsonObject(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

export async function resolveValidCfTokenCheckCache(fullSettings = {}) {
  const token = String(fullSettings?.cloudflare_token ?? '').trim();
  if (!token || isSecretMaskSentinel(token)) return null;
  const parsed = parseStoredJsonObject(fullSettings?.cf_token_check_cache);
  if (!parsed || typeof parsed.tokenFingerprint !== 'string' || !parsed.tokenFingerprint) return null;
  const currentFingerprint = await computeSecretFingerprint(token);
  if (!currentFingerprint || parsed.tokenFingerprint !== currentFingerprint) return null;
  const savedAccountId = String(fullSettings?.cloudflare_account_id ?? '').trim();
  if (String(parsed.accountId ?? '').trim() !== savedAccountId) return null;
  return {
    ...parsed,
    stale: false
  };
}

export function sanitizeAdminSettings(fullSettings = {}) {
  const { jwt_secret, password, ...rest } = fullSettings || {};
  const safeSettings = { ...rest };
  const secretConfigured = {};
  for (const field of ADMIN_SECRET_FIELDS) {
    const raw = String(fullSettings?.[field] ?? '').trim();
    const configured = raw.length > 0 && !isSecretMaskSentinel(raw);
    secretConfigured[field] = configured;
    safeSettings[field] = configured ? maskSecretPreview(raw) : '';
  }
  const managedWidget = parseStoredJsonObject(fullSettings?.turnstile_managed_widget);
  return {
    ...safeSettings,
    guest_hidden_metrics: normalizeGuestHiddenMetrics(fullSettings?.guest_hidden_metrics),
    notification_channels: maskNotificationChannels(resolveNotificationChannels(fullSettings)),
    turnstile_managed_widget: managedWidget,
    secret_configured: secretConfigured,
    password_configured: Boolean(String(password || '').trim())
  };
}

async function handleGetSettingsAction({ env, sys, loadFullSettings }) {
  const fullSettings = loadFullSettings ? await loadFullSettings() : sys;
  const mergedSettings = { ...REPORT_DEFAULTS, ...fullSettings };
  const sanitized = sanitizeAdminSettings(mergedSettings);
  sanitized.cf_token_check_cache = await resolveValidCfTokenCheckCache(mergedSettings);
  const rawApiSecret = String(env.API_SECRET || '').trim();
  return createSuccessResponse({
    success: true,
    settings: sanitized,
    ...getLegacyEmeraldThemeStatus(mergedSettings),
    api_secret_masked: maskSecretPreview(rawApiSecret),
    api_secret_configured: rawApiSecret.length > 0
  }, { 'Cache-Control': 'private, no-store' });
}

async function handleStartThemePreviewAction({ request, env, sys, data }) {
  const normalizedThemeUrl = normalizeThemeUrl(data.theme_url);
  if (!normalizedThemeUrl) {
    return createBadRequestResponse('invalidThemeUrl');
  }
  if (!isLegacyBuiltinEmeraldThemeUrl(normalizedThemeUrl) && !await validateThemeUrlAvailable(normalizedThemeUrl)) {
    return createBadRequestResponse('invalidThemeUrl');
  }

  if (!hasAccessSession(request) && !await getAuthenticatedToken(request, env, sys)) {
    return simpleAuthResponse();
  }

  const scope = data.scope === 'admin' ? 'admin' : 'visitor';
  const token = await issuePreviewTicket(request, env, sys, normalizedThemeUrl, scope, THEME_PREVIEW_AUTH_TTL_SECONDS);
  return createSuccessResponse({
    success: true,
    preview_url: buildThemePreviewUrl(request, normalizedThemeUrl, scope)
  }, {
    'Cache-Control': 'private, no-store',
    'Set-Cookie': buildThemePreviewAuthCookie(request, token)
  });
}

async function handleSaveThemeOptionsAction({ env, sys, data }) {
  const themeOptions = data.theme_options ?? data.settings?.theme_options;
  if (!isValidThemeOptions(themeOptions)) {
    return createBadRequestResponse('invalidThemeOptionsFormat');
  }

  const saved = await saveThemeOptions(env.DB, themeOptions);
  if (sys) {
    sys.theme_options = saved;
  }

  return createSuccessResponse({
    success: true,
    theme_options: saved,
    message: 'updateSuccess'
  });
}

async function loadProtocolObservations(env, servers) {
  const binding = env.METRICS_BROADCASTER;
  const observations = new Map();
  if (!binding || !servers.length) return observations;
  try {
    const stub = binding.get(binding.idFromName('global'));
    for (let i = 0; i < servers.length; i += 500) {
      const serverIds = servers.slice(i, i + 500).map(server => String(server.id));
      const response = await stub.fetch('http://internal/agent-protocols', {
        method: 'POST', body: JSON.stringify({ serverIds })
      });
      if (!response.ok) continue;
      for (const [id, value] of Object.entries(await response.json())) observations.set(id, value);
    }
  } catch {
    console.warn('[admin] protocol observations unavailable');
  }
  return observations;
}

async function handleListAction({ env, sys, data }) {
  // 管理后台「刷新缓存」会带 refresh: true，跳过本 isolate 的 120 秒列表缓存直接读 D1
  if (data?.refresh === true) {
    clearServersListCache();
    invalidateAssetMetaCache(env.DB);
    invalidateDdnsCache(env.DB);
  }

  const servers = await getAllServers(env.DB);
  const schedule = getWssReportScheduleState(sys);
  const [latestMetricsMap, assetMetaMap, ddnsMap, observations] = await Promise.all([
    getLatestMetricsForAllServers(env.DB),
    getAssetMetaMap(env.DB),
    loadCachedDdnsMap(env.DB),
    loadProtocolObservations(env, servers)
  ]);

  const now = Date.now();
  const ONLINE_THRESHOLD = 300000;
  const stats = {
    total: servers.length,
    online: 0,
    offline: 0,
    total_cpu: 0,
    total_net_in: 0,
    total_net_out: 0,
    avg_cpu: 0
  };

  const serversWithStatus = servers.map(server => {
    const latestMetrics = latestMetricsMap.get(server.id);
    const ddnsCfg = ddnsMap.get(String(server.id)) || createEmptyDdnsConfig(String(server.id));
    const item = {
      ...server,
      ...agentProtocolState(server, schedule, observations.get(String(server.id)), now),
      region_override: server.region || '',
      asset_meta: assetMetaMap.get(String(server.id)) || createEmptyAssetMeta()
    };
    let isOnline = false;

    if (latestMetrics) {
      isOnline = (now - latestMetrics.timestamp) < ONLINE_THRESHOLD;
      mergeMetricsIntoServer(item, latestMetrics);
    } else {
      item.last_updated = 0;
      item.is_online = false;
      item.cpu_cores = 0;
      item.cpu_info = '';
      item.arch = '';
      item.os = '';
      item.agent_version = '';
      item.ip_v4 = '0';
      item.ip_v6 = '0';
      item.boot_time = '';
    }

    const currentIpv4 = isValidIpv4(item.ip_v4) ? String(item.ip_v4).trim() : '';
    const currentIpv6 = isValidIpv6(item.ip_v6) ? String(item.ip_v6).trim() : '';
    const ipv4Drifted = Boolean(
      ddnsCfg.enabled && ddnsCfg.domain &&
      (ddnsCfg.record_types === 'A' || ddnsCfg.record_types === 'both') &&
      currentIpv4 && currentIpv4 !== ddnsCfg.last_synced_ipv4
    );
    const ipv6Drifted = Boolean(
      ddnsCfg.enabled && ddnsCfg.domain &&
      (ddnsCfg.record_types === 'AAAA' || ddnsCfg.record_types === 'both') &&
      currentIpv6 && currentIpv6 !== ddnsCfg.last_synced_ipv6
    );
    item.ddns = {
      enabled: Boolean(ddnsCfg.enabled),
      domain: ddnsCfg.domain || '',
      domains: Array.isArray(ddnsCfg.domains)
        ? ddnsCfg.domains
        : String(ddnsCfg.domain || '').split(',').map(s => s.trim()).filter(Boolean),
      record_types: ddnsCfg.record_types || 'both',
      proxied: Boolean(ddnsCfg.proxied),
      ttl: ddnsCfg.ttl || 1,
      zone_id: ddnsCfg.zone_id || '',
      last_synced_ipv4: ddnsCfg.last_synced_ipv4 || '',
      last_synced_ipv6: ddnsCfg.last_synced_ipv6 || '',
      last_synced_at: ddnsCfg.last_synced_at || 0,
      last_trigger: ddnsCfg.last_trigger || '',
      last_status: ddnsCfg.last_status || '',
      last_error: ddnsCfg.last_error || '',
      ip_drifted: ipv4Drifted || ipv6Drifted
    };

    item.is_online = isOnline;
    if (!item.region) item.region = server.region || '';
    delete item.bandwidth;

    if (isOnline) {
      stats.online++;
      stats.total_cpu += parseFloat(item.cpu) || 0;
      stats.total_net_in += parseFloat(item.net_in_speed) || 0;
      stats.total_net_out += parseFloat(item.net_out_speed) || 0;
    } else {
      stats.offline++;
    }

    return item;
  });

  if (stats.online > 0) {
    stats.avg_cpu = (stats.total_cpu / stats.online).toFixed(2);
  }

  return createSuccessResponse({
    success: true,
    servers: serversWithStatus,
    stats
  });
}

async function handleD1UsageAction({ data, sys, env }) {
  const hasCloudflareToken = Object.prototype.hasOwnProperty.call(data, 'cloudflare_token');
  const hasCloudflareAccountId = Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id');
  const rawToken = hasCloudflareToken ? data.cloudflare_token : (sys?.cloudflare_token || '');
  const cloudflareToken = isSecretMaskSentinel(rawToken) ? (sys?.cloudflare_token || '') : rawToken;
  const cloudflareAccountId = hasCloudflareAccountId ? data.cloudflare_account_id : (sys?.cloudflare_account_id || '');

  try {
    const usage = await getD1DailyUsage(String(cloudflareToken || '').trim(), String(cloudflareAccountId || '').trim(), env.DB, sys);
    return createSuccessResponse({
      success: true,
      usage,
      message: 'd1UsageQueried'
    });
  } catch (e) {
    return createBadRequestResponse(e.message);
  }
}

async function handleSendTestNotificationAction({ data, env, sys }) {
  try {
    const savedSettings = sys && Object.keys(sys).length > 0
      ? sys
      : (env?.DB ? await loadSiteSettings(env.DB) : {});
    const outcome = await executeTestNotification(savedSettings, data);
    if (outcome.status === 200) {
      if (!outcome.success) {
        console.warn('Test notification failed:', outcome.error);
      }
      return createSuccessResponse({
        success: outcome.success,
        message: outcome.message,
        ...(outcome.error ? { error: outcome.error } : {}),
        total: outcome.total,
        succeeded: outcome.succeeded,
        failed: outcome.failed,
        results: outcome.results
      });
    }
    return new Response(JSON.stringify({
      success: false,
      error: outcome.error,
      message: outcome.message,
      code: outcome.status,
      results: outcome.results || []
    }), {
      status: outcome.status,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (e) {
    return createBadRequestResponse(`testNotificationFailed: ${e?.message || e}`);
  }
}

async function handleDdnsListAction({ env, sys }) {
  const overview = await listDdnsOverview(env, sys);
  return createSuccessResponse({
    success: true,
    ...overview
  });
}

async function handleDdnsSaveAction({ env, data }) {
  const serverId = String(data?.server_id || data?.id || '').trim();
  if (!isValidUUID(serverId)) {
    return createBadRequestResponse('invalidServerId');
  }
  let existing = null;
  try {
    existing = await getServerDetail(env.DB, serverId, true);
  } catch (e) {
    if (!/no such table/i.test(String(e?.message || e || ''))) {
      throw e;
    }
  }
  if (!existing) {
    return createNotFoundResponse('serverNotFound');
  }
  const result = await upsertServerDdnsConfig(env.DB, serverId, data?.config || data);
  if (!result.ok) {
    return createBadRequestResponse(result.error || 'ddnsSaveFailed');
  }
  return createSuccessResponse({
    success: true,
    config: result.config,
    message: 'updateSuccess'
  });
}

async function handleDdnsSyncAction({ env, sys, data }) {
  const serverId = String(data?.server_id || '').trim();
  if (serverId && !isValidUUID(serverId)) {
    return createBadRequestResponse('invalidServerId');
  }
  // Single-server manual sync defaults to force=true; fleet-wide sync defaults to force=false unless explicitly requested
  const force = data?.force !== undefined ? Boolean(data.force) : Boolean(serverId);
  const syncResult = await syncDdnsTargets(env, {
    serverId,
    trigger: 'manual',
    force,
    siteSettings: sys
  });
  return createSuccessResponse({
    success: syncResult.ok,
    ...syncResult
  });
}

async function handleDdnsTestAction({ sys, data }) {
  const hasExplicitReuse = Boolean(data && Object.prototype.hasOwnProperty.call(data, 'cf_dns_reuse_cf_token'));
  const hasExplicitDedicated = Boolean(data && Object.prototype.hasOwnProperty.call(data, 'cf_dns_token'));
  const hasExplicitCfToken = Boolean(data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_token'));

  const effectiveSettings = { ...sys };
  if (hasExplicitReuse) {
    effectiveSettings.cf_dns_reuse_cf_token = normalizeBooleanSetting(data.cf_dns_reuse_cf_token, 'true');
  }
  if (hasExplicitDedicated) {
    const rawDedicated = String(data.cf_dns_token ?? '').trim();
    effectiveSettings.cf_dns_token = isSecretMaskSentinel(rawDedicated) ? String(sys?.cf_dns_token ?? '').trim() : rawDedicated;
  }
  if (hasExplicitCfToken) {
    const rawMain = String(data.cloudflare_token ?? '').trim();
    effectiveSettings.cloudflare_token = isSecretMaskSentinel(rawMain) ? String(sys?.cloudflare_token ?? '').trim() : rawMain;
  }

  let tokenOverride = String(data?.token ?? '').trim();
  if (isSecretMaskSentinel(tokenOverride)) {
    tokenOverride = '';
  }
  // Backward compatibility: callers passing only cloudflare_token (without cf_dns_reuse_cf_token/cf_dns_token)
  // intend to test that token directly.
  if (!tokenOverride && hasExplicitCfToken && !hasExplicitReuse && !hasExplicitDedicated) {
    tokenOverride = effectiveSettings.cloudflare_token;
  }

  const result = await testCloudflareDdnsConnection(effectiveSettings, {
    tokenOverride,
    zoneIdOverride: data?.zone_id ?? data?.cf_dns_zone_id ?? ''
  });
  if (!result.ok) {
    return createBadRequestResponse(result.message || result.error || 'cloudflareDnsTestFailed');
  }
  return createSuccessResponse({
    success: true,
    zones: result.zones
  });
}

async function handleTurnstileAutoSetupAction({ request, env, sys, data }) {
  let fallbackHost = '';
  try {
    fallbackHost = new URL(request.url).hostname;
  } catch (_) {
    fallbackHost = '';
  }

  const accountId = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id') && String(data.cloudflare_account_id ?? '').trim()
    ? String(data.cloudflare_account_id).trim()
    : (sys?.cloudflare_account_id || '');
  const rawToken = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_token')
    ? data.cloudflare_token
    : (sys?.cloudflare_token || '');
  const token = isSecretMaskSentinel(rawToken) ? (sys?.cloudflare_token || '') : String(rawToken || '').trim();

  let domainsInput = data?.domains ?? data?.domain ?? '';
  if (data?.includeVisitorHosts === true) {
    const explicitList = Array.isArray(domainsInput)
      ? domainsInput
      : String(domainsInput || '').split(/[\s,;]+/).filter(Boolean);
    const visitorHosts = parseVisitorOnlyHosts(sys?.visitor_only_hosts);
    const combined = [];
    const seen = new Set();
    for (const host of [...(explicitList.length ? explicitList : (fallbackHost ? [fallbackHost] : [])), ...visitorHosts]) {
      const clean = String(host || '').trim().toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        combined.push(clean);
      }
    }
    domainsInput = combined;
  }

  const result = await autoSetupCloudflareTurnstile({
    accountId,
    token,
    domains: domainsInput,
    fallbackHost,
    existingSitekey: sys?.turnstile_site_key || '',
    name: data?.name ?? '',
    mode: data?.mode ?? 'managed'
  });

  if (!result.ok) {
    // Always return HTTP 400 (never 401/403) for upstream Cloudflare API credential/permission errors
    // so frontend http.js does not misinterpret them as local admin JWT expiry or local Turnstile challenge.
    const httpStatus = (result.status === 401 || result.status === 403 || !result.status) ? 400 : result.status;
    return new Response(JSON.stringify({
      success: false,
      error: result.error || 'turnstileAutoSetupFailed',
      code: result.code || result.error || 'turnstile_auto_setup_failed',
      ...(result.unsupportedByAccountToken ? { unsupportedByAccountToken: true } : {}),
      upstream_status: result.status || 400,
      message: result.message || result.error || 'Turnstile auto setup failed'
    }), {
      status: httpStatus,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const requestedScope = data?.scope === 'global'
    ? 'global'
    : (data?.scope === 'login' ? 'login' : (sys?.turnstile_enabled === 'true' ? 'global' : 'login'));
  const wantPersist = data?.persist === true;
  let managedWidget = null;

  if (wantPersist && env?.DB) {
    const prevManaged = parseStoredJsonObject(sys?.turnstile_managed_widget);
    managedWidget = {
      sitekey: result.sitekey,
      name: result.widget?.name || '',
      managedByCfsmx: result.action === 'created' || Boolean(prevManaged?.sitekey === result.sitekey && prevManaged?.managedByCfsmx),
      action: result.action,
      domains: Array.isArray(result.widget?.domains) ? result.widget.domains : [],
      updatedAt: new Date().toISOString()
    };
    const updates = {
      turnstile_site_key: result.sitekey,
      turnstile_secret_key: result.secret,
      turnstile_enabled: requestedScope === 'global' ? 'true' : 'false',
      turnstile_login_enabled: 'true',
      turnstile_managed_widget: JSON.stringify(managedWidget)
    };
    await saveSiteOptions(env.DB, updates);
    if (sys && typeof sys === 'object') {
      Object.assign(sys, updates);
    }
  }

  return createSuccessResponse({
    success: true,
    persisted: wantPersist,
    action: result.action,
    sitekey: result.sitekey,
    secretMasked: maskSecretPreview(result.secret),
    domains: Array.isArray(result.widget?.domains) ? result.widget.domains : [],
    widgetName: result.widget?.name || '',
    scope: requestedScope,
    widget: result.widget,
    ...(managedWidget ? { managedWidget } : {})
  }, { 'Cache-Control': 'private, no-store' });
}

async function handleTurnstileInspectWidgetAction({ request, env, sys, data }) {
  let freshSys = sys || {};
  if (env?.DB) {
    try {
      freshSys = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
    } catch {
      freshSys = sys || {};
    }
  }
  const sitekey = String(freshSys?.turnstile_site_key || '').trim();
  const localMeta = parseStoredJsonObject(freshSys?.turnstile_managed_widget);
  if (!sitekey) {
    return createSuccessResponse({
      success: true,
      configured: false,
      sitekey: '',
      widgetName: '',
      managedByCfsmx: false,
      domains: [],
      otherDomains: [],
      remoteChecked: false,
      remoteExists: false
    });
  }

  let currentHost = '';
  try {
    currentHost = new URL(request.url).hostname.toLowerCase().replace(/\.$/, '');
  } catch (_) {
    currentHost = '';
  }
  const knownSiteHosts = new Set([currentHost, ...parseVisitorOnlyHosts(freshSys?.visitor_only_hosts)].filter(Boolean));

  const accountId = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id') && String(data.cloudflare_account_id ?? '').trim()
    ? String(data.cloudflare_account_id).trim()
    : String(freshSys?.cloudflare_account_id || '').trim();
  const rawToken = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_token')
    ? data.cloudflare_token
    : (freshSys?.cloudflare_token || '');
  const token = isSecretMaskSentinel(rawToken) ? String(freshSys?.cloudflare_token || '').trim() : String(rawToken || '').trim();

  let domains = Array.isArray(localMeta?.domains) ? localMeta.domains : [];
  let widgetName = String(localMeta?.name || '');
  let remoteChecked = false;
  let remoteExists = null;
  let remoteError = '';

  if (accountId && token) {
    const inspected = await inspectCloudflareTurnstileWidget({ accountId, token, sitekey });
    if (inspected.ok) {
      remoteChecked = true;
      remoteExists = Boolean(inspected.exists);
      if (inspected.exists) {
        domains = inspected.domains;
        widgetName = inspected.name || widgetName;
      }
    } else {
      remoteError = inspected.message || inspected.error || '无法查询远端 Turnstile Widget';
    }
  }

  const normalizedDomains = domains.map(d => String(d || '').trim().toLowerCase()).filter(Boolean);
  const otherDomains = normalizedDomains.filter(d => !knownSiteHosts.has(d));

  return createSuccessResponse({
    success: true,
    configured: true,
    sitekey,
    widgetName,
    managedByCfsmx: Boolean(localMeta?.sitekey === sitekey && localMeta?.managedByCfsmx),
    domains: normalizedDomains,
    otherDomains,
    remoteChecked,
    remoteExists,
    ...(remoteError ? { remoteError } : {})
  }, { 'Cache-Control': 'private, no-store' });
}

async function handleTurnstileDisableAndDeleteAction({ env, sys, data, principal }) {
  let freshSys = sys || {};
  if (env?.DB) {
    try {
      freshSys = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
    } catch {
      freshSys = sys || {};
    }
  }
  const sitekey = String(freshSys?.turnstile_site_key || '').trim();
  const forceLocalOnly = data?.forceLocalOnly === true;
  const accountId = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id') && String(data.cloudflare_account_id ?? '').trim()
    ? String(data.cloudflare_account_id).trim()
    : String(freshSys?.cloudflare_account_id || '').trim();
  const rawToken = data && Object.prototype.hasOwnProperty.call(data, 'cloudflare_token')
    ? data.cloudflare_token
    : (freshSys?.cloudflare_token || '');
  const token = isSecretMaskSentinel(rawToken) ? String(freshSys?.cloudflare_token || '').trim() : String(rawToken || '').trim();

  let remoteDeleted = false;
  let remoteNotFound = false;

  if (sitekey && !forceLocalOnly) {
    const delRes = await deleteCloudflareTurnstileWidget({ accountId, token, sitekey });
    if (!delRes.ok) {
      return createSuccessResponse({
        success: false,
        remoteDeleteFailed: true,
        canForceLocalOnly: true,
        code: delRes.code || 'turnstile_remote_delete_failed',
        error: delRes.message || delRes.error || '远端 Turnstile Widget 删除失败',
        message: delRes.message || delRes.error || '远端 Turnstile Widget 删除失败'
      }, { 'Cache-Control': 'private, no-store' });
    }
    remoteDeleted = Boolean(delRes.deleted);
    remoteNotFound = Boolean(delRes.notFound);
  }

  const clearUpdates = {
    turnstile_site_key: '',
    turnstile_secret_key: '',
    turnstile_managed_widget: '',
    turnstile_enabled: 'false',
    turnstile_login_enabled: 'false'
  };
  if (env?.DB) {
    await saveSiteOptions(env.DB, clearUpdates);
    if (sys && typeof sys === 'object') {
      Object.assign(sys, clearUpdates);
    }
    await recordAuditLog(env.DB, {
      actorType: principal?.kind || 'admin_session',
      actorId: principal?.id || 'admin',
      actorName: principal?.name || 'admin',
      ip: principal?.ip || '',
      action: 'turnstile_disable_and_delete',
      targetType: 'security',
      targetId: 'global',
      summary: [
        'disabled',
        sitekey ? (forceLocalOnly ? 'force_local_only' : (remoteNotFound ? 'remote_404' : 'remote_deleted')) : 'no_sitekey'
      ].join(' ')
    });
  }

  return createSuccessResponse({
    success: true,
    disabled: true,
    remoteDeleted,
    remoteNotFound,
    forcedLocalOnly: Boolean(forceLocalOnly && sitekey)
  }, { 'Cache-Control': 'private, no-store' });
}

const INSTALL_CMD_TRANS_FALLBACK = Object.freeze({
  nonRootInstallRunStep: 'Install and start user service as cfsm',
  dedicatedUserSystemdRequired: 'Dedicated user mode requires systemd, loginctl, useradd, and runuser',
  nonRootInstallSudoRequired: 'Root or sudo privileges are required',
  dedicatedUserUninstallUnsupported: 'runuser is required to uninstall dedicated cfsm user service',
  nonRootUninstallUserMissing: 'Dedicated user cfsm does not exist'
});

async function handleGetAgentInstallCommandAction({ request, env, sys, data }) {
  const rawMode = String(data?.mode || (data?.serverId || data?.server_id ? 'server' : 'auto')).trim().toLowerCase();
  const mode = (rawMode === 'auto_discovery' || rawMode === 'auto')
    ? 'auto'
    : ((rawMode === 'install' || rawMode === 'server') ? 'server' : '');
  if (!mode) {
    return createBadRequestResponse('invalidCommandMode');
  }

  const os = String(data?.os || data?.targetOs || data?.target_os || 'linux').trim().toLowerCase();
  if (!['linux', 'windows', 'docker', 'mac'].includes(os)) {
    return createBadRequestResponse('invalidTargetOs');
  }

  const installMode = String(data?.installMode || data?.install_mode || 'current-user').trim();
  if (!['current-user', 'cfsm-user'].includes(installMode)) {
    return createBadRequestResponse('invalidInstallMode');
  }

  const instanceName = String(data?.instanceName ?? data?.instance ?? '').trim();
  if (os !== 'docker' && instanceName && hasInvalidInstanceChars(instanceName)) {
    return createBadRequestResponse('invalidInstanceName');
  }

  let panelOrigin = String(data?.panelOrigin || data?.host || '').trim().replace(/\/+$/, '');
  if (panelOrigin) {
    try {
      const parsed = new URL(panelOrigin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return createBadRequestResponse('invalidPanelOrigin');
      }
      panelOrigin = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch (_) {
      return createBadRequestResponse('invalidPanelOrigin');
    }
  } else {
    panelOrigin = new URL(request.url).origin;
  }

  const freshSys = env?.DB ? await loadSiteSettings(env.DB) : (sys || {});
  const reportUrl = buildReportUrl(panelOrigin, freshSys);
  const ua = freshSys?.ua && freshSys.ua !== 'cfsm' ? freshSys.ua : '';
  const useProxy = data?.useProxy !== false;
  const ghProxy = (os === 'docker' || !useProxy)
    ? ''
    : String(data?.proxyUrl ?? data?.ghProxy ?? data?.gh_proxy ?? '').trim();
  const mirror = (os === 'docker' || ghProxy)
    ? ''
    : String(data?.mirror ?? data?.mirrorUrl ?? '').trim();
  const channel = String(data?.channel ?? '').trim().toLowerCase() === 'beta' ? 'beta' : '';
  const pingSource = os === 'docker'
    ? ''
    : String(data?.probeSource ?? data?.pingSource ?? data?.ping_source ?? '').trim();
  const version = String(data?.version ?? '').trim();
  const uninstall = data?.uninstall === true;
  const uninstallAll = data?.uninstallAll === true || data?.all === true;
  const reveal = data?.reveal === true;

  if (uninstall) {
    const command = buildUninstallCommand({
      host: panelOrigin,
      targetOs: os === 'docker' ? 'linux' : os,
      version: 'go',
      ghProxy,
      installMode,
      instance: os === 'docker' ? '' : instanceName,
      all: uninstallAll,
      trans: INSTALL_CMD_TRANS_FALLBACK
    });
    return createSuccessResponse({
      success: true,
      mode,
      os,
      uninstall: true,
      masked: false,
      reportUrl,
      command
    }, { 'Cache-Control': 'private, no-store' });
  }

  const rawSecret = String(env?.API_SECRET || '').trim();
  if (reveal && !rawSecret) {
    return createBadRequestResponse('missingApiSecret');
  }
  const secretForCommand = reveal
    ? rawSecret
    : (maskSecretPreview(rawSecret) || '<API_SECRET>');

  if (mode === 'auto') {
    const command = buildAutoDiscoveryInstallCommand({
      host: panelOrigin,
      reportUrl,
      targetOs: os === 'docker' ? 'linux' : os,
      installMode,
      ghProxy,
      mirror,
      channel,
      name: String(data?.name || '').trim(),
      instance: os === 'docker' ? '' : instanceName,
      version,
      autoUpdate: Boolean(data?.autoUpdate ?? data?.auto_update),
      secret: secretForCommand,
      ua,
      trans: INSTALL_CMD_TRANS_FALLBACK
    });
    return createSuccessResponse({
      success: true,
      mode: 'auto',
      os,
      masked: !reveal,
      reportUrl,
      command
    }, { 'Cache-Control': 'private, no-store' });
  }

  const serverId = String(data?.serverId ?? data?.server_id ?? '').trim();
  if (!isValidUUID(serverId)) {
    return createBadRequestResponse('invalidServerId');
  }
  const server = await getServerDetail(env.DB, serverId, true);
  if (!server) {
    return createNotFoundResponse('serverNotFound');
  }

  const autoUpdate = data?.autoUpdate !== undefined || data?.auto_update !== undefined
    ? Boolean(data?.autoUpdate ?? data?.auto_update)
    : (server.auto_update === '1' || server.auto_update === 1);

  const command = buildCustomInstallCommand({
    host: panelOrigin,
    reportUrl,
    targetOs: os,
    installMode,
    ghProxy,
    mirror,
    channel,
    version,
    instance: os === 'docker' ? '' : instanceName,
    pingSource,
    autoUpdate,
    serverId,
    secret: secretForCommand,
    ua,
    trans: INSTALL_CMD_TRANS_FALLBACK
  });

  return createSuccessResponse({
    success: true,
    mode: 'server',
    serverId,
    os,
    masked: !reveal,
    reportUrl,
    command
  }, { 'Cache-Control': 'private, no-store' });
}

async function handleSaveAdminThemeAction({ env, data }) {
  const rawValue = data?.admin_theme ?? data?.settings?.admin_theme;
  const validated = validateAdminTheme(rawValue);
  if (validated === null) {
    return createBadRequestResponse('invalidAdminTheme');
  }
  await saveAppearanceOptions(env.DB, { admin_theme: validated });
  return createSuccessResponse({
    success: true,
    admin_theme: validated,
    message: 'themeApplied'
  });
}

const FULL_SCOPE_TURNSTILE_ACTIONS = new Set([
  'turnstile_inspect_widget',
  'turnstile_disable_and_delete'
]);

const AUTHENTICATED_ADMIN_ACTION_HANDLERS = {
  passkey_list: handlePasskeyAction,
  passkey_register_options: handlePasskeyAction,
  passkey_register_verify: handlePasskeyAction,
  passkey_delete: handlePasskeyAction,
  api_token_list: handleApiTokenAdminAction,
  api_token_create: handleApiTokenAdminAction,
  api_token_delete: handleApiTokenAdminAction,
  audit_log_list: handleApiTokenAdminAction,
  ddns_list: handleDdnsListAction,
  ddns_save: handleDdnsSaveAction,
  ddns_sync: handleDdnsSyncAction,
  ddns_test: handleDdnsTestAction,
  turnstile_auto_setup: handleTurnstileAutoSetupAction,
  get_agent_install_command: handleGetAgentInstallCommandAction,
  get_settings: handleGetSettingsAction,
  start_theme_preview: handleStartThemePreviewAction,
  save_theme_options: handleSaveThemeOptionsAction,
  save_admin_theme: handleSaveAdminThemeAction,
  list: handleListAction,
  d1_usage: handleD1UsageAction,
  send_test_notification: handleSendTestNotificationAction
};

// 导出时只取与部署无关的站点/外观字段，避免把凭据和环境绑定配置写进备份文件。
function pickExportableSettings(siteSettings = {}, appearanceSettings = {}) {
  const site = {};
  for (const field of IMPORTABLE_SITE_FIELDS) {
    if (siteSettings[field] !== undefined) site[field] = siteSettings[field];
  }
  const appearance = {};
  for (const field of IMPORTABLE_APPEARANCE_FIELDS) {
    if (appearanceSettings[field] !== undefined) appearance[field] = appearanceSettings[field];
  }
  return { site, appearance };
}

function pickImportableFields(source, allowedFields) {
  const picked = {};
  const ignoredFields = [];
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { picked, ignoredFields };
  }
  for (const [field, value] of Object.entries(source)) {
    if (allowedFields.includes(field)) picked[field] = value;
    else ignoredFields.push(field);
  }
  return { picked, ignoredFields };
}

// 导入设置时只写白名单字段，并按现有保存流程做归一化，避免旧备份把新站点的凭据、
// Turnstile、UA、告警规则等环境相关配置一起覆盖掉。
async function applyImportedSettings({ env, sys, settings, includeCustomCode }) {
  const siteSource = settings && typeof settings === 'object' ? settings.site : null;
  const appearanceSource = settings && typeof settings === 'object' ? settings.appearance : null;
  const site = pickImportableFields(siteSource, IMPORTABLE_SITE_FIELDS);
  const appearance = pickImportableFields(appearanceSource, IMPORTABLE_APPEARANCE_FIELDS);

  appearance.ignoredFields.push(...filterImportedAppearance(appearance.picked, includeCustomCode));

  // 主题配置必须是对象，否则整份外观设置会写坏，直接丢弃该字段。
  if (appearance.picked.theme_options !== undefined && !isValidThemeOptions(appearance.picked.theme_options)) {
    delete appearance.picked.theme_options;
    appearance.ignoredFields.push('theme_options');
  }

  if (appearance.picked.admin_theme !== undefined) {
    const validatedAdminTheme = validateAdminTheme(appearance.picked.admin_theme);
    if (validatedAdminTheme === null) {
      delete appearance.picked.admin_theme;
      appearance.ignoredFields.push('admin_theme');
    } else {
      appearance.picked.admin_theme = validatedAdminTheme;
    }
  }

  // 主题地址必须是合法的 GitHub tree 地址，非法值直接丢弃，避免写进库里再被前端忽略。
  if ('theme_url' in site.picked) {
    const normalizedThemeUrl = normalizeThemeUrl(site.picked.theme_url);
    if (normalizedThemeUrl === null) {
      delete site.picked.theme_url;
      site.ignoredFields.push('theme_url');
    } else {
      site.picked.theme_url = normalizedThemeUrl;
    }
  }
  if ('guest_hidden_metrics' in site.picked) {
    const validatedGuestHidden = validateGuestHiddenMetrics(site.picked.guest_hidden_metrics);
    if (!validatedGuestHidden.valid) {
      delete site.picked.guest_hidden_metrics;
      site.ignoredFields.push('guest_hidden_metrics');
    } else {
      site.picked.guest_hidden_metrics = validatedGuestHidden.serialized;
    }
  }

  const siteFields = Object.keys(site.picked);
  const appearanceFields = Object.keys(appearance.picked);
  const ignoredFields = [...new Set([...site.ignoredFields, ...appearance.ignoredFields])];

  if (siteFields.length === 0 && appearanceFields.length === 0) {
    return { imported: false, site: 0, appearance: 0, ignoredFields };
  }

  if (siteFields.length > 0) {
    const savedSite = await saveSiteOptions(env.DB, site.picked);
    await syncShieldSettings(env, savedSite, site.picked, sys);
    await syncGuestHiddenPolicy(env, savedSite, sys);
  }
  const savedAppearance = appearanceFields.length > 0
    ? await saveAppearanceOptions(env.DB, appearance.picked)
    : {};
  if (sys) {
    Object.assign(sys, savedAppearance, site.picked);
  }

  return {
    imported: true,
    site: siteFields.length,
    appearance: appearanceFields.length,
    ignoredFields
  };
}

const accessSensitiveSettings = [
  'cloudflare_token', 'cf_dns_token', 'cf_waf_token', 'cf_access_enabled', 'cf_access_emails',
  'cf_access_skip_password', 'cf_access_scope', 'cf_access_team_domain', 'cf_access_aud'
];

function requiresAccessPassword(data, sys) {
  if (SECURITY_ACTIONS.has(data.action)) return isSecurityWrite(data);
  if (['api_token_list', 'passkey_list', 'passkey_login_options', 'passkey_login_verify'].includes(data.action)) return false;
  if (/^(passkey_|api_token_|import|export|restore|delete_admin|rotate_|change_password|clear_history|upgrade_db|turnstile_disable_and_delete)/.test(data.action))
    return true;
  if (data.action !== 'save_settings' || data.dryRun === true) return false;
  const patch = data.settings || {};
  if (['username', 'password', 'jwt_secret'].some(k => Object.hasOwn(patch, k))) return true;
  return accessSensitiveSettings.some(key => {
    if (patch[key] === undefined || isSecretMaskSentinel(patch[key])) return false;
    let value = patch[key];
    try { value = normalizeSecuritySettings({ [key]: value })[key] ?? value; } catch { return true; }
    return typeof value !== 'string' || value !== String(sys[key] ?? '');
  });
}

export async function handleAdminAPI(request, env, sys, loadFullSettings = null, ctx = null) {
  try {
    const data = await readBoundedJson(request);

    if (data.action === 'save_settings' && data.settings) {
      for (const key of accessSensitiveSettings) {
        if (isSecretMaskSentinel(data.settings[key])) delete data.settings[key];
      }
    }
    if (hasAccessSession(request) && requiresAccessPassword(data, sys) &&
        !(await validateCredentials(sys.username || env.API_USER_NAME || 'admin', data.verify_admin_password || '', env, sys)).valid)
      return Response.json({ success: false, error: 'password_verification_required' }, { status: 403 });
    if (SECURITY_ACTIONS.has(data.action)) return await handleSecurityAction(request, env, sys, data, ctx);

    if (FULL_SCOPE_TURNSTILE_ACTIONS.has(data.action)) {
      const principal = await authenticateHarnessRequest(request, env, sys, ctx);
      if (!principal.authenticated || !principal.canMutate) {
        return Response.json({ error: 'full_scope_required' }, { status: principal.authenticated ? 403 : 401 });
      }
      if (data.action === 'turnstile_inspect_widget') {
        return handleTurnstileInspectWidgetAction({ request, env, sys, data, principal });
      }
      return handleTurnstileDisableAndDeleteAction({ request, env, sys, data, principal });
    }

    const publicActionHandler = PUBLIC_ADMIN_ACTION_HANDLERS[data.action];
    if (publicActionHandler) {
      return publicActionHandler({ request, env, sys, data, loadFullSettings, ctx });
    }

    if (!await checkAuth(request, env, sys)) {
      return simpleAuthResponse();
    }

    if (data.action === 'verify') return Response.json({ success: true, authenticated: true });
    const authenticatedActionHandler = AUTHENTICATED_ADMIN_ACTION_HANDLERS[data.action];
    if (authenticatedActionHandler) {
      return authenticatedActionHandler({ request, env, sys, data, loadFullSettings, ctx });
    }

    if (data.action === 'save_settings') {
      const settings = { ...(data.settings || {}) };
      // 所有敏感字段命中掩码哨兵时自动跳过覆写，保留 D1 原值；显式传 "" 才清空。
      for (const secretField of ADMIN_SECRET_FIELDS) {
        if (settings[secretField] !== undefined && isSecretMaskSentinel(settings[secretField])) {
          delete settings[secretField];
        }
      }


      const currentHost = new URL(request.url).hostname;
      await guardStaticBinding(env.DB, settings, sys);
      let report;
      try {
        report = normalizeReportSettings(settings, currentHost);
        Object.assign(settings, normalizeSecuritySettings(settings));
      } catch (e) {
        return createBadRequestResponse(e.message);
      }

      const conflict = alignRoutingPatch(settings, sys, report, currentHost);
      if (conflict) return Response.json({ success: false, error: conflict, code: conflict }, { status: 422 });
      try { validateStaticPatch(settings, sys); } catch (e) { return createBadRequestResponse(e.message); }
      // 游客专用域防自锁死、三域互斥与公开访问前置校验（返回结构化 HTTP 422）
      const effectiveVisitorHostsRaw = settings.visitor_only_hosts !== undefined
        ? settings.visitor_only_hosts
        : (sys?.visitor_only_hosts || '');
      const effectiveReportHost = report.agent_report_host !== undefined
        ? report.agent_report_host
        : (sys?.agent_report_host || '');
      const effectiveWafPanelHosts = settings.cf_waf_panel_hosts !== undefined
        ? settings.cf_waf_panel_hosts
        : (sys?.cf_waf_panel_hosts || '');
      const effectiveIsPublic = settings.is_public !== undefined
        ? normalizeBooleanSetting(settings.is_public, 'true')
        : normalizeBooleanSetting(sys?.is_public, 'true');

      const visitorValidation = validateVisitorHostPolicy({
        visitorHostsRaw: effectiveVisitorHostsRaw,
        currentHost,
        agentReportHost: settings.agent_report_hosts ?? sys?.agent_report_hosts ?? effectiveReportHost,
        wafPanelHostsRaw: effectiveWafPanelHosts,
        isPublic: effectiveIsPublic
      });
      if (!visitorValidation.ok) {
        return new Response(JSON.stringify({
          success: false,
          code: visitorValidation.code,
          error: visitorValidation.code,
          message: visitorValidation.message
        }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (settings.visitor_only_hosts !== undefined) {
        settings.visitor_only_hosts = visitorValidation.value;
      }

      if (!String(sys?.password || '').trim() && !String(settings.password || '')) {
        return createBadRequestResponse('passwordRequired');
      }
      const normalizedThemeUrl = normalizeThemeUrl(settings.theme_url);
      if (normalizedThemeUrl === null) {
        return createBadRequestResponse('invalidThemeUrl');
      }
      if (normalizedThemeUrl && !isLegacyBuiltinEmeraldThemeUrl(normalizedThemeUrl) && !await validateThemeUrlAvailable(normalizedThemeUrl)) {
        return createBadRequestResponse('invalidThemeUrl');
      }

      // 如果 turnstile_enabled 或 turnstile_login_enabled 开启，验证 turnstile_site_key 和 turnstile_secret_key（支持回退 D1 原值）
      if (settings.turnstile_enabled === 'true' || settings.turnstile_enabled === true || settings.turnstile_login_enabled === 'true' || settings.turnstile_login_enabled === true) {
        const effSiteKey = settings.turnstile_site_key !== undefined ? settings.turnstile_site_key : sys?.turnstile_site_key;
        const effSecretKey = settings.turnstile_secret_key !== undefined ? settings.turnstile_secret_key : sys?.turnstile_secret_key;
        if (!effSiteKey || String(effSiteKey).trim().length === 0) {
          return createBadRequestResponse('turnstileSiteKeyRequired');
        }
        if (!effSecretKey || String(effSecretKey).trim().length === 0) {
          return createBadRequestResponse('turnstileSecretKeyRequired');
        }
      }

      // 预处理并校验多渠道通知列表（含掩码原值回填与已启用渠道合法性校验）
      const preparedChannels = prepareNotificationChannelsForSave(settings.notification_channels, sys, {
        validateEnabledOnly: true
      });
      if (!preparedChannels.ok) {
        return createBadRequestResponse(preparedChannels.error);
      }

      // 如果 tg_notify、expire_reminder 或 resource_alert_rules 开启，验证至少存在有效通知目标
      const hasResourceAlertRulesInput = settings.resource_alert_rules !== undefined;
      const tgNotify = settings.tg_notify !== undefined
        ? normalizeTgNotify(settings.tg_notify)
        : normalizeTgNotify(sys?.tg_notify);
      const expireReminder = settings.expire_reminder !== undefined
        ? normalizeExpireReminder(settings.expire_reminder)
        : normalizeExpireReminder(sys?.expire_reminder);
      const currentResourceAlertRules = normalizeResourceAlertRules(sys?.resource_alert_rules);
      const normalizedResourceAlertRules = hasResourceAlertRulesInput
        ? normalizeResourceAlertRules(settings.resource_alert_rules)
        : currentResourceAlertRules;
      const resourceAlertEnabled = normalizedResourceAlertRules.length > 0;
      if (tgNotify !== '0' || expireReminder !== '0' || resourceAlertEnabled) {
        const effectiveChannelsRaw = preparedChannels.provided
          ? preparedChannels.storageValue
          : (sys?.notification_channels || '');
        if (effectiveChannelsRaw) {
          if (!hasNotificationTarget({ ...sys, notification_channels: effectiveChannelsRaw })) {
            return createBadRequestResponse('notificationChannelRequired');
          }
        } else {
          const webhookEnabled = settings.notification_webhook_enabled !== undefined
            ? normalizeBooleanSetting(settings.notification_webhook_enabled) === 'true'
            : normalizeBooleanSetting(sys?.notification_webhook_enabled) === 'true';
          const effectiveWebhookUrl = settings.notification_webhook_url !== undefined
            ? settings.notification_webhook_url
            : sys?.notification_webhook_url;
          const effectiveTgBotToken = settings.tg_bot_token !== undefined
            ? settings.tg_bot_token
            : sys?.tg_bot_token;
          if (webhookEnabled) {
            if (!effectiveWebhookUrl || String(effectiveWebhookUrl).trim().length === 0) {
              return createBadRequestResponse('notificationWebhookUrlRequired');
            }
          } else if (isSmtpNotificationTarget(effectiveTgBotToken)) {
            // SMTP 邮件渠道（smtp:// 前缀）视为有效的内置通知目标，允许通过告警门槛校验
          } else if (!effectiveTgBotToken || String(effectiveTgBotToken).trim().length === 0) {
            return createBadRequestResponse('tgBotTokenRequired');
          }
        }
      }

      const pingNodes = normalizePingNodeFields(settings);
      if (!pingNodes.valid) {
        return createBadRequestResponse('invalidPingNodeFormat');
      }

      // UA 必须在任何写库动作之前校验：否则非法值会留下「外观已保存、站点设置未保存」的半成品状态。
      let normalizedUserAgent = '';
      if (settings.ua !== undefined) {
        const uaResult = validateUserAgent(settings.ua);
        if (!uaResult.valid) {
          return createBadRequestResponse('invalidUserAgent');
        }
        normalizedUserAgent = uaResult.value;
      }

      // App 口令同理：长度或字符不合法时直接拒绝，避免落库后被 normalize 静默清空。
      let normalizedAppPassword = '';
      if (settings.app_password !== undefined) {
        const appPasswordResult = validateAppPassword(settings.app_password);
        if (!appPasswordResult.valid) {
          return createBadRequestResponse('invalidAppPassword');
        }
        normalizedAppPassword = appPasswordResult.value;
      }

      let normalizedGuestHiddenMetrics;
      if (settings.guest_hidden_metrics !== undefined) {
        const guestHiddenResult = validateGuestHiddenMetrics(settings.guest_hidden_metrics);
        if (!guestHiddenResult.valid) {
          throw new ServiceError('invalid_guest_hidden_metrics', 'invalidGuestHiddenMetrics', 422);
        }
        normalizedGuestHiddenMetrics = guestHiddenResult.serialized;
      }

      if (settings.appearance_options !== undefined && (
        settings.appearance_options === null ||
        typeof settings.appearance_options !== 'object' ||
        Array.isArray(settings.appearance_options)
      )) {
        return createBadRequestResponse('invalidThemeOptionsFormat');
      }

      const shouldSaveAppearanceOptions = hasAppearanceInput(settings);
      let savedAppearance = {};
      const appearanceOptions = {};

      if (shouldSaveAppearanceOptions) {
        const nestedAppearanceOptions = settings.appearance_options || {};
        for (const field of APPEARANCE_FIELDS) {
          const value = field === 'theme_options' ? nestedAppearanceOptions.theme_options : settings[field];
          if (value !== undefined) {
            // CSP 字段格式校验：只允许合法来源，逗号分隔
            if (field === 'csp_static' || field === 'csp_api') {
              appearanceOptions[field] = sanitizeCspDomains(value);
            } else if (field === 'csp_frame_ancestors' || field === 'csp_admin_frame_ancestors') {
              appearanceOptions[field] = sanitizeFrameAncestorDomains(value);
            } else if (field === 'preferred_theme') {
              appearanceOptions[field] = normalizePreferredTheme(value);
            } else if (field === 'default_language') {
              appearanceOptions[field] = normalizeDefaultLanguage(value);
            } else if (field === 'admin_theme') {
              const validatedAdminTheme = validateAdminTheme(value);
              if (validatedAdminTheme === null) {
                return createBadRequestResponse('invalidAdminTheme');
              }
              appearanceOptions[field] = validatedAdminTheme;
            } else if (field === 'theme_options') {
              if (!isValidThemeOptions(value)) {
                return createBadRequestResponse('invalidThemeOptionsFormat');
              }
              appearanceOptions[field] = value;
            } else {
              appearanceOptions[field] = value;
            }
          }
        }
        validateAppearanceUrls(appearanceOptions);
      }

      const siteOptions = {};
      for (const field of SITE_FIELDS) {
        if (REPORT_FIELDS.includes(field)) continue;
        if (settings[field] !== undefined) {
          if (field === 'password') {
            if (settings[field] && settings[field].length > 0) {
              siteOptions[field] = await hashPassword(settings[field]);
            }
          } else if (PING_NODE_FIELDS.includes(field)) {
            siteOptions[field] = pingNodes.values[field];
          } else if (field === 'tg_notify') {
            siteOptions[field] = tgNotify;
          } else if (field === 'expire_reminder') {
            siteOptions[field] = expireReminder;
          } else if (field === 'long_history_points') {
            siteOptions[field] = normalizeLongHistoryPoints(settings[field]);
          } else if (field === 'frontend_ws_timeout_minutes') {
            siteOptions[field] = normalizeFrontendWsTimeoutMinutes(settings[field]);
          } else if (field === 'resource_alert_rules') {
            siteOptions[field] = normalizedResourceAlertRules;
          } else if (field === 'wss_report_enabled') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'wss_report_hours') {
            siteOptions[field] = normalizeWssReportHours(settings[field]);
          } else if (field === 'auto_discovery') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'show_three_net_details') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'guest_hidden_metrics') {
            siteOptions[field] = normalizedGuestHiddenMetrics;
          } else if (field === 'notification_channels') {
            siteOptions[field] = preparedChannels.storageValue;
          } else if (field === 'notification_timezone') {
            siteOptions[field] = normalizeNotificationTimezone(settings[field]);
          } else if (field === 'notification_language') {
            siteOptions[field] = normalizeNotificationLanguage(settings[field]);
          } else if (field === 'expire_notification_time') {
            siteOptions[field] = normalizeExpireNotificationTime(settings[field]);
          } else if (field === 'notification_webhook_enabled') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'notification_webhook_method') {
            siteOptions[field] = normalizeNotificationWebhookMethod(settings[field]);
          } else if (field === 'notification_webhook_format') {
            siteOptions[field] = normalizeNotificationWebhookFormat(settings[field]);
          } else if (field === 'notification_webhook_headers') {
            siteOptions[field] = normalizeNotificationWebhookHeaders(settings[field]);
          } else if (field === 'notification_webhook_body') {
            siteOptions[field] = normalizeNotificationWebhookBody(settings[field]);
          } else if (field === 'notification_template') {
            siteOptions[field] = normalizeNotificationTemplate(settings[field]);
          } else if (field === 'cf_dns_enabled') {
            siteOptions[field] = normalizeBooleanSetting(settings[field], 'false');
          } else if (field === 'cf_dns_reuse_cf_token' || field === 'cf_dns_notify') {
            siteOptions[field] = normalizeBooleanSetting(settings[field], 'true');
          } else if (field === 'theme_url') {
            siteOptions[field] = normalizedThemeUrl;
          } else if (field === 'ua') {
            siteOptions[field] = normalizedUserAgent;
          } else if (field === 'app_password') {
            siteOptions[field] = normalizedAppPassword;
          } else {
            siteOptions[field] = settings[field];
          }
        }
      }
      Object.assign(siteOptions, report);
      // 主动修改或清空 cloudflare_token / cloudflare_account_id 时，立即作废旧权限体检缓存防陈旧误放行
      const cfTokenMutated = siteOptions.cloudflare_token !== undefined &&
        String(siteOptions.cloudflare_token).trim() !== String(sys?.cloudflare_token ?? '').trim();
      const cfAccountMutated = siteOptions.cloudflare_account_id !== undefined &&
        String(siteOptions.cloudflare_account_id).trim() !== String(sys?.cloudflare_account_id ?? '').trim();
      if (cfTokenMutated || cfAccountMutated) {
        siteOptions.cf_token_check_cache = '';
      }
      if (data.dryRun === true) return Response.json({ success: true, dryRun: true });
      const savedSite = await saveSiteOptions(env.DB, siteOptions, { currentHost });
      if (shouldSaveAppearanceOptions) savedAppearance = await saveAppearanceOptions(env.DB, appearanceOptions);
      await syncShieldSettings(env, savedSite, siteOptions, sys);
      await syncGuestHiddenPolicy(env, savedSite, sys, ctx);
      // 保存设置后非致命补列：确保 servers 表的告警相关列存在，避免启用月流量阈值后
      // 告警状态因缺列无法持久化而重复发送通知。设置已保存成功，补列失败不回滚、不报错。
      try {
        await addServerColumns(env.DB);
      } catch (e) {
        console.error('[settings-save] 保存设置后补列失败:', e);
      }
      // Keep existing states on rule edits so threshold increases can emit recovery notifications.
      // checkResourceAlerts prunes states for removed rules or servers on the next evaluation.
      if (hasResourceAlertRulesInput && !resourceAlertEnabled) {
        await clearResourceAlertState(env.DB);
      }
      // Active schedule edits also need to reschedule the DO's next hour alarm.
      const scheduleChanged = hasWssScheduleChange(sys, siteOptions);
      Object.assign(sys, savedAppearance, siteOptions);
      if (scheduleChanged) {
        scheduleAgentReportModeChanged(env, ctx);
      }
      return createSuccessResponse({
        success: true,
        message: 'updateSuccess'
      });
    } 
    else if (data.action === 'add') {
      const name = data.name || 'New Server';
      if (!isValidName(name)) {
        return createBadRequestResponse('invalidServerName');
      }
      const networkInterfaces = normalizeNetworkInterfaceField(data.interface);
      if (!networkInterfaces.valid) {
        return createBadRequestResponse('invalidNetworkInterface');
      }
      
      const id = crypto.randomUUID();
      const group = data.server_group || 'Default';
      const region = normalizeServerRegion(data.region);

      try {
        // 分区号与 sort_order 在同一条 INSERT 内分配，避免并发建号算出同一个分区号。
        await insertServerWithPartition(env.DB, {
          id,
          name,
          group,
          region,
          iface: networkInterfaces.value
        });
      } catch (e) {
        return handleServerMutationError(env.DB, e, 'serverAddFailed');
      }
      
      clearServersListCache();
      
      return createSuccessResponse({ 
        success: true, 
        id: id,
        message: 'serverAdded'
      });
    } 
    else if (data.action === 'delete') {
      const { id } = data;
      if (!id || !isValidUUID(id)) {
        return createBadRequestResponse('invalidServerId');
      }
      
      const affected = await deleteServers(env.DB, [id]);
      return createSuccessResponse({
        success: true, affected,
        message: 'serverDeleted'
      });
    } 
    else if (data.action === 'save_order') {
      const { orders } = data;
      if (!orders || !Array.isArray(orders) || orders.length === 0) {
        return createBadRequestResponse('missingSortData');
      }
      
      for (let i = 0; i < orders.length; i++) {
        if (!isValidUUID(orders[i])) {
          return createBadRequestResponse('invalidSortId');
        }
      }

      const changed_count = await saveChangedOrder(env.DB, orders);
      return createSuccessResponse({
        success: true, changed_count,
        message: 'sortOrderSaved'
      });
    }
    else if (data.action === 'edit' || data.action === 'batch_edit') {
      const batch = data.action === 'batch_edit';
      const ids = batch ? (Array.isArray(data.ids) ? [...new Set(data.ids)] : []) : [data.id];
      if (!ids.length || ids.some(id => typeof id !== 'string' || !isValidUUID(id))) {
        return createBadRequestResponse(batch ? 'invalidServerIdInList' : 'invalidServerId');
      }
      const source = batch ? data.patch : data;
      if (!source || typeof source !== 'object' || Array.isArray(source)) return createBadRequestResponse('invalidPatch');
      const patch = { ...source };
      delete patch.action;
      delete patch.id;
      if (batch) {
        delete patch.name;
        if (data.fields !== undefined) {
          if (!Array.isArray(data.fields)) return createBadRequestResponse('invalidPatch');
          const selected = new Set(data.fields);
          for (const key of Object.keys(patch)) if (!selected.has(key)) delete patch[key];
        }
      }
      if (!Object.keys(patch).length) return createBadRequestResponse('emptyPatch');
      try {
        const result = await applyServerPatches(env, ctx, ids, patch, sys, { partial: batch });
        if (!batch && !result.updated_count) return createNotFoundResponse('serverNotFound');
        return createSuccessResponse({
          success: result.failed_count === 0, message: 'serverUpdated', ...result
        });
      } catch (error) {
        if (!(error instanceof ServiceError)) return handleServerMutationError(env.DB, error, 'serverUpdateFailed');
        const messages = {
          invalid_agent_config: error.message,
          invalid_ping_node: 'invalidPingNodeFormat',
          invalid_network_interface: 'invalidNetworkInterface',
          invalid_traffic_correction: 'invalidTrafficCorrection',
          invalid_server_name: 'invalidServerName'
        };
        return createBadRequestResponse(messages[error.code] || error.code);
      }
    }
    else if (data.action === 'batch_delete') {
      const { ids } = data;
      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return createBadRequestResponse('selectServersToDelete');
      }
      
      for (const id of ids) {
        if (!isValidUUID(id)) {
          return createBadRequestResponse('invalidServerIdInList');
        }
      }
      
      const affected = await deleteServers(env.DB, ids);
      return createSuccessResponse({
        success: true, affected,
        message: 'batchDeleted'
      });
    }
    
    else if (data.action === 'export_servers') {
      try {
        // 顺序读取：settings 走缓存，真正的 D1 查询只有一次，没必要并发打同一连接。
        const servers = await env.DB.prepare('SELECT * FROM servers ORDER BY sort_order ASC').all();
        const assetMetaMap = await getAssetMetaMap(env.DB);
        const exportedServers = (servers.results || []).map(srv => {
          const meta = assetMetaMap.get(String(srv.id));
          return meta && !isAssetMetaEmpty(meta) ? { ...srv, asset_meta: meta } : srv;
        });
        const siteSettings = await loadSiteSettings(env.DB);
        const appearanceSettings = await loadAppearanceOptions(env.DB);
        return createSuccessResponse({
          success: true,
          servers: exportedServers,
          settings: pickExportableSettings(siteSettings, appearanceSettings),
          message: 'serversExported'
        });
      } catch (e) {
        console.error('[export_servers] 导出失败:', e);
        return createBadRequestResponse('serversExportFailed');
      }
    }
    else if (data.action === 'import_servers') {
      const { servers: importData, settings: importSettings } = data;
      const hasServers = Array.isArray(importData) && importData.length > 0;
      const hasSettings = Boolean(importSettings) && typeof importSettings === 'object' && !Array.isArray(importSettings);
      // 允许只导入设置（服务器全部重复时也仍然写入设置）
      if (!hasServers && !hasSettings) {
        return createBadRequestResponse('noServersToImport');
      }

      // 导入前先补列：INSERT 显式写入 traffic_alert_percent，缺列会导致每条导入全部跳过
      // 且不自动补列，与单个新增/编辑的行为不一致。此处先确保列存在（非致命，失败仍继续导入）。
      // 只导入设置时完全不碰服务器表。
      if (hasServers) {
        try {
          await addServerColumns(env.DB);
        } catch (e) {
          console.error('[import_servers] 导入前补列失败:', e);
        }
      }

      const existingServers = hasServers
        ? await env.DB.prepare('SELECT id FROM servers').all()
        : { results: [] };
      const existingIds = new Set((existingServers.results || []).map(s => s.id));

      let imported = 0;
      let skipped = 0;
      const skippedIds = [];

      for (const server of hasServers ? importData : []) {
        // 手改过的备份里可能出现 null / 字符串，先挡掉，避免 server.id 直接抛到外层变成 500
        if (!server || typeof server !== 'object' || Array.isArray(server)) {
          skipped++;
          skippedIds.push('(invalid)');
          continue;
        }

        if (!server.id || !isValidUUID(server.id)) {
          skipped++;
          skippedIds.push(server.id || '(invalid)');
          continue;
        }

        if (existingIds.has(server.id)) {
          skipped++;
          skippedIds.push(server.id);
          continue;
        }

        existingIds.add(server.id);

        const billingData = normalizeServerBillingData(server);
        const networkInterfaces = normalizeNetworkInterfaceField(server.interface);
        if (!networkInterfaces.valid) {
          skipped++;
          skippedIds.push(server.id);
          continue;
        }

        const importedOverage = normalizeTrafficOveragePolicy(
          server.traffic_overage_action,
          server.traffic_throttle_kbps
        );
        try {
          const result = await env.DB.prepare(IMPORT_SERVER_SQL).bind(
            Number(server.history_partition_id) || 0,
            server.id,
            server.name || '',
            server.server_group || 'Default',
            normalizeServerRegion(server.region),
            server.tags || '',
            server.note || '',
            billingData.price,
            billingData.billing_cycle,
            billingData.auto_renewal,
            billingData.currency,
            billingData.expire_date,
            server.traffic_limit || '',
            server.traffic_calc_type || 'total',
            networkInterfaces.value,
            server.reset_day ?? 1,
            server.collect_interval ?? 0,
            server.report_interval ?? 60,
            normalizeWssReportInterval(server.wss_report_interval),
            normalizeConnectionMode(server.connection_mode) || 'auto',
            normalizePingMode(server.ping_mode) || 'tcp',
            normalizeBooleanFlag(server.auto_update),
            normalizeImportedPingNodeValue(server.custom_ct),
            normalizeImportedPingNodeValue(server.custom_cu),
            normalizeImportedPingNodeValue(server.custom_cm),
            normalizeImportedPingNodeValue(server.custom_bd),
            normalizeImportedPingNodeValue(server.node_1), normalizeImportedPingNodeValue(server.node_2),
            normalizeImportedPingNodeValue(server.node_3), normalizeImportedPingNodeValue(server.node_4),
            server.rx_correction ?? null,
            server.tx_correction ?? null,
            normalizeBooleanFlag(server.offline_notify_disabled),
            normalizeBooleanFlag(server.is_hidden),
            server.sort_order ?? 0,
            server.timestamp || Date.now(),
            normalizePctOrNull(server.traffic_alert_percent),
            importedOverage.traffic_overage_action,
            importedOverage.traffic_throttle_kbps
          ).run();
          // 分区号被并发占用或 900 个已用满时 SELECT 不返回行，按跳过处理。
          // 只在明确的 0 行写入时跳过，缺少 meta 不能当成失败。
          if (result?.meta?.changes === 0) {
            skipped++;
            skippedIds.push(server.id);
            continue;
          }
          if (server.asset_meta && typeof server.asset_meta === 'object') {
            await upsertAssetMeta(env.DB, server.id, server.asset_meta);
          }
          imported++;
        } catch (e) {
          console.error('[import_servers] 导入失败:', server.id, e);
          skipped++;
          skippedIds.push(server.id);
        }
      }

      if (hasServers) {
        clearServersListCache();
      }

      const settingsResult = await applyImportedSettings({ env, sys, settings: importSettings, includeCustomCode: data.includeCustomCode });
      // 上报开关/时段被覆盖后通知探针切换模式，与保存设置的行为保持一致。
      // 这里用原始输入判断，必须先确认 site 是对象：字符串用 in 会直接抛 TypeError。
      const importedSite = importSettings?.site;
      const reportModeChanged = Boolean(
        importedSite &&
        typeof importedSite === 'object' &&
        !Array.isArray(importedSite) &&
        ('wss_report_enabled' in importedSite || 'wss_report_hours' in importedSite)
      );
      if (settingsResult.imported && reportModeChanged) {
        scheduleAgentReportModeChanged(env, ctx);
      }

      let message = 'noServersImported';
      if (imported > 0) message = 'serversImported';
      else if (settingsResult.imported) message = 'settingsImported';

      return createSuccessResponse({
        success: true,
        imported,
        skipped,
        skippedIds,
        settings: settingsResult,
        message
      });
    }
    
    return createBadRequestResponse('unknownAction');
    
  } catch (e) {
    if (e instanceof ServiceError)
      return Response.json({ success: false, error: e.code, code: e.code, message: e.message }, { status: e.status });
    if (e instanceof AppError) return createErrorResponse(e, false);
    return createErrorResponse(e);
  }
}
