import { parseVisitorOnlyHosts } from '../shared/visitorHost.js';
import { r2Disabled, r2Message } from '../shared/staticVisitor.js';
export const CF_STATIC_R2_CAPABILITY_ORDER = Object.freeze(['r2', 'cache_rules', 'transform_rules']);
export const CF_STATIC_KEYS = Object.freeze({
  r2: 'workers_r2:edit',
  cache_rules: 'cache_settings:edit',
  transform_rules: 'zone_transform_rules:edit',
});
export function inactiveAccess(errors) {
  return errors?.some(e => /not (?:enabled|activated|subscribed)|organization (?:does not exist|not found)|no (?:access )?organization|subscription required/i.test(e.message));
}

async function accountChecks(token, account, opts, panelHost) {
  const [domains, apps, org] = await Promise.all(['workers/domains', 'access/apps', 'access/organizations']
    .map(path => account && token && cfGetJson('/accounts/' + account + '/' + path, token, opts)));
  const list = Array.isArray(domains?.json?.result) ? domains.json.result : [];
  const service = list.find(d => d.hostname === normalizeHostCandidate(panelHost))?.service || 'cf-server-monitor';
  const inactive = [apps, org].some(r => inactiveAccess(r?.cfErrors) || r?.status === 404);
  const capability = (requiredKey, response) => {
    const status = !token ? 'missing_token' : !account ? 'skipped' :
      [401, 403].includes(response.status) ? 'denied' :
      response.ok ? 'ok' : inactiveAccess(response.cfErrors) || response.status === 404 ? 'not_enabled' : 'error';
    return { requiredKey, status, optional: true, ok: status === 'ok', writeVerified: false };
  };
  return {
    caps: {
      workersScripts: capability('workers_scripts:edit', domains),
      access: capability('access:edit', apps),
      accessOrg: { ...capability('access_acct:read', org), message: '自动识别 Zero Trust 团队域名。未授权时可手填 your-team.cloudflareaccess.com，不影响应用管理。' },
    },
    discovery: { discoveredWorkerService: service, attachedWorkerDomains: list.filter(d => d.service === service).map(d => d.hostname),
      zeroTrustActivated: org?.ok || apps?.ok ? true : inactive ? false : null, accessTeamDomain: org?.json?.result?.auth_domain || '' }
  };
}

async function staticChecks(token, account, zone, opts, panelHost) {
  const checks = accountChecks(token, account, opts, panelHost);
  const paths = [
    account && '/accounts/' + account + '/r2/buckets?per_page=1',
    ...['http_request_cache_settings', 'http_request_transform'].map(
      (phase) => zone && '/zones/' + encodeURIComponent(zone) + '/rulesets/phases/' + phase + '/entrypoint',
    ),
  ];
  const entries = await Promise.all(
    CF_STATIC_R2_CAPABILITY_ORDER.map(async (name, i) => {
      const requiredKey = CF_STATIC_KEYS[name];
      const res = paths[i] && (await cfGetJson(paths[i], token, opts));
      const status = !res
        ? token
          ? 'skipped'
          : 'missing_token'
        : !i && r2Disabled(res.cfErrors)
          ? 'not_enabled'
          : isPermissionDenied(res.status, res.cfErrors)
            ? 'missing'
            : res.ok || (i && res.status === 404)
              ? 'ok'
              : 'error';
      return [
        name,
        {
          requiredKey,
          optional: true,
          ok: status === 'ok',
          status,
          message:
            status === 'not_enabled'
              ? r2Message
              : status === 'ok'
                ? '只读探测通过，未验证写入'
                : '请检查账号、Zone 与权限 ' + requiredKey,
        },
      ];
    }),
  );
  const { caps, discovery } = await checks;
  const optional = { ...Object.fromEntries(entries), ...caps };
  const staticR2MissingKeys = entries.filter(([, v]) => !v.ok).map(([, v]) => v.requiredKey);
  return {
    optional,
    summary: {
      ...discovery,
      staticR2Ready: !staticR2MissingKeys.length,
      staticR2MissingKeys,
      r2NotEnabled: optional.r2.status === 'not_enabled',
    },
  };
}
// Unified Read-Only Cloudflare API Token Multi-Capability Health Check
//
// Probes 6 capability dimensions strictly via read-only requests (zero POST/PUT/DELETE mutations):
//   1. zones          - GET  /zones/{zoneId} or GET /zones?status=active&per_page=50 (also extracts zone.account)
//   1b. accounts      - Optional lightweight fallback GET /accounts?per_page=20 only when /zones is empty & no accountId
//   2. analytics      - GraphQL read-only query (d1AnalyticsAdaptiveGroups limit 1, 1 day)
//   3. dns            - GET  /zones/{targetZoneId}/dns_records?per_page=1
//   4. turnstile      - GET  /accounts/{accountId}/challenges/widgets?per_page=5
//   5. waf            - GET  /zones/{targetZoneId}/rulesets/phases/{custom,ratelimit}/entrypoint
//   6. workers_routes - GET  /zones/{targetZoneId}/workers/routes

