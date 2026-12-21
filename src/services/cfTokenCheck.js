// Unified Read-Only Cloudflare API Token Multi-Capability Health Check
//
// Probes 6 capability dimensions strictly via read-only requests (zero POST/PUT/DELETE mutations):
//   1. zones          - GET  /zones/{zoneId} or GET /zones?status=active&per_page=50
//   2. analytics      - GraphQL read-only query (d1AnalyticsAdaptiveGroups limit 1, 1 day)
//   3. dns            - GET  /zones/{targetZoneId}/dns_records?per_page=1
//   4. turnstile      - GET  /accounts/{accountId}/challenges/widgets?per_page=5
//   5. waf            - GET  /zones/{targetZoneId}/rulesets/phases/{custom,ratelimit}/entrypoint
//   6. workers_routes - GET  /zones/{targetZoneId}/workers/routes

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
  push(requestHost);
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
  return zones[0];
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

async function probeZones(token, explicitZoneId, candidateHosts, opts) {
  if (explicitZoneId) {
    if (!ZONE_ID_RE.test(explicitZoneId)) {
      return {
        targetZone: null,
        zones: [],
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
      return {
        targetZone: zone,
        zones: [zone],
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
      capability: {
        status: 'error',
        ok: false,
        requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
        message: `Cloudflare Zone 检测失败（HTTP ${res.status}）`
      }
    };
  }

  const res = await cfGetJson('/zones?status=active&per_page=50', token, opts);
  if (res.networkError) {
    return {
      targetZone: null,
      zones: [],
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
    const zones = rawList
      .filter(z => z && z.id && z.name)
      .map(z => ({ id: String(z.id), name: String(z.name) }));
    if (zones.length === 0) {
      return {
        targetZone: null,
        zones: [],
        capability: {
          status: 'denied',
          ok: false,
          requiredKey: CF_TOKEN_REQUIRED_KEYS.zones,
          message: '未找到可访问的活跃 Zone，请确认已授予 Zone:Read 权限与目标 Zone 范围'
        }
      };
    }
    const targetZone = pickTargetZone(zones, candidateHosts);
    return {
      targetZone,
      zones,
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
      message: '检测到账号级 Token（cfat_），Cloudflare 官方暂不支持账号级 Token 管理 Turnstile，请改用用户级 Token（My Profile → API Tokens）'
    };
  }
  if (isPermissionDenied(res.status, res.cfErrors)) {
    return {
      status: 'denied',
      ok: false,
      requiredKey: CF_TOKEN_REQUIRED_KEYS.turnstile,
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

export async function checkCloudflareToken(savedSettings = {}, overrides = {}, {
  panelHost = '',
  fetchImpl = fetch,
  now = Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const checkedAt = Number(now) || Date.now();
  const saved = savedSettings && typeof savedSettings === 'object' ? savedSettings : {};
  const draft = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};

  // Resolve cloudflare_token: mask or omitted falls back to D1 saved token; explicit "" clears it.
  let token;
  if (hasOwn(draft, 'cloudflare_token') && draft.cloudflare_token !== undefined) {
    const raw = String(draft.cloudflare_token ?? '').trim();
    token = raw === CF_TOKEN_MASK ? String(saved.cloudflare_token ?? '').trim() : raw;
  } else {
    token = String(saved.cloudflare_token ?? '').trim();
  }

  if (token && !TOKEN_CHAR_RE.test(token)) {
    return {
      success: false,
      checkedAt,
      error: 'invalid_token',
      message: 'Cloudflare API Token 包含非法空白或控制字符'
    };
  }

  const accountId = hasOwn(draft, 'cloudflare_account_id') && draft.cloudflare_account_id !== undefined
    ? String(draft.cloudflare_account_id ?? '').trim()
    : String(saved.cloudflare_account_id ?? '').trim();
  const accountIdValid = ACCOUNT_ID_RE.test(accountId);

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
    return {
      success: true,
      checkedAt,
      tokenConfigured: false,
      tokenKind: 'unknown',
      accountIdConfigured: accountIdValid,
      targetZone: null,
      zones: [],
      capabilities: {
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
  const reqOpts = { fetchImpl, timeoutMs };

  // Wave 1: zones + account-scoped probes in parallel
  const [zoneProbe, analyticsCap, turnstileCap] = await Promise.all([
    probeZones(token, explicitZoneId, candidateHosts, reqOpts),
    probeAnalytics(token, accountId, accountIdValid, { fetchImpl, timeoutMs, now: checkedAt }),
    probeTurnstile(token, accountId, accountIdValid, detectedTokenKind, reqOpts)
  ]);

  const targetZoneId = zoneProbe.targetZone?.id || '';

  // Wave 2: zone-scoped probes in parallel
  const [dnsCap, wafCap, workersRoutesCap] = await Promise.all([
    probeDns(token, targetZoneId, reqOpts),
    probeWaf(token, targetZoneId, reqOpts),
    probeWorkersRoutes(token, targetZoneId, reqOpts)
  ]);

  const capabilities = {
    zones: zoneProbe.capability,
    analytics: analyticsCap,
    dns: dnsCap,
    turnstile: turnstileCap,
    waf: wafCap,
    workers_routes: workersRoutesCap
  };

  const anyCapabilityOk = CF_TOKEN_CAPABILITY_ORDER.some(name => capabilities[name]?.ok === true);
  const tokenKind = detectedTokenKind !== 'unknown'
    ? detectedTokenKind
    : (anyCapabilityOk ? 'user' : 'unknown');

  const missingKeys = CF_TOKEN_CAPABILITY_ORDER
    .filter(name => capabilities[name]?.status === 'denied')
    .map(name => capabilities[name].requiredKey);

  return {
    success: true,
    checkedAt,
    tokenConfigured: true,
    tokenKind,
    accountIdConfigured: accountIdValid,
    targetZone: zoneProbe.targetZone,
    zones: zoneProbe.zones,
    capabilities,
    missingKeys
  };
}
