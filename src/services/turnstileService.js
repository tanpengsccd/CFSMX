// Cloudflare Turnstile One-Click Widget Lifecycle Service
//
// Features:
//   - Reuses an existing Turnstile widget covering all requested domains (fetching its secret via
//     GET /accounts/{account_id}/challenges/widgets/{sitekey}) to prevent duplicate widgets.
//   - When an existing widget covers the primary host (or matches bound sitekey) but lacks newly
//     added visitor_only_hosts, updates it in-place via PUT /accounts/{account_id}/challenges/widgets/{sitekey}
//     while preserving existing domains (up to Cloudflare's 10-domain cap; if exceeded, creates a new widget).
//   - Automatically creates a new widget via POST /accounts/{account_id}/challenges/widgets when
//     no matching widget exists.
//   - Provides read-only widget inspection (GET) and idempotent deletion (DELETE, 404 treated as success).
//   - Surfaces a structured `turnstile_permission_denied` code when the Cloudflare API Token
//     lacks Account -> Turnstile Sites: Edit permission so the UI can guide one-click token creation.

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const VALID_MODES = new Set(['managed', 'non-interactive', 'invisible']);
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MAX_TURNSTILE_DOMAINS = 10;

export function normalizeTurnstileMode(rawMode, fallback = 'managed') {
  const value = String(rawMode || '').trim().toLowerCase();
  return VALID_MODES.has(value) ? value : fallback;
}

function extractCleanHostname(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).hostname;
    } catch (_) {
      return '';
    }
  } else {
    // Strip optional path/port if pasted casually
    candidate = candidate.split('/')[0].split(':')[0];
  }
  candidate = candidate.trim().toLowerCase().replace(/\.+$/, '');
  if (!candidate || candidate.length > 253) return '';
  if (candidate === 'localhost' || HOSTNAME_RE.test(candidate)) {
    return candidate;
  }
  return '';
}