import { isSecretMaskSentinel } from '../shared/secretMask.js';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const CF_GRAPHQL_URL = `${CF_API_BASE}/graphql`;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const ZONE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const TOKEN_CHAR_RE = /^[\x21-\x7E]{1,512}$/;
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/;
const DEFAULT_TIMEOUT_MS = 8000;

export const CF_TOKEN_MASK = '***configured***';

export const CF_TOKEN_CAPABILITY_ORDER = Object.freeze([
  'zones',
  'analytics',
  'dns',
  'turnstile',
  'waf',
  'workers_routes'
]);

export const CF_TOKEN_REQUIRED_KEYS = Object.freeze({
  zones: 'zone:read',
  analytics: 'account_analytics:read',
  dns: 'dns:edit',
  turnstile: 'challenge_widgets:edit',
  waf: 'zone_waf:edit',
  workers_routes: 'workers_routes:edit'
});

export function detectCloudflareTokenKind(token) {
  const value = String(token || '').trim();
  if (!value) return 'unknown';
  if (value.startsWith('cfat_')) return 'account';
  if (value.startsWith('cfut_')) return 'user';
  return 'unknown';
}

function formatCfErrorDetail(cfErrors = []) {
  return (Array.isArray(cfErrors) ? cfErrors : [])
    .map(err => [err?.code ? `[${err.code}]` : '', String(err?.message || '').trim()].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('; ');
}

const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));

export function resolveEffectiveCheckToken(savedSettings = {}, overrides = {}) {
  const saved = savedSettings && typeof savedSettings === 'object' ? savedSettings : {};
  const draft = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  if (hasOwn(draft, 'cloudflare_token') && draft.cloudflare_token !== undefined) {
    const raw = String(draft.cloudflare_token ?? '').trim();
    return isSecretMaskSentinel(raw) ? String(saved.cloudflare_token ?? '').trim() : raw;
  }
  return String(saved.cloudflare_token ?? '').trim();
}

function normalizeHostCandidate(raw) {
  let value = String(raw || '').trim().toLowerCase();
  if (!value) return '';
  if (/^https?:\/\//.test(value)) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch (_) {
      return '';
    }
  } else {
    value = value.split('/')[0].split(':')[0];
  }
  value = value.replace(/\.+$/, '');
  if (!value || value.length > 253 || !HOSTNAME_RE.test(value)) return '';
  return value;
}

function collectCandidateHosts(panelHostsRaw, requestHost) {
  const seen = new Set();
  const list = [];
  const push = (raw) => {
    const clean = normalizeHostCandidate(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      list.push(clean);
    }
  };
  for (const part of String(panelHostsRaw || '').split(',')) {
    push(part);
  }
  if (!list.length) push(requestHost);
  return list;
}

function pickTargetZone(zones, candidateHosts) {
  if (!Array.isArray(zones) || zones.length === 0) return null;
  for (const host of candidateHosts) {
    let best = null;
    for (const zone of zones) {
      const zoneName = String(zone?.name || '').trim().toLowerCase().replace(/\.+$/, '');
      if (!zoneName) continue;
      if (host === zoneName || host.endsWith(`.${zoneName}`)) {
        if (!best || zoneName.length > best.name.length) {
          best = zone;
        }
      }
    }
    if (best) return best;
  }
  return null;
}

