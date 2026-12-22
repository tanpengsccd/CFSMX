import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Miniflare } from 'miniflare';

import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { clearAllCaches } from '../src/utils/cache.js';
import {
  IMPORTABLE_SITE_FIELDS,
  SETTINGS_EXCLUDED_FIELDS,
  clearSiteSettingsCache,
  loadSiteSettings,
  saveSiteOptions
} from '../src/utils/settings.js';
import { clearHarnessCaches, createApiToken } from '../src/services/harnessStorage.js';
import { resolveDdnsToken, testCloudflareDdnsConnection } from '../src/services/ddnsService.js';
import { runEdgeAction } from '../src/services/cfEdgeProtection.js';
import { CF_TOKEN_MASK, checkCloudflareToken } from '../src/services/cfTokenCheck.js';
import { autoSetupCloudflareTurnstile } from '../src/services/turnstileService.js';

const miniflare = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: {
    CF_CHECK_DB: 'cf-token-check-test-db'
  }
});

const db = await miniflare.getD1Database('CF_CHECK_DB');

after(async () => {
  await miniflare.dispose();
});

const ORIGIN = 'https://panel.example.com';
const VALID_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const DEMO_SAVED_TOKEN = 'demo_saved_cf_token_placeholder_01';
const DEMO_DRAFT_TOKEN = 'demo_draft_cf_token_placeholder_02';
const JWT_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function buildEnv() {
  return {
    API_SECRET: 'demo_admin_secret_placeholder',
    API_USER_NAME: 'admin',
    DB: db
  };
}