export function normalizeTurnstileDomains(rawDomains, fallbackHost = '') {
  const rawList = Array.isArray(rawDomains)
    ? rawDomains
    : String(rawDomains || '')
        .split(/[\s,;]+/)
        .filter(Boolean);

  const normalized = [];
  const invalid = [];
  const seen = new Set();

  for (const item of rawList) {
    const clean = extractCleanHostname(item);
    if (!clean) {
      if (String(item || '').trim()) invalid.push(String(item).trim());
      continue;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }

  if (normalized.length === 0 && invalid.length === 0 && fallbackHost) {
    const cleanFallback = extractCleanHostname(fallbackHost);
    if (cleanFallback) {
      normalized.push(cleanFallback);
    }
  }

  if (invalid.length > 0) {
    return { valid: false, domains: [], error: 'invalidTurnstileDomain', invalid };
  }
  if (normalized.length === 0) {
    return { valid: false, domains: [], error: 'turnstileDomainRequired', invalid: [] };
  }
  if (normalized.length > MAX_TURNSTILE_DOMAINS) {
    return { valid: false, domains: [], error: 'tooManyTurnstileDomains', invalid: [] };
  }

  return { valid: true, domains: normalized, error: '' };
}

function domainCoveredByWidget(targetDomain, widgetDomains = []) {
  const normalizedList = (Array.isArray(widgetDomains) ? widgetDomains : [])
    .map(d => String(d || '').trim().toLowerCase().replace(/\.+$/, ''))
    .filter(Boolean);

  let exact = false;
  let parent = false;
  for (const wd of normalizedList) {
    if (wd === targetDomain) {
      exact = true;
      break;
    }
    if (targetDomain.endsWith(`.${wd}`)) {
      parent = true;
    }
  }
  return { covered: exact || parent, exact };
}

export function findMatchingTurnstileWidget(widgets = [], requestedDomains = []) {
  if (!Array.isArray(widgets) || widgets.length === 0 || requestedDomains.length === 0) {
    return null;
  }

  let parentFallback = null;
  for (const widget of widgets) {
    if (!widget?.sitekey || !Array.isArray(widget.domains)) continue;
    let allCovered = true;
    let allExact = true;
    for (const domain of requestedDomains) {
      const check = domainCoveredByWidget(domain, widget.domains);
      if (!check.covered) {
        allCovered = false;
        break;
      }
      if (!check.exact) allExact = false;
    }
    if (allCovered) {
      if (allExact) return widget;
      if (!parentFallback) parentFallback = widget;
    }
  }
  return parentFallback;
}

function findUpdatableTurnstileWidget(widgets = [], requestedDomains = [], existingSitekey = '') {
  if (!Array.isArray(widgets) || widgets.length === 0 || requestedDomains.length === 0) {
    return null;
  }
  const cleanSitekey = String(existingSitekey || '').trim();
  if (cleanSitekey) {
    const byKey = widgets.find(w => w?.sitekey === cleanSitekey && Array.isArray(w.domains));
    if (byKey) return byKey;
  }
  // Prefer a widget that already covers the primary host (requestedDomains[0])
  return findMatchingTurnstileWidget(widgets, [requestedDomains[0]]);
}

function mergeWidgetDomains(existingDomains = [], requestedDomains = []) {
  const merged = [];
  const seen = new Set();
  for (const raw of [...(Array.isArray(existingDomains) ? existingDomains : []), ...(Array.isArray(requestedDomains) ? requestedDomains : [])]) {
    const clean = String(raw || '').trim().toLowerCase().replace(/\.+$/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    merged.push(clean);
  }
  return merged;
}

function isTurnstilePermissionError(status, cfErrors = [], message = '') {
  if (status === 401 || status === 403) return true;
  const codes = new Set((Array.isArray(cfErrors) ? cfErrors : []).map(e => Number(e?.code)));
  if (codes.has(10000) || codes.has(9109)) return true;
  return /authentication|unauthorized|forbidden|permission/i.test(String(message || ''));
}

async function cfTurnstileRequest(path, token, { method = 'GET', body = null, fetchImpl = fetch } = {}) {
  const init = {
    method, redirect: 'manual', signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    }
  };
  if (body !== null && method !== 'GET') {
    init.body = JSON.stringify(body);
  }

  const res = await fetchImpl(`${CF_API_BASE}${path}`, init);
  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    json = null;
  }

  if (!res.ok || (json && json.success === false)) {
    const cfErrors = Array.isArray(json?.errors) ? json.errors : [];
    const cfMsg = cfErrors.map(e => e.message || e.code).filter(Boolean).join('; ');
    const err = new Error(cfMsg || `Cloudflare Turnstile API HTTP ${res.status}`);
    err.status = res.status;
    err.cfErrors = cfErrors;
    throw err;
  }

  return json || { success: true, result: null };
}

function mapTurnstileError(err, cleanToken, defaultError = 'turnstileAutoSetupFailed', defaultCode = 'turnstile_auto_setup_failed') {
  if (isTurnstilePermissionError(err?.status, err?.cfErrors, err?.message)) {
    const isAccountToken = cleanToken.startsWith('cfat_');
    return {
      ok: false,
      status: 403,
      error: 'turnstilePermissionDenied',
      code: 'turnstile_permission_denied',
      ...(isAccountToken ? { unsupportedByAccountToken: true } : {}),
      message: isAccountToken
        ? '检测到账号级 Token（cfat_），Cloudflare 官方暂不支持账号级 Token 管理 Turnstile，请改用用户级 Token（My Profile → API Tokens）'
        : (err?.message || 'Cloudflare API Token lacks Account Turnstile Sites: Edit permission')
    };
  }
  return {
    ok: false,
    status: err?.status >= 400 && err?.status < 600 ? err.status : 502,
    error: defaultError,
    code: defaultCode,
    message: err?.message || String(err)
  };
}

function validateTurnstileCredentials(accountId, token) {
  const cleanAccountId = String(accountId || '').trim();
  const cleanToken = String(token || '').trim();
  if (!cleanAccountId) {
    return {
      ok: false,
      status: 400,
      error: 'missingCloudflareAccountId',
      code: 'missing_cloudflare_account_id',
      message: 'Cloudflare Account ID is required'
    };
  }
  if (!ACCOUNT_ID_RE.test(cleanAccountId)) {
    return {
      ok: false,
      status: 400,
      error: 'invalidCloudflareAccountId',
      code: 'invalid_cloudflare_account_id',
      message: 'Cloudflare Account ID must be a 32-character hex string'
    };
  }
  if (!cleanToken) {
    return {
      ok: false,
      status: 400,
      error: 'missingCloudflareToken',
      code: 'missing_cloudflare_token',
      message: 'Cloudflare API Token is required'
    };
  }
  return { ok: true, cleanAccountId, cleanToken };
}