function collectAccountsFromZones(rawZones = []) {
  const seen = new Set();
  const accounts = [];
  for (const z of Array.isArray(rawZones) ? rawZones : []) {
    const id = String(z?.account?.id || '').trim();
    if (!id || !ACCOUNT_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    accounts.push({
      id,
      name: String(z?.account?.name || id).trim() || id
    });
  }
  return accounts;
}

function isTokenAuthInvalid(status, cfErrors = []) {
  if (status === 401) return true;
  const codes = new Set((Array.isArray(cfErrors) ? cfErrors : []).map(e => Number(e?.code)));
  return codes.has(6003) || codes.has(6111) || codes.has(9103);
}

function isPermissionDenied(status, cfErrors = []) {
  if (status === 401 || status === 403) return true;
  const codes = new Set((Array.isArray(cfErrors) ? cfErrors : []).map(e => Number(e?.code)));
  if (codes.has(10000) || codes.has(9109)) return true;
  const detail = (Array.isArray(cfErrors) ? cfErrors : []).map(e => String(e?.message || '')).join(' ');
  return /authentication|unauthorized|forbidden|not authorized|permission|access denied/i.test(detail);
}

function isZoneNotFound(status, cfErrors = []) {
  if (status === 404) return true;
  const codes = new Set((Array.isArray(cfErrors) ? cfErrors : []).map(e => Number(e?.code)));
  return codes.has(7003) || codes.has(1001);
}

function isEmptyRulesetEntrypoint(status, cfErrors = []) {
  if (status !== 404) return false;
  const codes = new Set((Array.isArray(cfErrors) ? cfErrors : []).map(e => Number(e?.code)));
  if (codes.has(10000) || codes.has(9109)) return false;
  return true;
}

function createSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0) {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

async function cfGetJson(path, token, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchImpl(`${CF_API_BASE}${path}`, {
      method: 'GET',
      redirect: 'manual',
      signal: createSignal(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });
  } catch (_) {
    return { networkError: true, status: 0, json: null, cfErrors: [] };
  }
  const json = await response.json().catch(() => null);
  const cfErrors = Array.isArray(json?.errors) ? json.errors : [];
  return {
    networkError: false,
    status: response.status,
    ok: response.ok && json?.success !== false && Boolean(json),
    json,
    cfErrors
  };
}

async function probeAccountsFallback(token, opts) {
  const res = await cfGetJson('/accounts?per_page=20', token, opts);
  if (!res.ok) {
    return { accounts: [], authInvalid: isTokenAuthInvalid(res.status, res.cfErrors) };
  }
  const rawList = Array.isArray(res.json?.result) ? res.json.result : [];
  const seen = new Set();
  const accounts = [];
  for (const item of rawList) {
    const id = String(item?.id || '').trim();
    if (!id || !ACCOUNT_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    accounts.push({
      id,
      name: String(item?.name || id).trim() || id
    });
  }
  return { accounts, authInvalid: false };
}

// 先查完整主机，再逐级查父区。额外列举用于账户发现、游客区覆盖和无精确结果的回退。
async function activeZones(token, hosts, opts) {
  const zones = new Map();
  let budget = 16;
  const incomplete = { ok: false, status: 0, cfErrors: [], incomplete: true };
  async function collect(name) {
    const path = '/zones?' + (name ? 'name=' + encodeURIComponent(name) + '&' : '') + 'status=active&per_page=50';
    for (let page = 1; page <= 10 && budget-- > 0; page++) {
      const res = await cfGetJson(path + (page > 1 ? '&page=' + page : ''), token, opts);
      if (!res.ok) return res;
      const { result, result_info: info } = res.json;
      if (!Array.isArray(result) || (info?.page && info.page !== page)) return incomplete;
      for (const zone of result) if (zone?.id && (!zone.status || zone.status === 'active')) zones.set(zone.id, zone);
      if (info?.total_pages != null ? page >= info.total_pages : result.length < 50) return null;
    }
    return incomplete;
  }
  const labels = hosts[0]?.split('.') || [];
  while (labels.length >= 2) {
    const name = labels.join('.');
    const failure = await collect(name);
    if (failure) return failure;
    if ([...zones.values()].some(z => z.name === name)) break;
    labels.shift();
  }
  if (opts.listAll || !pickTargetZone([...zones.values()], hosts)) {
    const failure = await collect('');
    if (failure) return failure;
  }
  return { ok: true, json: { result: [...zones.values()] } };
}

async function probeZones(token, explicitZoneId, candidateHosts, opts) {
  if (explicitZoneId) {
    if (!ZONE_ID_RE.test(explicitZoneId)) {
      return {
        targetZone: null,
        zones: [],
        discoveredAccounts: [],
        rawZonesEmpty: false,
        authInvalid: false,
        capability: {
          status: 'invalid_zone',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: 'Zone ID 格式无效'
        }
      };
    }

    const res = await cfGetJson(`/zones/${encodeURIComponent(explicitZoneId)}`, token, opts);
    if (res.networkError) {
      return {
        targetZone: null,
        zones: [],
        discoveredAccounts: [],
        rawZonesEmpty: false,
        authInvalid: false,
        capability: {
          status: 'error',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: 'Cloudflare Zone 接口请求超时或网络异常'
        }
      };
    }
    if (res.ok && res.json?.result?.id) {
      const zone = {
        id: String(res.json.result.id),
        name: String(res.json.result.name || explicitZoneId)
      };
      const discoveredAccounts = collectAccountsFromZones([res.json.result]);
      return {
        targetZone: zone,
        zones: [zone],
        discoveredAccounts,
        rawZonesEmpty: false,
        authInvalid: false,
        capability: {
          status: 'ok',
          ok: true,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: ''
        }
      };
    }
    if (isPermissionDenied(res.status, res.cfErrors)) {
      return {
        targetZone: null,
        zones: [],
        discoveredAccounts: [],
        rawZonesEmpty: false,
        authInvalid: isTokenAuthInvalid(res.status, res.cfErrors),
        capability: {
          status: 'denied',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: 'Token 无效或缺少 Zone:Read 权限'
        }
      };
    }
    if (isZoneNotFound(res.status, res.cfErrors)) {
      return {
        targetZone: null,
        zones: [],
        discoveredAccounts: [],
        rawZonesEmpty: false,
        authInvalid: false,
        capability: {
          status: 'invalid_zone',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: '未找到指定 Zone，请核对 Zone ID'
        }
      };
    }
    return {
      targetZone: null,
      zones: [],
      discoveredAccounts: [],
      rawZonesEmpty: false,
      authInvalid: false,
      capability: {
        status: 'error',
        ok: false,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
        message: `Cloudflare Zone 检测失败（HTTP ${res.status}）`
      }
    };
  }

  const res = await activeZones(token, candidateHosts, opts);
  if (res.incomplete) return {
    targetZone: null, zones: [], discoveredAccounts: [], rawZonesEmpty: false, authInvalid: false,
    capability: { status: 'error', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.zones, message: 'Zone 列表不完整，请指定 Zone ID' }
  };
  if (res.networkError) {
    return {
      targetZone: null,
      zones: [],
      discoveredAccounts: [],
      rawZonesEmpty: false,
      authInvalid: false,
      capability: {
        status: 'error',
        ok: false,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
        message: 'Cloudflare Zone 接口请求超时或网络异常'
      }
    };
  }
  if (res.ok) {
    const rawList = Array.isArray(res.json?.result) ? res.json.result : [];
    const discoveredAccounts = collectAccountsFromZones(rawList);
    const zones = rawList
      .filter(z => z && z.id && z.name)
      .map(z => ({ id: String(z.id), name: String(z.name) }));
    if (zones.length === 0) {
      return {
        targetZone: null,
        zones: [],
        discoveredAccounts,
        rawZonesEmpty: true,
        authInvalid: false,
        capability: {
          status: 'denied',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: '未找到可访问的活跃 Zone，请确认已授予 Zone:Read 权限与目标 Zone 范围'
        }
      };
    }
    const targetZone = pickTargetZone(zones, candidateHosts);
    if (!targetZone) return {
      targetZone: null, zones, discoveredAccounts, rawZonesEmpty: false, authInvalid: false,
      capability: { status: 'invalid_zone', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.zones, message: '未找到目标主机所属的活跃 Zone' }
    };
    return {
      targetZone,
      zones,
      discoveredAccounts,
      rawZonesEmpty: false,
      authInvalid: false,
      capability: {
        status: 'ok',
        ok: true,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
        message: ''
      }
    };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return {
      targetZone: null,
      zones: [],
      discoveredAccounts: [],
      rawZonesEmpty: false,
      authInvalid: isTokenAuthInvalid(res.status, res.cfErrors),
      capability: {
        status: 'denied',
        ok: false,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
        message: 'Token 无效或缺少 Zone:Read 权限'
      }
    };
  }
  return {
    targetZone: null,
    zones: [],
    discoveredAccounts: [],
    rawZonesEmpty: false,
    authInvalid: false,
    capability: {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
      message: `Cloudflare Zone 检测失败（HTTP ${res.status}）`
    }
  };
}

async function probeAnalytics(token, accountId, accountIdValid, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now() } = {}) {
  if (!accountIdValid) {
    return {
      status: 'missing_account_id',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: accountId ? 'Cloudflare Account ID 须为 32 位十六进制字符' : '未配置 Cloudflare Account ID'
    };
  }

  const todayDate = new Date(Number(now) || Date.now()).toISOString().slice(0, 10);
  const query = `query CfTokenCheckAnalytics($accountTag: string!, $date: Date!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        d1AnalyticsAdaptiveGroups(
          limit: 1
          filter: { date_geq: $date, date_leq: $date }
        ) {
          sum { rowsRead }
        }
      }
    }
  }`;

  let response;
  try {
    response = await fetchImpl(CF_GRAPHQL_URL, {
      method: 'POST',
      redirect: 'manual',
      signal: createSignal(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query,
        variables: { accountTag: accountId, date: todayDate }
      })
    });
  } catch (_) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: 'Cloudflare Analytics 接口请求超时或网络异常'
    };
  }

  const json = await response.json().catch(() => null);
  const errors = Array.isArray(json?.errors) ? json.errors : [];

  if (response.status === 401 || response.status === 403) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      _authInvalid: response.status === 401,
      message: 'Token 无效或缺少 Account Analytics:Read 权限'
    };
  }

  if (errors.length > 0) {
    const isAuthErr = errors.some(err => {
      const code = String(err?.extensions?.code || '').toLowerCase();
      const msg = String(err?.message || '');
      return code === 'authz' || code === 'authn' ||
        /not authorized|unauthorized|forbidden|permission|authentication|access denied|does not have permission/i.test(msg);
    });
    if (isAuthErr) {
      return {
        status: 'denied',
        ok: false,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
        message: '缺少 Account Analytics:Read 权限或 Account ID 不匹配'
      };
    }
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: 'Cloudflare Analytics 查询失败'
    };
  }

  if (!response.ok || !json?.data) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: `Cloudflare Analytics 请求失败（HTTP ${response.status}）`
    };
  }

  const accounts = json?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length === 0) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: '当前 Token 无权访问该 Account ID 的分析数据'
    };
  }

  const groups = accounts[0]?.d1AnalyticsAdaptiveGroups;
  if (groups === null) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: '缺少 Account Analytics:Read 权限'
    };
  }

  if (!Array.isArray(groups)) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
      message: 'Cloudflare Analytics 响应格式异常'
    };
  }

  return {
    status: 'ok',
    ok: true,
    requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics,
    message: ''
  };
}