function createCfMock({
  zones = [
    { id: 'zone_other', name: 'other.example.org', status: 'active' },
    { id: 'zone_demo', name: 'example.com', status: 'active' }
  ],
  zoneStatus = 200,
  analyticsStatus = 200,
  analyticsErrors = null,
  analyticsAccounts = null,
  dnsStatus = 200,
  turnstileStatus = 200,
  turnstileErrors = null,
  wafCustomStatus = 200,
  wafCustomRules = [],
  wafRateStatus = 200,
  wafRateRules = [],
  workersRoutesStatus = 200
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, 'api.cloudflare.com', `unexpected external host: ${u.hostname}`);
    const method = String(init.method || 'GET').toUpperCase();
    const auth = init.headers?.Authorization || init.headers?.authorization || '';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, pathname: u.pathname, search: u.search, auth, body });

    // Strict read-only invariant: only GET for REST, POST exclusively for GraphQL read query
    if (u.pathname === '/client/v4/graphql') {
      assert.equal(method, 'POST');
      assert.ok(String(body?.query || '').includes('d1AnalyticsAdaptiveGroups'));
      if (analyticsStatus === 401 || analyticsStatus === 403) {
        return Response.json({ errors: [{ message: 'Authentication error' }] }, { status: analyticsStatus });
      }
      if (analyticsErrors) {
        return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: null }] } }, errors: analyticsErrors }, { status: 200 });
      }
      if (analyticsStatus >= 400) {
        return Response.json({ errors: [{ message: 'Internal error' }] }, { status: analyticsStatus });
      }
      const accounts = analyticsAccounts !== null
        ? analyticsAccounts
        : [{ d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 42 } }] }];
      return Response.json({ data: { viewer: { accounts } }, errors: null }, { status: 200 });
    }

    assert.equal(method, 'GET', `cf_token_check must never perform REST mutation (${method} ${u.pathname})`);

    // 1. Zones list
    if (u.pathname === '/client/v4/zones') {
      if (zoneStatus === 401 || zoneStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: zoneStatus });
      }
      if (zoneStatus >= 400) {
        return Response.json({ success: false, errors: [{ code: 500, message: 'Server error' }] }, { status: zoneStatus });
      }
      return Response.json({ success: true, result: zones }, { status: 200 });
    }

    // 1b. Single Zone by ID
    const singleZone = u.pathname.match(/^\/client\/v4\/zones\/([^/]+)$/);
    if (singleZone) {
      if (zoneStatus === 401 || zoneStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: zoneStatus });
      }
      if (zoneStatus === 404) {
        return Response.json({ success: false, errors: [{ code: 7003, message: 'Could not route to zone' }] }, { status: 404 });
      }
      const found = zones.find(z => z.id === singleZone[1]);
      if (!found) {
        return Response.json({ success: false, errors: [{ code: 7003, message: 'Zone not found' }] }, { status: 404 });
      }
      return Response.json({ success: true, result: found }, { status: 200 });
    }

    // 3. DNS records read
    if (/^\/client\/v4\/zones\/[^/]+\/dns_records$/.test(u.pathname)) {
      if (dnsStatus === 401 || dnsStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: dnsStatus });
      }
      if (dnsStatus >= 400) {
        return Response.json({ success: false, errors: [{ message: 'DNS failure' }] }, { status: dnsStatus });
      }
      return Response.json({ success: true, result: [] }, { status: 200 });
    }

    // 4. Turnstile widgets read (Cloudflare OpenAPI enforces per_page >= 5)
    if (/^\/client\/v4\/accounts\/[^/]+\/challenges\/widgets$/.test(u.pathname)) {
      const perPage = Number(u.searchParams.get('per_page'));
      assert.ok(
        Number.isInteger(perPage) && perPage >= 5,
        `Turnstile widgets probe must pass per_page >= 5 (got ${u.searchParams.get('per_page')})`
      );
      if (turnstileStatus === 401 || turnstileStatus === 403) {
        return Response.json({
          success: false,
          errors: turnstileErrors || [{ code: 9109, message: 'Unauthorized to access requested resource' }]
        }, { status: turnstileStatus });
      }
      if (turnstileStatus >= 400) {
        return Response.json({
          success: false,
          errors: turnstileErrors || [{ code: 10001, message: 'Turnstile bad request' }]
        }, { status: turnstileStatus });
      }
      return Response.json({ success: true, result: [] }, { status: 200 });
    }

    // 5a. WAF custom ruleset entrypoint
    if (/^\/client\/v4\/zones\/[^/]+\/rulesets\/phases\/http_request_firewall_custom\/entrypoint$/.test(u.pathname)) {
      if (wafCustomStatus === 404) {
        return Response.json({ success: false, errors: [{ code: 10003, message: 'could not find entrypoint ruleset' }] }, { status: 404 });
      }
      if (wafCustomStatus === 401 || wafCustomStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: wafCustomStatus });
      }
      return Response.json({ success: true, result: { id: 'rs_custom', phase: 'http_request_firewall_custom', rules: wafCustomRules } }, { status: 200 });
    }

    // 5b. WAF ratelimit ruleset entrypoint
    if (/^\/client\/v4\/zones\/[^/]+\/rulesets\/phases\/http_ratelimit\/entrypoint$/.test(u.pathname)) {
      if (wafRateStatus === 404) {
        return Response.json({ success: false, errors: [{ code: 10003, message: 'could not find entrypoint ruleset' }] }, { status: 404 });
      }
      if (wafRateStatus === 401 || wafRateStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 9109, message: 'Unauthorized' }] }, { status: wafRateStatus });
      }
      return Response.json({ success: true, result: { id: 'rs_rate', phase: 'http_ratelimit', rules: wafRateRules } }, { status: 200 });
    }

    // 6. Workers routes read
    if (/^\/client\/v4\/zones\/[^/]+\/workers\/routes$/.test(u.pathname)) {
      if (workersRoutesStatus === 401 || workersRoutesStatus === 403) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: workersRoutesStatus });
      }
      if (workersRoutesStatus >= 400) {
        return Response.json({ success: false, errors: [{ message: 'Workers routes failure' }] }, { status: workersRoutesStatus });
      }
      return Response.json({ success: true, result: [] }, { status: 200 });
    }

    throw new Error(`Unexpected Cloudflare API path: ${method} ${u.pathname}${u.search}`);
  };
  return { fetchImpl, calls };
}