export async function autoSetupCloudflareTurnstile({
  accountId = '',
  token = '',
  domains = [],
  fallbackHost = '',
  existingSitekey = '',
  name = '',
  mode = 'managed',
  fetchImpl = fetch
} = {}) {
  const creds = validateTurnstileCredentials(accountId, token);
  if (!creds.ok) return creds;
  const { cleanAccountId, cleanToken } = creds;

  const parsedDomains = normalizeTurnstileDomains(domains, fallbackHost);
  if (!parsedDomains.valid) {
    return {
      ok: false,
      status: 400,
      error: parsedDomains.error,
      code: parsedDomains.error,
      message: `Invalid Turnstile domain(s): ${(parsedDomains.invalid || []).join(', ') || 'empty'}`
    };
  }

  const normalizedMode = normalizeTurnstileMode(mode, 'managed');
  const widgetName = String(name || '').trim().slice(0, 120) || `CFSMX (${parsedDomains.domains[0]})`;
  const basePath = `/accounts/${encodeURIComponent(cleanAccountId)}/challenges/widgets`;

  try {
    // 1. Check existing widgets first so repeated clicks reuse instead of creating duplicates
    const existingWidgets = [];
    for (let page = 1; ; page++) {
      if (page > 10) throw new Error('组件列表不完整，请手动核对');
      const path = basePath + '?per_page=100' + (page > 1 ? '&page=' + page : '');
      const { result, result_info: info } = await cfTurnstileRequest(path, cleanToken, { fetchImpl });
      if (!Array.isArray(result) || (info?.page && info.page !== page)) throw new Error('无法核对已有组件');
      existingWidgets.push(...result);
      if (info?.total_pages != null ? page >= info.total_pages : result.length < 100) break;
    }
    const matched = findMatchingTurnstileWidget(existingWidgets, parsedDomains.domains);

    if (matched?.sitekey) {
      // List endpoint omits `secret`; fetch full widget detail to retrieve the secret key
      const detailRes = await cfTurnstileRequest(
        `${basePath}/${encodeURIComponent(matched.sitekey)}`,
        cleanToken,
        { fetchImpl }
      );
      const detail = detailRes.result || {};
      if (detail.sitekey && detail.secret) {
        return {
          ok: true,
          action: 'reused',
          sitekey: String(detail.sitekey),
          secret: String(detail.secret),
          widget: {
            name: String(detail.name || matched.name || widgetName),
            domains: Array.isArray(detail.domains) ? detail.domains : (matched.domains || parsedDomains.domains),
            mode: String(detail.mode || matched.mode || normalizedMode),
            region: String(detail.region || 'world')
          }
        };
      }
    }

    // 2. If an existing widget matches the bound sitekey or primary host but lacks new visitor hosts,
    //    merge and PUT update (preserving original domains, capped at Cloudflare's 10-domain limit).
    const updatable = findUpdatableTurnstileWidget(existingWidgets, parsedDomains.domains, existingSitekey);
    if (updatable?.sitekey) {
      const mergedDomains = mergeWidgetDomains(updatable.domains, parsedDomains.domains);
      if (mergedDomains.length <= MAX_TURNSTILE_DOMAINS) {
        const updateBody = {
          name: String(updatable.name || widgetName),
          mode: normalizeTurnstileMode(updatable.mode, normalizedMode),
          domains: mergedDomains
        };
        for (const optKey of ['bot_fight_mode', 'clearance_level', 'ephemeral_id', 'offlabel']) {
          if (updatable[optKey] !== undefined) updateBody[optKey] = updatable[optKey];
        }
        const updateRes = await cfTurnstileRequest(
          `${basePath}/${encodeURIComponent(updatable.sitekey)}`,
          cleanToken,
          { method: 'PUT', body: updateBody, fetchImpl }
        );
        let updated = updateRes.result || {};
        if (!updated.secret) {
          const detailRes = await cfTurnstileRequest(
            `${basePath}/${encodeURIComponent(updatable.sitekey)}`,
            cleanToken,
            { fetchImpl }
          );
          updated = { ...updated, ...(detailRes.result || {}) };
        }
        if (updated.sitekey && updated.secret) {
          return {
            ok: true,
            action: 'updated',
            sitekey: String(updated.sitekey),
            secret: String(updated.secret),
            widget: {
              name: String(updated.name || updateBody.name),
              domains: Array.isArray(updated.domains) ? updated.domains : mergedDomains,
              mode: String(updated.mode || updateBody.mode),
              region: String(updated.region || updatable.region || 'world')
            }
          };
        }
      }
    }

    // 3. Create a new Turnstile widget for the requested domain(s)
    const createRes = await cfTurnstileRequest(basePath, cleanToken, {
      method: 'POST',
      body: {
        name: widgetName,
        domains: parsedDomains.domains,
        mode: normalizedMode,
        region: 'world'
      },
      fetchImpl
    });
    const created = createRes.result || {};
    if (!created.sitekey || !created.secret) {
      return {
        ok: false,
        status: 502,
        error: 'turnstileAutoSetupFailed',
        code: 'turnstile_incomplete_response',
        message: 'Cloudflare API did not return both sitekey and secret'
      };
    }

    return {
      ok: true,
      action: 'created',
      sitekey: String(created.sitekey),
      secret: String(created.secret),
      widget: {
        name: String(created.name || widgetName),
        domains: Array.isArray(created.domains) ? created.domains : parsedDomains.domains,
        mode: String(created.mode || normalizedMode),
        region: String(created.region || 'world')
      }
    };
  } catch (err) {
    return mapTurnstileError(err, cleanToken);
  }
}