async function probeTurnstile(token, accountId, accountIdValid, tokenKind, opts) {
  if (!accountIdValid) {
    return {
      status: 'missing_account_id',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
      ...(tokenKind === 'account' ? { unsupportedByAccountToken: true } : {}),
      message: accountId ? 'Cloudflare Account ID 须为 32 位十六进制字符' : '未配置 Cloudflare Account ID'
    };
  }

  // Cloudflare OpenAPI requires per_page >= 5 for /accounts/{account_id}/challenges/widgets
  const res = await cfGetJson(
    `/accounts/${encodeURIComponent(accountId)}/challenges/widgets?per_page=5`,
    token,
    opts
  );
  if (res.networkError) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
      message: 'Cloudflare Turnstile 接口请求超时或网络异常'
    };
  }
  if (res.ok) {
    return {
      status: 'ok',
      ok: true,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
      message: ''
    };
  }
  const detail = formatCfErrorDetail(res.cfErrors);
  const accountTokenRejected = tokenKind === 'account' && (
    isPermissionDenied(res.status, res.cfErrors) ||
    (res.status === 400 && /account|token|permission|not supported|unauthorized|forbidden/i.test(detail))
  );
  if (accountTokenRejected) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
      unsupportedByAccountToken: true,
      _authInvalid: isTokenAuthInvalid(res.status, res.cfErrors),
      message: '检测到账号级 Token（cfat_），Cloudflare 官方暂不支持账号级 Token 管理 Turnstile，请改用用户级 Token（My Profile → API Tokens）'
    };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
      _authInvalid: isTokenAuthInvalid(res.status, res.cfErrors),
      message: '缺少 Account Turnstile 权限（Account → Turnstile → Edit）'
    };
  }
  return {
    status: 'error',
    ok: false,
    requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
    httpStatus: res.status,
    ...(tokenKind === 'account' ? { unsupportedByAccountToken: true } : {}),
    message: detail
      ? `Cloudflare Turnstile 检测失败（HTTP ${res.status}：${detail}）`
      : `Cloudflare Turnstile 检测失败（HTTP ${res.status}）`
  };
}