test('POST /admin/api cf_token_check enforces admin session or full API token auth, and REST /api/v1/cloudflare/token-check mirrors scope', async (t) => {
  clearAllCaches(db);
  clearHarnessCaches(db);
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await saveSiteOptions(db, {
    jwt_secret: JWT_SECRET,
    cloudflare_token: DEMO_SAVED_TOKEN,
    cloudflare_account_id: VALID_ACCOUNT_ID,
    cf_dns_zone_id: '',
    cf_waf_panel_hosts: 'panel.example.com'
  });

  const env = buildEnv();
  const sys = await loadSiteSettings(db, { forceRefresh: true });
  const adminJwt = await generateToken(env, sys);
  const { token: readToken } = await createApiToken(db, { name: 'Read Only', scope: 'read' });
  const { token: fullToken } = await createApiToken(db, { name: 'Full Access', scope: 'full' });

  const { fetchImpl, calls } = createCfMock();
  t.mock.method(globalThis, 'fetch', fetchImpl);

  const postAdmin = (headers = {}, body = { action: 'cf_token_check' }) =>
    worker.fetch(new Request(`${ORIGIN}/admin/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    }), env, { waitUntil() {} });

  // 1. Anonymous -> 401 full_scope_required
  const anonRes = await postAdmin();
  assert.equal(anonRes.status, 401);
  assert.deepEqual(await anonRes.json(), { error: 'full_scope_required' });

  // 2. Read-only API token -> 403 full_scope_required
  const readRes = await postAdmin({ 'X-API-Key': readToken });
  assert.equal(readRes.status, 403);
  assert.deepEqual(await readRes.json(), { error: 'full_scope_required' });
  assert.equal(calls.length, 0, 'unauthorized callers must not trigger outbound Cloudflare calls');

  // 3. Admin session JWT -> 200 OK
  const adminRes = await postAdmin({ Authorization: `Bearer ${adminJwt}` });
  assert.equal(adminRes.status, 200);
  const adminJson = await adminRes.json();
  assert.equal(adminJson.success, true);
  assert.equal(adminJson.tokenConfigured, true);
  assert.equal(adminJson.targetZone.id, 'zone_demo');
  assert.deepEqual(adminJson.missingKeys, []);

  // 4. Full API token -> 200 OK
  const fullRes = await postAdmin({ 'X-API-Key': fullToken });
  assert.equal(fullRes.status, 200);
  const fullJson = await fullRes.json();
  assert.equal(fullJson.success, true);
  assert.equal(fullJson.capabilities.dns.ok, true);

  // 5. REST /api/v1/cloudflare/token-check: read token 403, full token 200
  const restReadRes = await worker.fetch(new Request(`${ORIGIN}/api/v1/cloudflare/token-check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readToken}` },
    body: JSON.stringify({})
  }), env, { waitUntil() {} });
  assert.equal(restReadRes.status, 403);

  const restFullRes = await worker.fetch(new Request(`${ORIGIN}/api/v1/cloudflare/token-check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fullToken}` },
    body: JSON.stringify({})
  }), env, { waitUntil() {} });
  assert.equal(restFullRes.status, 200);
  const restJson = await restFullRes.json();
  assert.equal(restJson.ok, true);
  assert.equal(restJson.data.success, true);
  assert.equal(restJson.data.targetZone.name, 'example.com');
});

test('cf_token_check handles unsaved draft token, mask fallback to D1, explicit empty token, and invalid characters', async () => {
  const saved = {
    cloudflare_token: DEMO_SAVED_TOKEN,
    cloudflare_account_id: VALID_ACCOUNT_ID,
    cf_dns_zone_id: '',
    cf_waf_panel_hosts: 'panel.example.com'
  };

  // 1. Unsaved draft token overrides D1 saved token
  {
    const { fetchImpl, calls } = createCfMock();
    const res = await checkCloudflareToken(saved, { cloudflare_token: DEMO_DRAFT_TOKEN }, { fetchImpl, now: 1800000000000 });
    assert.equal(res.success, true);
    assert.equal(res.checkedAt, 1800000000000);
    assert.ok(calls.length > 0);
    assert.ok(calls.every(c => c.auth === `Bearer ${DEMO_DRAFT_TOKEN}`));
  }

  // 2. Mask '***configured***' falls back to D1 saved token
  {
    const { fetchImpl, calls } = createCfMock();
    const res = await checkCloudflareToken(saved, { cloudflare_token: CF_TOKEN_MASK }, { fetchImpl });
    assert.equal(res.success, true);
    assert.ok(calls.length > 0);
    assert.ok(calls.every(c => c.auth === `Bearer ${DEMO_SAVED_TOKEN}`));
  }

  // 3. Explicit empty string "" clears token and skips all outbound fetches
  {
    const { fetchImpl, calls } = createCfMock();
    const res = await checkCloudflareToken(saved, { cloudflare_token: '' }, { fetchImpl });
    assert.equal(res.success, true);
    assert.equal(res.tokenConfigured, false);
    assert.equal(res.accountIdConfigured, true);
    assert.equal(res.targetZone, null);
    assert.deepEqual(res.zones, []);
    assert.deepEqual(res.missingKeys, []);
    assert.equal(calls.length, 0);
    for (const cap of Object.values(res.capabilities)) {
      assert.equal(cap.status, 'missing_token');
      assert.equal(cap.ok, false);
    }
  }

  // 4. Token with internal whitespace / control chars rejected cleanly
  {
    const { fetchImpl, calls } = createCfMock();
    const res = await checkCloudflareToken(saved, { cloudflare_token: 'bad token\r\n' }, { fetchImpl });
    assert.equal(res.success, false);
    assert.equal(res.error, 'invalid_token');
    assert.equal(calls.length, 0);
  }
});

test('cf_token_check probes all 6 capabilities: mixed ok/denied, WAF 404=ok vs 403=denied, custom rule summary, missing account_id, and zone auto-discovery', async () => {
  // Case A: Mixed pass/deny without explicit zoneId (auto-locates example.com via cf_waf_panel_hosts and probes DNS/WAF/Workers Routes)
  {
    const { fetchImpl, calls } = createCfMock({
      turnstileStatus: 403,
      wafCustomStatus: 403,
      wafRateStatus: 403,
      workersRoutesStatus: 403
    });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      { cf_dns_zone_id: '', cf_waf_panel_hosts: 'panel.example.com' },
      { panelHost: 'localhost', fetchImpl }
    );
    assert.equal(res.success, true);
    assert.equal(res.tokenConfigured, true);
    assert.equal(res.accountIdConfigured, true);
    assert.deepEqual(res.targetZone, { id: 'zone_demo', name: 'example.com' });
    assert.equal(res.zones.length, 2);

    assert.equal(res.capabilities.zones.status, 'ok');
    assert.equal(res.capabilities.analytics.status, 'ok');
    assert.equal(res.capabilities.dns.status, 'ok');
    assert.equal(res.capabilities.dns.ok, true);
    assert.equal(res.capabilities.dns.writeVerified, false);
    assert.equal(res.capabilities.dns.writeNote, true);
    assert.equal(res.capabilities.turnstile.status, 'denied');
    assert.equal(res.capabilities.waf.status, 'denied');
    assert.equal(res.capabilities.waf.preservedCustomCount, 0);
    assert.equal(res.capabilities.waf.rateLimitOccupiedByOther, false);
    assert.equal(res.capabilities.workers_routes.status, 'denied');

    assert.deepEqual(res.missingKeys, [
      'challenge_widgets:edit',
      'zone_waf:edit',
      'workers_routes:edit'
    ]);
    assert.equal(res.capabilities.turnstile.requiredKey, 'challenge_widgets:edit');
    assert.match(res.capabilities.turnstile.message, /Account → Turnstile → Edit/);
    assert.ok(calls.some(c => c.pathname === '/client/v4/zones/zone_demo/dns_records' && c.search === '?per_page=1'));
    assert.ok(calls.some(c => c.pathname === `/client/v4/accounts/${VALID_ACCOUNT_ID}/challenges/widgets` && c.search === '?per_page=5'));
    assert.ok(calls.some(c => c.pathname === '/client/v4/zones/zone_demo/workers/routes'));
  }

  // Case B: WAF 404 (code 10003) treated as ok with 0 preserved custom rules and rateLimitOccupiedByOther=false
  {
    const { fetchImpl } = createCfMock({
      wafCustomStatus: 404,
      wafRateStatus: 404
    });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.capabilities.waf.status, 'ok');
    assert.equal(res.capabilities.waf.ok, true);
    assert.equal(res.capabilities.waf.preservedCustomCount, 0);
    assert.equal(res.capabilities.waf.rateLimitOccupiedByOther, false);
    assert.deepEqual(res.missingKeys, []);
  }

  // Case C: WAF with mixed cfsmx_ and non-cfsmx_ rules counts preservedCustomCount and detects rateLimitOccupiedByOther
  {
    const { fetchImpl } = createCfMock({
      wafCustomRules: [
        { ref: 'cfsmx_ingest_guard', action: 'block' },
        { ref: 'user_rule_1', action: 'block' },
        { ref: 'user_rule_2', action: 'challenge' }
      ],
      wafRateRules: [
        { ref: 'other_rate_rule', action: 'block' }
      ]
    });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.capabilities.waf.status, 'ok');
    assert.equal(res.capabilities.waf.preservedCustomCount, 2);
    assert.equal(res.capabilities.waf.rateLimitOccupiedByOther, true);
  }

  // Case D: Missing / malformed account_id marks analytics & turnstile as missing_account_id (not denied)
  {
    const { fetchImpl, calls } = createCfMock();
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: 'not-32-hex' },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.accountIdConfigured, false);
    assert.equal(res.capabilities.analytics.status, 'missing_account_id');
    assert.equal(res.capabilities.turnstile.status, 'missing_account_id');
    assert.equal(res.capabilities.zones.status, 'ok');
    assert.equal(res.capabilities.dns.status, 'ok');
    assert.equal(res.capabilities.waf.status, 'ok');
    assert.equal(res.capabilities.workers_routes.status, 'ok');
    assert.deepEqual(res.missingKeys, []);
    assert.equal(calls.some(c => c.pathname === '/client/v4/graphql'), false);
    assert.equal(calls.some(c => c.pathname.includes('/challenges/widgets')), false);
  }

  // Case E: Invalid / 404 explicit zoneId blocks zone-scoped checks while account checks still run
  {
    const { fetchImpl } = createCfMock({ zoneStatus: 404 });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      { cf_dns_zone_id: 'zone_nonexistent_404' },
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.capabilities.zones.status, 'invalid_zone');
    assert.equal(res.targetZone, null);
    assert.equal(res.capabilities.dns.status, 'blocked_by_zone');
    assert.equal(res.capabilities.waf.status, 'blocked_by_zone');
    assert.equal(res.capabilities.workers_routes.status, 'blocked_by_zone');
    assert.equal(res.capabilities.analytics.status, 'ok');
    assert.equal(res.capabilities.turnstile.status, 'ok');
    assert.deepEqual(res.missingKeys, []);
  }

  // Case F: Zone Read denied (403) reports zone:read in missingKeys and marks zone-scoped checks blocked_by_zone
  {
    const { fetchImpl } = createCfMock({
      zoneStatus: 403,
      analyticsErrors: [{ message: 'does not have permission to access this resource', extensions: { code: 'authz' } }]
    });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.capabilities.zones.status, 'denied');
    assert.equal(res.capabilities.analytics.status, 'denied');
    assert.equal(res.capabilities.dns.status, 'blocked_by_zone');
    assert.equal(res.capabilities.waf.status, 'blocked_by_zone');
    assert.equal(res.capabilities.workers_routes.status, 'blocked_by_zone');
    assert.deepEqual(res.missingKeys, ['zone:read', 'account_analytics:read']);
  }

  // Case G: Account-owned token (cfat_) reports tokenKind='account' and unsupportedByAccountToken=true with clear guidance
  {
    const { fetchImpl } = createCfMock({ turnstileStatus: 403 });
    const res = await checkCloudflareToken(
      { cloudflare_token: 'cfat_demo_account_token_placeholder_01', cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.success, true);
    assert.equal(res.tokenKind, 'account');
    assert.equal(res.capabilities.zones.status, 'ok');
    assert.equal(res.capabilities.turnstile.status, 'denied');
    assert.equal(res.capabilities.turnstile.ok, false);
    assert.equal(res.capabilities.turnstile.requiredKey, 'challenge_widgets:edit');
    assert.equal(res.capabilities.turnstile.unsupportedByAccountToken, true);
    assert.match(res.capabilities.turnstile.message, /账号级 Token（cfat_）.*用户级 Token/);
    assert.deepEqual(res.missingKeys, ['challenge_widgets:edit']);

    // turnstileService auto-setup mirrors passive cfat_ diagnostic when invoked directly
    const setupRes = await autoSetupCloudflareTurnstile({
      accountId: VALID_ACCOUNT_ID,
      token: 'cfat_demo_account_token_placeholder_01',
      fallbackHost: 'panel.example.com',
      fetchImpl
    });
    assert.equal(setupRes.ok, false);
    assert.equal(setupRes.code, 'turnstile_permission_denied');
    assert.equal(setupRes.unsupportedByAccountToken, true);
    assert.match(setupRes.message, /账号级 Token（cfat_）.*用户级 Token/);
  }

  // Case H: User token prefix (cfut_) and valid unprefixed token report tokenKind='user'; empty token reports 'unknown'
  {
    const { fetchImpl } = createCfMock();
    const cfutRes = await checkCloudflareToken(
      { cloudflare_token: 'cfut_demo_user_token_placeholder_01', cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(cfutRes.tokenKind, 'user');
    assert.equal(cfutRes.capabilities.turnstile.status, 'ok');

    const emptyRes = await checkCloudflareToken(
      { cloudflare_token: '', cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(emptyRes.tokenKind, 'unknown');
  }

  // Case I: Non-permission HTTP 400 on Turnstile preserves httpStatus and upstream Cloudflare detail
  {
    const { fetchImpl } = createCfMock({
      turnstileStatus: 400,
      turnstileErrors: [{ code: 10012, message: 'Invalid pagination parameter' }]
    });
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID },
      {},
      { panelHost: 'panel.example.com', fetchImpl }
    );
    assert.equal(res.tokenKind, 'user');
    assert.equal(res.capabilities.turnstile.status, 'error');
    assert.equal(res.capabilities.turnstile.httpStatus, 400);
    assert.match(res.capabilities.turnstile.message, /HTTP 400.*\[10012\].*Invalid pagination parameter/);
  }
});

test('Single master token convergence: DDNS/WAF default reuse, legacy dedicated token compat, ddns_test DNS probe, and portable backup exclusion', async () => {
  // 1. resolveDdnsToken defaults to reusing master cloudflare_token when reuse flag is omitted or true
  assert.equal(resolveDdnsToken({ cf_dns_token: '', cloudflare_token: DEMO_SAVED_TOKEN }), DEMO_SAVED_TOKEN);
  assert.equal(resolveDdnsToken({ cf_dns_token: '', cloudflare_token: DEMO_SAVED_TOKEN, cf_dns_reuse_cf_token: 'true' }), DEMO_SAVED_TOKEN);
  // Explicit opt-out still respected when no dedicated token
  assert.equal(resolveDdnsToken({ cf_dns_token: '', cloudflare_token: DEMO_SAVED_TOKEN, cf_dns_reuse_cf_token: 'false' }), '');
  assert.equal(resolveDdnsToken({ cf_dns_token: '', cloudflare_token: DEMO_SAVED_TOKEN, cf_dns_reuse_cf_token: false }), '');
  // Legacy dedicated cf_dns_token keeps 100% precedence even when reuse is explicitly false
  assert.equal(
    resolveDdnsToken({ cf_dns_token: 'legacy_dns_token', cloudflare_token: DEMO_SAVED_TOKEN, cf_dns_reuse_cf_token: 'false' }),
    'legacy_dns_token'
  );

  // 2. loadSiteSettings default for cf_dns_reuse_cf_token is 'true'
  clearSiteSettingsCache();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await db.prepare("DELETE FROM settings WHERE key = 'site_options'").run();
  const defaultSettings = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(defaultSettings.cf_dns_reuse_cf_token, 'true');

  // 3. testCloudflareDdnsConnection probes /dns_records even when no zoneId is provided
  {
    const { fetchImpl, calls } = createCfMock({ dnsStatus: 403 });
    const res = await testCloudflareDdnsConnection(
      { cloudflare_token: DEMO_SAVED_TOKEN, cf_dns_token: '', cf_dns_zone_id: '' },
      { fetchImpl }
    );
    assert.equal(res.ok, false);
    assert.ok(calls.some(c => c.pathname.endsWith('/dns_records')));
  }

  // 4. cfEdgeProtection seamlessly falls back to master cloudflare_token + cf_dns_zone_id
  {
    const { fetchImpl, calls } = createCfMock({ wafCustomStatus: 404, wafRateStatus: 404 });
    const preview = await runEdgeAction(
      {
        cloudflare_token: DEMO_SAVED_TOKEN,
        cf_dns_zone_id: 'zone_demo',
        cf_waf_token: '',
        cf_waf_zone_id: '',
        cf_waf_reuse_cf_token: 'true',
        cf_waf_panel_hosts: 'panel.example.com'
      },
      'panel.example.com',
      { action: 'cf_waf_preview' },
      fetchImpl
    );
    assert.equal(preview.success, true);
    assert.equal(preview.zoneName, 'example.com');
    assert.ok(calls.some(c => c.pathname === '/client/v4/zones/zone_demo' && c.auth === `Bearer ${DEMO_SAVED_TOKEN}`));
  }

  // 5. cloudflare_token is excluded from portable backup export/import
  assert.ok(SETTINGS_EXCLUDED_FIELDS.includes('cloudflare_token'));
  assert.equal(IMPORTABLE_SITE_FIELDS.includes('cloudflare_token'), false);
  assert.ok(IMPORTABLE_SITE_FIELDS.includes('cloudflare_account_id'));
});

test('静态发布检查独立于核心 6 项，区分 R2 未开通、拒绝与空规则', async () => {
  const { fetchImpl } = createCfMock();
  for (const status of [200, 400, 403]) {
    const result = await checkCloudflareToken({
      cloudflare_token: DEMO_SAVED_TOKEN, cloudflare_account_id: VALID_ACCOUNT_ID,
      cf_waf_panel_hosts: 'panel.example.com'
    }, {}, { fetchImpl: async (url, init) => {
      if (url.endsWith('/r2/buckets?per_page=1')) return Response.json(status === 200
        ? { success: true } : { errors: [{ code: status === 400 ? 10042 : 10000 }] }, { status });
      if (/http_request_(cache_settings|transform)\/entrypoint/.test(url)) return new Response(null, { status: 404 });
      return fetchImpl(url, init);
    } });
    assert.equal(result.allPassed, true);
    assert.equal(result.staticR2Ready, status === 200);
    assert.equal(result.r2NotEnabled, status === 400);
    assert.equal(result.capabilities.r2.status, ({ 200: 'ok', 400: 'not_enabled', 403: 'missing' })[status]);
    for (const key of ['r2', 'cache_rules', 'transform_rules']) assert.equal(result.capabilities[key].optional, true);
  }
});