/**
 * 只读检查远端 Turnstile Widget 详情（绝不返回 secret）。
 */
export async function inspectCloudflareTurnstileWidget({
  accountId = '',
  token = '',
  sitekey = '',
  fetchImpl = fetch
} = {}) {
  const creds = validateTurnstileCredentials(accountId, token);
  if (!creds.ok) return creds;
  const cleanSitekey = String(sitekey || '').trim();
  if (!cleanSitekey) {
    return { ok: false, status: 400, error: 'missingTurnstileSitekey', code: 'missing_turnstile_sitekey', message: 'Turnstile sitekey is required' };
  }
  const path = `/accounts/${encodeURIComponent(creds.cleanAccountId)}/challenges/widgets/${encodeURIComponent(cleanSitekey)}`;
  try {
    const res = await cfTurnstileRequest(path, creds.cleanToken, { method: 'GET', fetchImpl });
    const w = res.result || {};
    return {
      ok: true,
      exists: true,
      sitekey: String(w.sitekey || cleanSitekey),
      name: String(w.name || ''),
      domains: Array.isArray(w.domains) ? w.domains.map(d => String(d || '').trim().toLowerCase()).filter(Boolean) : [],
      mode: String(w.mode || 'managed')
    };
  } catch (err) {
    if (err?.status === 404) {
      return { ok: true, exists: false, sitekey: cleanSitekey, name: '', domains: [], mode: '' };
    }
    return mapTurnstileError(err, creds.cleanToken, 'turnstileInspectFailed', 'turnstile_inspect_failed');
  }
}

/**
 * 删除远端 Turnstile Widget（HTTP 404 视为已不存在，幂等返回成功）。
 */
export async function deleteCloudflareTurnstileWidget({
  accountId = '',
  token = '',
  sitekey = '',
  fetchImpl = fetch
} = {}) {
  const creds = validateTurnstileCredentials(accountId, token);
  if (!creds.ok) return creds;
  const cleanSitekey = String(sitekey || '').trim();
  if (!cleanSitekey) {
    return { ok: true, deleted: false, notFound: true };
  }
  const path = `/accounts/${encodeURIComponent(creds.cleanAccountId)}/challenges/widgets/${encodeURIComponent(cleanSitekey)}`;
  try {
    await cfTurnstileRequest(path, creds.cleanToken, { method: 'DELETE', fetchImpl });
    return { ok: true, deleted: true, notFound: false };
  } catch (err) {
    if (err?.status === 404) {
      return { ok: true, deleted: true, notFound: true };
    }
    return mapTurnstileError(err, creds.cleanToken, 'turnstileDeleteFailed', 'turnstile_delete_failed');
  }
}