async function probeDns(token, targetZoneId, opts) {
  if (!targetZoneId) {
    return {
      status: 'blocked_by_zone',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.dns,
      writeVerified: false,
      writeNote: true,
      message: '需先通过 Zone Read 定位目标 Zone'
    };
  }

  const res = await cfGetJson(
    `/zones/${encodeURIComponent(targetZoneId)}/dns_records?per_page=1`,
    token,
    opts
  );
  if (res.networkError) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.dns,
      writeVerified: false,
      writeNote: true,
      message: 'Cloudflare DNS 接口请求超时或网络异常'
    };
  }
  if (res.ok) {
    return {
      status: 'ok',
      ok: true,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.dns,
      writeVerified: false,
      writeNote: true,
      message: '已实测读权限；写入权限在首次同步时由 Cloudflare 校验'
    };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.dns,
      writeVerified: false,
      writeNote: true,
      message: '缺少 Zone DNS 权限（dns:edit）'
    };
  }
  return {
    status: 'error',
    ok: false,
    requiredKey: CF_TOKEN_REQUIRED_KEYS.dns,
    writeVerified: false,
    writeNote: true,
    message: `Cloudflare DNS 检测失败（HTTP ${res.status}）`
  };
}

async function probeRulesetPhase(token, targetZoneId, phase, opts) {
  const res = await cfGetJson(
    `/zones/${encodeURIComponent(targetZoneId)}/rulesets/phases/${phase}/entrypoint`,
    token,
    opts
  );
  if (res.networkError) {
    return { status: 'error', rules: [], message: 'Cloudflare WAF 接口请求超时或网络异常' };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return { status: 'denied', rules: [], message: '缺少 Zone WAF 权限（zone_waf:edit）' };
  }
  if (isEmptyRulesetEntrypoint(res.status, res.cfErrors)) {
    return { status: 'ok', rules: [], message: '' };
  }
  if (res.ok) {
    const result = res.json?.result;
    const rules = Array.isArray(result?.rules) ? result.rules : [];
    return { status: 'ok', rules, message: '' };
  }
  return { status: 'error', rules: [], message: `Cloudflare WAF 检测失败（HTTP ${res.status}）` };
}

async function probeWaf(token, targetZoneId, opts) {
  if (!targetZoneId) {
    return {
      status: 'blocked_by_zone',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.waf,
      preservedCustomCount: 0,
      rateLimitOccupiedByOther: false,
      message: '需先通过 Zone Read 定位目标 Zone'
    };
  }

  const [customPhase, ratePhase] = await Promise.all([
    probeRulesetPhase(token, targetZoneId, 'http_request_firewall_custom', opts),
    probeRulesetPhase(token, targetZoneId, 'http_ratelimit', opts)
  ]);

  if (customPhase.status === 'denied' || ratePhase.status === 'denied') {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.waf,
      preservedCustomCount: 0,
      rateLimitOccupiedByOther: false,
      message: '缺少 Zone WAF 权限（zone_waf:edit）'
    };
  }

  if (customPhase.status === 'error' || ratePhase.status === 'error') {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.waf,
      preservedCustomCount: 0,
      rateLimitOccupiedByOther: false,
      message: customPhase.status === 'error' ? customPhase.message : ratePhase.message
    };
  }

  const isManaged = rule => String(rule?.ref || '').startsWith('cfsmx_');
  const preservedCustomCount = customPhase.rules.filter(rule => !isManaged(rule)).length;
  const rateLimitOccupiedByOther = ratePhase.rules.some(rule => !isManaged(rule));

  return {
    status: 'ok',
    ok: true,
    requiredKey: CF_TOKEN_REQUIRED_KEYS.waf,
    preservedCustomCount,
    rateLimitOccupiedByOther,
    message: ''
  };
}

async function probeWorkersRoutes(token, targetZoneId, opts) {
  if (!targetZoneId) {
    return {
      status: 'blocked_by_zone',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes,
      message: '需先通过 Zone Read 定位目标 Zone'
    };
  }

  const res = await cfGetJson(
    `/zones/${encodeURIComponent(targetZoneId)}/workers/routes`,
    token,
    opts
  );
  if (res.networkError) {
    return {
      status: 'error',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes,
      message: 'Cloudflare Workers Routes 接口请求超时或网络异常'
    };
  }
  if (res.ok) {
    return {
      status: 'ok',
      ok: true,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes,
      message: ''
    };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes,
      message: '缺少 Zone Workers Routes 权限（workers_routes:edit）'
    };
  }
  return {
    status: 'error',
    ok: false,
    requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes,
    message: `Cloudflare Workers Routes 检测失败（HTTP ${res.status}）`
  };
}

function stripInternalFlags(cap) {
  if (!cap || typeof cap !== 'object') return cap;
  const { _authInvalid, ...rest } = cap;
  return rest;
}

export async function checkCloudflareToken(savedSettings = {}, overrides = {}, {
  panelHost = '',
  fetchImpl = fetch,
  now = Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const checkedAt = Number(now) || Date.now();
  const saved = savedSettings && typeof savedSettings === 'object' ? savedSettings : {};
  const draft = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};

  // Resolve cloudflare_token: sentinel mask or omitted falls back to D1 saved token; explicit "" clears it.
  const token = resolveEffectiveCheckToken(saved, draft);

  if (token && !TOKEN_CHAR_RE.test(token)) {
    return {
      success: false,
      checkedAt,
      error: 'invalid_token',
      message: 'Cloudflare API Token 包含非法空白或控制字符'
    };
  }

  const hasExplicitDraftAccount = hasOwn(draft, 'cloudflare_account_id') && draft.cloudflare_account_id !== undefined;
  const requestedAccountId = hasExplicitDraftAccount
    ? String(draft.cloudflare_account_id ?? '').trim()
    : '';
  const savedAccountId = String(saved.cloudflare_account_id ?? '').trim();
  const inputAccountId = hasExplicitDraftAccount ? requestedAccountId : savedAccountId;
  const inputAccountIdValid = ACCOUNT_ID_RE.test(inputAccountId);

  let explicitZoneId;
  if (hasOwn(draft, 'cf_dns_zone_id') && draft.cf_dns_zone_id !== undefined) {
    explicitZoneId = String(draft.cf_dns_zone_id ?? '').trim();
  } else if (hasOwn(draft, 'cf_waf_zone_id') && draft.cf_waf_zone_id !== undefined) {
    explicitZoneId = String(draft.cf_waf_zone_id ?? '').trim();
  } else {
    explicitZoneId = String(saved.cf_dns_zone_id || saved.cf_waf_zone_id || '').trim();
  }

  const panelHostsRaw = hasOwn(draft, 'cf_waf_panel_hosts') && draft.cf_waf_panel_hosts !== undefined
    ? String(draft.cf_waf_panel_hosts ?? '').trim()
    : String(saved.cf_waf_panel_hosts ?? '').trim();

  if (!token) {
    const extra = await staticChecks();
    return {
      success: true,
      checkedAt,
      tokenConfigured: false,
      tokenInvalid: false,
      tokenKind: 'unknown',
      accountIdConfigured: inputAccountIdValid,
      resolvedAccountId: inputAccountIdValid ? inputAccountId : '',
      discoveredAccounts: [],
      accountSelectionRequired: false,
      allPassed: false,
      allSixPassed: false, allNinePassed: false, allElevenPassed: false, allTwelvePassed: false,
      ...extra.summary,
      targetZone: null,
      zones: [],
      capabilities: {
        ...extra.optional,
        zones: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.zones, message: '未配置 Cloudflare API Token' },
        analytics: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.analytics, message: '未配置 Cloudflare API Token' },
        dns: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.dns, writeVerified: false, writeNote: true, message: '未配置 Cloudflare API Token' },
        turnstile: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile, message: '未配置 Cloudflare API Token' },
        waf: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.waf, preservedCustomCount: 0, rateLimitOccupiedByOther: false, message: '未配置 Cloudflare API Token' },
        workers_routes: { status: 'missing_token', ok: false, requiredKey: CF_TOKEN_REQUIRED_KEYS.workers_routes, message: '未配置 Cloudflare API Token' }
      },
      missingKeys: []
    };
  }

  const detectedTokenKind = detectCloudflareTokenKind(token);
  const candidateHosts = collectCandidateHosts(panelHostsRaw, panelHost);
  const reqOpts = { fetchImpl, timeoutMs, listAll: Boolean(draft.visitor_only_hosts ?? saved.visitor_only_hosts) };

  // Wave 1: probeZones first so we can auto-discover Account IDs from zone.account
  const zoneProbe = await probeZones(token, explicitZoneId, candidateHosts, reqOpts);

  const visibleZones = explicitZoneId && (draft.visitor_only_hosts ?? saved.visitor_only_hosts)
    ? (await probeZones(token, '', candidateHosts, reqOpts)).zones : zoneProbe.zones;
  let discoveredAccounts = zoneProbe.discoveredAccounts || [];
  let fallbackAuthInvalid = false;
  // 若 /zones 返回空数组，轻量尝试 GET /accounts?per_page=20 兜底（401/403 静默降级不报错）
  if (discoveredAccounts.length === 0 && zoneProbe.rawZonesEmpty) {
    const accFallback = await probeAccountsFallback(token, reqOpts);
    discoveredAccounts = accFallback.accounts;
    fallbackAuthInvalid = accFallback.authInvalid;
  }

  // 解析最终生效的 Account ID（零手填自动发现）
  let effectiveAccountId = '';
  let accountSelectionRequired = false;
  if (hasExplicitDraftAccount && requestedAccountId) {
    // 前端显式指定了 Account ID（用户输入或从下拉列表中选中）
    effectiveAccountId = requestedAccountId;
  } else if (discoveredAccounts.length === 1) {
    effectiveAccountId = discoveredAccounts[0].id;
  } else if (discoveredAccounts.length > 1) {
    if (ACCOUNT_ID_RE.test(savedAccountId) && discoveredAccounts.some(a => a.id.toLowerCase() === savedAccountId.toLowerCase())) {
      effectiveAccountId = savedAccountId;
    } else {
      effectiveAccountId = '';
      accountSelectionRequired = true;
    }
  } else {
    effectiveAccountId = inputAccountId;
  }

  const effectiveAccountIdValid = ACCOUNT_ID_RE.test(effectiveAccountId);
  const targetZoneId = zoneProbe.targetZone?.id || '';

  // Wave 2: account-scoped + zone-scoped probes in parallel
  const [analyticsCapRaw, turnstileCapRaw, dnsCap, wafCap, workersRoutesCap, extra] = await Promise.all([
    probeAnalytics(token, effectiveAccountId, effectiveAccountIdValid, { fetchImpl, timeoutMs, now: checkedAt }),
    probeTurnstile(token, effectiveAccountId, effectiveAccountIdValid, detectedTokenKind, reqOpts),
    probeDns(token, targetZoneId, reqOpts),
    probeWaf(token, targetZoneId, reqOpts),
    probeWorkersRoutes(token, targetZoneId, reqOpts),
    staticChecks(token, effectiveAccountIdValid && effectiveAccountId, targetZoneId, reqOpts, panelHost)
  ]);

  const capabilities = {
    ...extra.optional,
    zones: zoneProbe.capability,
    analytics: stripInternalFlags(analyticsCapRaw),
    dns: dnsCap,
    turnstile: stripInternalFlags(turnstileCapRaw),
    waf: wafCap,
    workers_routes: workersRoutesCap
  };

  const anyCapabilityOk = CF_TOKEN_CAPABILITY_ORDER.some(name => capabilities[name]?.ok === true);
  const allPassed = CF_TOKEN_CAPABILITY_ORDER.every(name => capabilities[name]?.ok === true);
  const anyAuthInvalid = Boolean(
    zoneProbe.authInvalid ||
    fallbackAuthInvalid ||
    analyticsCapRaw?._authInvalid ||
    turnstileCapRaw?._authInvalid
  );
  const tokenInvalid = !anyCapabilityOk && (
    anyAuthInvalid ||
    (zoneProbe.capability.status === 'denied' &&
      !zoneProbe.rawZonesEmpty &&
      (!effectiveAccountIdValid || (capabilities.analytics.status === 'denied' && capabilities.turnstile.status === 'denied')))
  );

  const tokenKind = detectedTokenKind !== 'unknown'
    ? detectedTokenKind
    : (anyCapabilityOk ? 'user' : 'unknown');

  const missingKeys = [...CF_TOKEN_CAPABILITY_ORDER, "workersScripts", "access", "accessOrg"]
    .filter(name => capabilities[name]?.status === 'denied')
    .map(name => capabilities[name].requiredKey);

  return {
    success: true,
    checkedAt,
    tokenConfigured: true,
    tokenInvalid,
    tokenKind,
    accountIdConfigured: effectiveAccountIdValid,
    resolvedAccountId: effectiveAccountIdValid ? effectiveAccountId : '',
    discoveredAccounts,
    accountSelectionRequired,
    allPassed,
    allSixPassed: allPassed,
    allNinePassed: allPassed && extra.summary.staticR2Ready,
    allElevenPassed: allPassed && extra.summary.staticR2Ready && capabilities.workersScripts.ok && capabilities.access.ok,
    allTwelvePassed: Object.values(capabilities).every(cap => cap.ok === true),
    ...extra.summary,
    targetZone: zoneProbe.targetZone,
    zones: zoneProbe.zones,
    missingVisitorZones: [...new Set(parseVisitorOnlyHosts(draft.visitor_only_hosts ?? saved.visitor_only_hosts)
      .filter(host => !visibleZones.some(z => host === z.name || host.endsWith('.' + z.name)))
      .map(host => host.split('.').slice(-2).join('.')))],
    capabilities,
    missingKeys
  };
}
