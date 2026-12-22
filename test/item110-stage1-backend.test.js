import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Miniflare } from 'miniflare';

import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { clearAllCaches } from '../src/utils/cache.js';
import {
  clearSiteSettingsCache,
  loadSiteSettings,
  saveSiteOptions,
  SETTINGS_EXCLUDED_FIELDS
} from '../src/utils/settings.js';
import { generateToken } from '../src/middleware/auth.js';
import { clearHarnessCaches, createApiToken } from '../src/services/harnessStorage.js';
import { getSettingsForHarness } from '../src/services/assetManager.js';
import {
  computeSecretFingerprint,
  isSecretMaskSentinel,
  maskSecretPreview
} from '../src/shared/secretMask.js';
import {
  isVisitorAllowedRequest,
  isVisitorOnlyHost,
  normalizeVisitorOnlyHosts,
  validateVisitorHostPolicy
} from '../src/shared/visitorHost.js';
import {
  assertStrictlyHostScoped,
  generateEdgeRules,
  generateVisitorEdgeRules,
  VISITOR_WAF_RULE_REF
} from '../src/services/cfEdgeRules.js';
import { runEdgeAction } from '../src/services/cfEdgeProtection.js';
import { checkCloudflareToken } from '../src/services/cfTokenCheck.js';

const miniflare = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: {
    ITEM110_DB: 'cfsmx-item110-stage1-db'
  }
});

const db = await miniflare.getD1Database('ITEM110_DB');

after(async () => {
  await miniflare.dispose();
});

const PANEL_ORIGIN = 'https://panel.example.com';
const VISITOR_ORIGIN = 'https://status.example.com';
const CROSS_ZONE_VISITOR = 'public.example.org';
const INGEST_HOST = 'ingest.example.com';
const ACCOUNT_ID_A = '0123456789abcdef0123456789abcdef';
const ACCOUNT_ID_B = 'fedcba9876543210fedcba9876543210';
const JWT_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DEMO_API_SECRET = 'demo_api_secret_item110_placeholder_9876';
const DEMO_CF_TOKEN = 'cfut_demo_cloudflare_token_placeholder_1234';
const DEMO_CF_TOKEN_ALT = 'cfut_demo_cloudflare_token_second_5678';
const DEMO_APP_PWD = 'app_secret_pass_item110_2026';
const DEMO_TG_TOKEN = '123456789:demo_telegram_bot_token_abcde';

function buildEnv(extra = {}) {
  return {
    API_SECRET: DEMO_API_SECRET,
    API_USER_NAME: 'admin',
    DB: db,
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === '/dashboard.html') {
          return new Response('<!doctype html><html><head><title>CFSMX</title></head><body>ok</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }
        if (p === '/static/app.js' || p === '/favicon.ico' || p === '/manifest.json') {
          return new Response(`asset:${p}`, { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      }
    },
    ...extra
  };
}

async function resetBaseSettings(overrides = {}) {
  clearAllCaches(db);
  clearHarnessCaches(db);
  clearSiteSettingsCache();
  await initDatabase(db);
  await db.prepare("DELETE FROM settings WHERE key = 'site_options'").run();
  await saveSiteOptions(db, {
    jwt_secret: JWT_SECRET,
    password: 'configured-hash-placeholder',
    is_public: 'true',
    visitor_only_hosts: '',
    agent_report_host: '',
    agent_report_path: '',
    cf_waf_panel_hosts: '',
    cloudflare_token: '',
    cloudflare_account_id: '',
    cf_token_check_cache: '',
    turnstile_enabled: 'false',
    turnstile_login_enabled: 'false',
    turnstile_site_key: '',
    turnstile_secret_key: '',
    turnstile_managed_widget: '',
    ...overrides
  });
  return loadSiteSettings(db, { forceRefresh: true });
}

// ============================================================================
// 1. secretMask.js unit tests
// ============================================================================

test('secretMask: maskSecretPreview & isSecretMaskSentinel cover empty, short, medium, long, URL, and legacy masks', async () => {
  assert.equal(maskSecretPreview(''), '');
  assert.equal(maskSecretPreview(null), '');
  assert.equal(maskSecretPreview('   '), '');
  assert.equal(maskSecretPreview('12345678'), '••••••');
  assert.equal(maskSecretPreview('123456789'), '12••••89');
  assert.equal(maskSecretPreview('123456789012345'), '12••••45');
  assert.equal(maskSecretPreview('1234567890123456'), '1234••••3456');
  assert.equal(maskSecretPreview('https://hooks.example.com/v1/secret99'), 'https://••••et99');
  assert.equal(maskSecretPreview('http://192.0.2.10/token/abcd'), 'http://••••abcd');

  assert.equal(isSecretMaskSentinel(''), false);
  assert.equal(isSecretMaskSentinel('plain_secret_value'), false);
  assert.equal(isSecretMaskSentinel('***configured***'), true);
  assert.equal(isSecretMaskSentinel('••••••'), true);
  assert.equal(isSecretMaskSentinel(maskSecretPreview(DEMO_CF_TOKEN)), true);
  assert.equal(isSecretMaskSentinel(maskSecretPreview('https://hooks.example.com/v1/secret99')), true);

  const fp = await computeSecretFingerprint(DEMO_CF_TOKEN);
  assert.match(fp, /^[a-f0-9]{16}$/);
  assert.equal(await computeSecretFingerprint(''), '');
});

// ============================================================================
// 2. Module 1: Visitor-only host validation (HTTP 422), routing isolation, zero-auth stripping
// ============================================================================

test('Module 1: visitor_only_hosts enforces FQDN format, Tier 0 self-lockout, 3-domain exclusion, and public-access conflict with HTTP 422', async () => {
  const sys = await resetBaseSettings({
    agent_report_host: INGEST_HOST,
    cf_waf_panel_hosts: 'ops.example.com'
  });
  const env = buildEnv();
  const adminJwt = await generateToken(env, sys);
  const { token: fullToken } = await createApiToken(db, { name: 'Visitor Full', scope: 'full' });

  // Unit assertions on shared validator
  assert.equal(normalizeVisitorOnlyHosts('Status.Example.com., status.example.com').value, 'status.example.com');
  assert.equal(normalizeVisitorOnlyHosts('https://status.example.com').code, 'invalid_visitor_only_host');
  assert.equal(normalizeVisitorOnlyHosts('*.example.com').code, 'invalid_visitor_only_host');
  assert.equal(normalizeVisitorOnlyHosts('192.0.2.10').code, 'invalid_visitor_only_host');
  assert.equal(normalizeVisitorOnlyHosts('localhost').code, 'invalid_visitor_only_host');
  assert.equal(
    normalizeVisitorOnlyHosts(Array.from({ length: 11 }, (_, i) => `v${i}.example.com`)).code,
    'invalid_visitor_only_host'
  );
  assert.equal(
    validateVisitorHostPolicy({ visitorHostsRaw: 'panel.example.com', currentHost: 'panel.example.com' }).code,
    'visitor_host_self_lockout'
  );
  assert.equal(
    validateVisitorHostPolicy({ visitorHostsRaw: INGEST_HOST, currentHost: 'panel.example.com', agentReportHost: INGEST_HOST }).code,
    'visitor_host_conflict'
  );
  assert.equal(
    validateVisitorHostPolicy({ visitorHostsRaw: 'ops.example.com', currentHost: 'panel.example.com', wafPanelHostsRaw: 'ops.example.com' }).code,
    'visitor_host_conflict'
  );
  assert.equal(
    validateVisitorHostPolicy({ visitorHostsRaw: 'status.example.com', currentHost: 'panel.example.com', isPublic: 'false' }).code,
    'visitor_host_requires_public'
  );

  const saveAdmin = (settings) => worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'save_settings', settings })
  }), env, { waitUntil() {} });

  const patchRest = (body) => worker.fetch(new Request(`${PANEL_ORIGIN}/api/v1/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fullToken}` },
    body: JSON.stringify(body)
  }), env, { waitUntil() {} });

  // Admin save_settings 422 codes
  for (const [payload, expectedCode] of [
    [{ visitor_only_hosts: 'bad://host' }, 'invalid_visitor_only_host'],
    [{ visitor_only_hosts: 'panel.example.com' }, 'visitor_host_self_lockout'],
    [{ visitor_only_hosts: INGEST_HOST }, 'visitor_host_conflict'],
    [{ visitor_only_hosts: 'ops.example.com' }, 'visitor_host_conflict'],
    [{ visitor_only_hosts: 'status.example.com', is_public: 'false' }, 'visitor_host_requires_public']
  ]) {
    const res = await saveAdmin(payload);
    assert.equal(res.status, 422, `save_settings expected 422 for ${expectedCode}`);
    const json = await res.json();
    assert.equal(json.code, expectedCode);

    const restRes = await patchRest(payload);
    assert.equal(restRes.status, 422, `PATCH /api/v1/settings expected 422 for ${expectedCode}`);
    const restJson = await restRes.json();
    assert.equal(restJson.error.code, expectedCode);
  }

  // Save valid visitor_only_hosts -> 200
  const okSave = await saveAdmin({ visitor_only_hosts: 'Status.Example.com, public.example.org' });
  assert.equal(okSave.status, 200);

  // Reverse edit: disabling is_public while visitor_only_hosts is set -> 422 visitor_host_requires_public
  const disablePub = await saveAdmin({ is_public: 'false' });
  assert.equal(disablePub.status, 422);
  assert.equal((await disablePub.json()).code, 'visitor_host_requires_public');

  // Reverse edit: setting cf_waf_panel_hosts to collide with existing visitor_only_hosts -> 422 visitor_host_conflict
  const collidePanel = await patchRest({ cf_waf_panel_hosts: 'status.example.com' });
  assert.equal(collidePanel.status, 422);
  assert.equal((await collidePanel.json()).error.code, 'visitor_host_conflict');

  // Excluded from portable export
  assert.ok(SETTINGS_EXCLUDED_FIELDS.includes('visitor_only_hosts'));
  assert.ok(SETTINGS_EXCLUDED_FIELDS.includes('cf_token_check_cache'));
  assert.ok(SETTINGS_EXCLUDED_FIELDS.includes('turnstile_managed_widget'));
});

test('Module 1: visitor-only host enforces strict 404 isolation and strips all admin/API/App/WS auth credentials', async (t) => {
  const sys = await resetBaseSettings({
    visitor_only_hosts: 'status.example.com',
    agent_report_path: '/u/CustomSecretPath99',
    app_password: DEMO_APP_PWD,
    is_public: 'true'
  });

  // Seed one public server and one hidden server
  const publicId = '11111111-1111-4111-8111-111111111111';
  const hiddenId = '22222222-2222-4222-8222-222222222222';
  await db.prepare(`DELETE FROM servers`).run();
  await db.prepare(`
    INSERT INTO servers (id, name, server_group, is_hidden, history_partition_id, timestamp)
    VALUES (?, 'Public Node', 'Default', '0', 1, ?), (?, 'Hidden Secret Node', 'Default', '1', 2, ?)
  `).bind(publicId, Date.now(), hiddenId, Date.now()).run();

  const forwardedWs = [];
  const env = buildEnv({
    METRICS_BROADCASTER: {
      idFromName: () => 'global',
      get: () => ({
        fetch: async (req) => {
          const u = new URL(req.url);
          forwardedWs.push({
            pathname: u.pathname,
            search: u.search,
            view: req.headers.get('X-CFSMX-View'),
            authenticated: req.headers.get('X-CFSMX-Authenticated'),
            cookie: req.headers.get('Cookie'),
            auth: req.headers.get('Authorization'),
            appPwd: req.headers.get('X-App-Password'),
            apiKey: req.headers.get('X-API-Key')
          });
          if (u.pathname === '/ws') return { status: 101, headers: new Headers() };
          return Response.json({ updates: [] });
        }
      })
    }
  });

  const adminJwt = await generateToken(env, sys);
  const { token: fullToken } = await createApiToken(db, { name: 'Visitor Strip', scope: 'full' });

  const authHeaders = {
    Authorization: `Bearer ${adminJwt}`,
    Cookie: `cfsmx_auth=${adminJwt}`,
    'X-App-Password': DEMO_APP_PWD,
    'X-API-Key': fullToken
  };

  // 1. Blocked paths MUST all return 404 on visitor host (even with valid admin credentials!)
  const blockedRequests = [
    ['GET', '/admin'],
    ['GET', '/admin/'],
    ['GET', '/admin/settings'],
    ['POST', '/admin/api'],
    ['GET', '/admin/assets/chunk.js'],
    ['GET', '/api/v1/servers'],
    ['POST', '/mcp'],
    ['POST', '/api/mcp'],
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/openid-configuration'],
    ['GET', '/oauth/authorize'],
    ['GET', '/__do/health'],
    ['GET', '/install-agent.sh'],
    ['GET', '/install-agent.ps1'],
    ['POST', '/api/theme_options'],
    ['POST', '/updateDatabase'],
    ['POST', '/clearHistory'],
    ['POST', '/update'],
    ['POST', '/u/CustomSecretPath99'],
    ['POST', '/api/servers']
  ];
  for (const [method, path] of blockedRequests) {
    const res = await worker.fetch(new Request(`${VISITOR_ORIGIN}${path}`, {
      method,
      headers: authHeaders
    }), env, { waitUntil() {} });
    assert.equal(res.status, 404, `visitor host must return 404 for ${method} ${path}`);
  }

  // 2. Allowed static & page paths succeed on visitor host
  for (const path of ['/', '/static/app.js', '/favicon.ico', '/manifest.json']) {
    const res = await worker.fetch(new Request(`${VISITOR_ORIGIN}${path}`), env, { waitUntil() {} });
    assert.equal(res.status, 200, `visitor host should allow GET ${path}`);
  }

  // 3. GET /api/config on visitor host returns visitor_only: true & forces authorization: false
  const cfgRes = await worker.fetch(new Request(`${VISITOR_ORIGIN}/api/config`, {
    headers: authHeaders
  }), env, { waitUntil() {} });
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.visitor_only, true);
  assert.equal(cfg.authorization, false);
  assert.equal(cfg.last_workers_version, undefined);

  // 4. GET /api/servers strips admin/app auth -> hidden node NEVER exposed
  const serversRes = await worker.fetch(new Request(`${VISITOR_ORIGIN}/api/servers`, {
    headers: authHeaders
  }), env, { waitUntil() {} });
  assert.equal(serversRes.status, 200);
  const serversData = await serversRes.json();
  assert.equal(serversData.servers.length, 1);
  assert.equal(serversData.servers[0].id, publicId);

  // 5. GET /api/server?id=<hiddenId> returns 404 on visitor host even with admin JWT
  const hiddenRes = await worker.fetch(new Request(`${VISITOR_ORIGIN}/api/server?id=${hiddenId}`, {
    headers: authHeaders
  }), env, { waitUntil() {} });
  assert.equal(hiddenRes.status, 404);

  // 超过 24 小时的预设与非预设窗口均应先按游客权限拒绝。
  for (const hours of [25, 48]) {
    const longHistRes = await worker.fetch(new Request(`${VISITOR_ORIGIN}/api/history/all?id=${publicId}&hours=${hours}`, {
      headers: authHeaders
    }), env, { waitUntil() {} });
    assert.equal(longHistRes.status, 401);
  }

  // 7. GET /api/ws strips ?token= and auth headers and forces X-CFSMX-View: public, X-CFSMX-Authenticated: 0
  const wsRes = await worker.fetch(new Request(`${VISITOR_ORIGIN}/api/ws?token=${encodeURIComponent(adminJwt)}`, {
    headers: { ...authHeaders, Upgrade: 'websocket' }
  }), env, { waitUntil() {} });
  assert.equal(wsRes.status, 101);
  const wsForward = forwardedWs.find(x => x.pathname === '/ws');
  assert.ok(wsForward);
  assert.equal(wsForward.search.includes('token='), false);
  assert.equal(wsForward.view, 'public');
  assert.equal(wsForward.authenticated, '0');
  assert.equal(wsForward.cookie, null);
  assert.equal(wsForward.auth, null);
  assert.equal(wsForward.appPwd, null);
  assert.equal(wsForward.apiKey, null);

  // 8. Pure helper checks
  assert.equal(isVisitorOnlyHost('status.example.com', { visitor_only_hosts: 'status.example.com' }), true);
  assert.equal(isVisitorOnlyHost('panel.example.com', { visitor_only_hosts: 'status.example.com' }), false);
  assert.equal(isVisitorAllowedRequest('GET', '/assets/index.js'), true);
  assert.equal(isVisitorAllowedRequest('GET', '/admin/assets/admin.js'), false);
});

test('Module 1: cf_visitor_route_provision & tightened Edge WAF handle same-zone and cross-zone visitor hosts cleanly', async () => {
  const zonesByName = {
    'example.com': { id: 'zone_primary', name: 'example.com' },
    'example.org': { id: 'zone_other', name: 'example.org' }
  };

  // 1. Edge rule generation separates visitor allowlist from panel allowlist
  const { custom, rate } = generateEdgeRules(
    {
      cf_waf_panel_hosts: 'panel.example.com',
      agent_report_host: INGEST_HOST,
      visitor_only_hosts: `status.example.com,${CROSS_ZONE_VISITOR}`
    },
    'panel.example.com',
    'example.com'
  );
  const visitorRule = custom.find(r => r.ref === VISITOR_WAF_RULE_REF);
  assert.ok(visitorRule, 'same-zone visitor host must generate cfsmx_visitor_path_allowlist');
  assertStrictlyHostScoped(visitorRule, ['status.example.com']);
  for (const prefix of ['/flags/', '/os-icons/']) {
    assert.ok(isVisitorAllowedRequest('GET', prefix + 'demo.svg'));
    assert.ok(visitorRule.expression.includes(prefix));
  }
  assert.equal(visitorRule.expression.includes('/admin'), false);
  assert.equal(visitorRule.expression.includes('/api/v1'), false);
  assert.equal(visitorRule.expression.includes('/mcp'), false);
  assert.equal(visitorRule.expression.includes(CROSS_ZONE_VISITOR), false, 'cross-zone visitor must not be written into primary zone');
  assert.ok(rate[0].expression.includes('"status.example.com"'));
  assert.equal(rate[0].expression.includes(CROSS_ZONE_VISITOR), false);

  // Cross-zone standalone generator
  const crossRules = generateVisitorEdgeRules([CROSS_ZONE_VISITOR], { cf_waf_rate_limit_10s: '45' }, 'example.org');
  assert.equal(crossRules.custom.length, 2);
  assert.equal(crossRules.rate.length, 1);
  assertStrictlyHostScoped(crossRules.custom[1], [CROSS_ZONE_VISITOR]);
  assert.ok(crossRules.rate[0].expression.includes('cf.worker.upstream_zone ne "example.org"'));

  // 2. cf_visitor_route_provision across 2 zones + conflict hard-block
  const writes = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    if (method !== 'GET') writes.push({ method, pathname: u.pathname, body });

    if (u.pathname === '/client/v4/zones') {
      const name = u.searchParams.get('name');
      const z = zonesByName[name];
      return Response.json({ success: true, result: z ? [z] : [] });
    }
    if (u.pathname === '/client/v4/zones/zone_primary') {
      return Response.json({ success: true, result: zonesByName['example.com'] });
    }
    if (u.pathname.endsWith('/dns_records') && method === 'GET') {
      return Response.json({ success: true, result: [] });
    }
    if (u.pathname.endsWith('/workers/routes') && method === 'GET') {
      // Simulate a route conflict on public.example.org owned by another worker
      if (u.pathname.includes('zone_other')) {
        return Response.json({
          success: true,
          result: [{ pattern: `${CROSS_ZONE_VISITOR}/*`, script: 'another-worker' }]
        });
      }
      return Response.json({ success: true, result: [] });
    }
    if (u.pathname.endsWith('/entrypoint') && method === 'GET') {
      return Response.json({ success: true, result: { rules: [] } });
    }
    return Response.json({ success: true, result: {} });
  };

  const provRes = await runEdgeAction(
    {
      cloudflare_token: DEMO_CF_TOKEN,
      visitor_only_hosts: `status.example.com,${CROSS_ZONE_VISITOR}`
    },
    'panel.example.com',
    { action: 'cf_visitor_route_provision' },
    fetcher
  );
  assert.equal(provRes.success, false, 'partial failure when second host has route_conflict');
  assert.equal(provRes.results.length, 2);
  assert.equal(provRes.results[0].ok, true);
  assert.equal(provRes.results[0].zoneName, 'example.com');
  assert.equal(provRes.results[0].dnsAction, 'created');
  assert.equal(provRes.results[0].routeAction, 'created');
  assert.equal(provRes.results[1].ok, false);
  assert.equal(provRes.results[1].zoneName, 'example.org');
  assert.equal(provRes.results[1].error, 'route_conflict');
  // Conflict must NEVER write DNS or route for the conflicting host
  assert.equal(writes.some(w => w.pathname.includes('zone_other')), false);

  // 3. Cross-zone cf_waf_apply succeeds for primary zone AND groups cross-zone visitor into visitorZones without zone_mismatch
  writes.length = 0;
  const applyRes = await runEdgeAction(
    {
      cloudflare_token: DEMO_CF_TOKEN,
      cf_waf_panel_hosts: 'panel.example.com',
      visitor_only_hosts: `status.example.com,${CROSS_ZONE_VISITOR}`
    },
    'panel.example.com',
    { action: 'cf_waf_apply' },
    fetcher
  );
  assert.equal(applyRes.success, true);
  assert.equal(applyRes.zoneName, 'example.com');
  assert.equal(applyRes.visitorZones.length, 1);
  assert.equal(applyRes.visitorZones[0].zoneName, 'example.org');
  assert.equal(applyRes.visitorZones[0].success, true);
  assert.ok(writes.some(w => w.pathname.includes('/zones/zone_primary/rulesets/phases/http_request_firewall_custom/entrypoint')));
  assert.ok(writes.some(w => w.pathname.includes('/zones/zone_other/rulesets/phases/http_request_firewall_custom/entrypoint')));
});

// ============================================================================
// 3. Module 2: Account ID Auto-Discovery + persist:true + Cache Invalidation
// ============================================================================

test('Module 2: Account ID auto-discovery (single, multi, /accounts fallback) + cf_token_check persist:true & cache invalidation', async (t) => {
  const sys = await resetBaseSettings({
    cloudflare_token: 'cfut_original_saved_token_999999',
    cf_dns_token: 'legacy_split_dns_token_0000',
    cf_waf_token: 'legacy_split_waf_token_0000'
  });
  const env = buildEnv();
  const adminJwt = await generateToken(env, sys);

  // Case A: Single account auto-discovered from zone.account
  {
    const fetchSingle = async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.pathname === '/client/v4/zones') {
        return Response.json({
          success: true,
          result: [{ id: 'z1', name: 'example.com', account: { id: ACCOUNT_ID_A, name: 'Primary Acct' } }]
        });
      }
      if (u.pathname === '/client/v4/graphql') {
        const body = JSON.parse(init.body);
        assert.equal(body.variables.accountTag, ACCOUNT_ID_A);
        return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } });
      }
      if (u.pathname === `/client/v4/accounts/${ACCOUNT_ID_A}/challenges/widgets`) {
        assert.equal(u.searchParams.get('per_page'), '5');
        return Response.json({ success: true, result: [] });
      }
      if (u.pathname.endsWith('/entrypoint')) return Response.json({ success: true, result: { rules: [] } });
      return Response.json({ success: true, result: [] });
    };

    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_CF_TOKEN, cloudflare_account_id: '' },
      {},
      { panelHost: 'panel.example.com', fetchImpl: fetchSingle }
    );
    assert.equal(res.resolvedAccountId, ACCOUNT_ID_A);
    assert.equal(res.accountSelectionRequired, false);
    assert.deepEqual(res.discoveredAccounts, [{ id: ACCOUNT_ID_A, name: 'Primary Acct' }]);
    assert.equal(res.capabilities.analytics.ok, true);
    assert.equal(res.capabilities.turnstile.ok, true);
    assert.equal(res.allPassed, true);
  }

  // Case B: Multi-account requires selection when none saved; reuses saved when in list
  {
    const fetchMulti = async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/client/v4/zones') {
        return Response.json({
          success: true,
          result: [
            { id: 'z1', name: 'example.com', account: { id: ACCOUNT_ID_A, name: 'Acct A' } },
            { id: 'z2', name: 'example.org', account: { id: ACCOUNT_ID_B, name: 'Acct B' } }
          ]
        });
      }
      if (u.pathname === '/client/v4/graphql') {
        return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } });
      }
      if (u.pathname.endsWith('/entrypoint')) return Response.json({ success: true, result: { rules: [] } });
      return Response.json({ success: true, result: [] });
    };

    const needPick = await checkCloudflareToken(
      { cloudflare_token: DEMO_CF_TOKEN, cloudflare_account_id: '' },
      {},
      { panelHost: 'panel.example.com', fetchImpl: fetchMulti }
    );
    assert.equal(needPick.accountSelectionRequired, true);
    assert.equal(needPick.resolvedAccountId, '');
    assert.equal(needPick.discoveredAccounts.length, 2);
    assert.equal(needPick.capabilities.analytics.status, 'missing_account_id');

    const withSaved = await checkCloudflareToken(
      { cloudflare_token: DEMO_CF_TOKEN, cloudflare_account_id: ACCOUNT_ID_B },
      {},
      { panelHost: 'panel.example.com', fetchImpl: fetchMulti }
    );
    assert.equal(withSaved.accountSelectionRequired, false);
    assert.equal(withSaved.resolvedAccountId, ACCOUNT_ID_B);
    assert.equal(withSaved.capabilities.analytics.ok, true);
  }

  // Case C: Empty /zones falls back to GET /accounts?per_page=20 (403 degrades silently)
  {
    let hitAccounts = false;
    const fetchEmptyZones = async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/client/v4/zones') return Response.json({ success: true, result: [] });
      if (u.pathname === '/client/v4/accounts') {
        hitAccounts = true;
        assert.equal(u.searchParams.get('per_page'), '20');
        return Response.json({ success: true, result: [{ id: ACCOUNT_ID_A, name: 'Fallback Acct' }] });
      }
      if (u.pathname === '/client/v4/graphql') {
        return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } });
      }
      return Response.json({ success: true, result: [] });
    };
    const res = await checkCloudflareToken(
      { cloudflare_token: DEMO_CF_TOKEN, cloudflare_account_id: '' },
      {},
      { fetchImpl: fetchEmptyZones }
    );
    assert.equal(hitAccounts, true);
    assert.equal(res.resolvedAccountId, ACCOUNT_ID_A);
    assert.equal(res.capabilities.analytics.ok, true);
  }

  // Case D: End-to-end POST /admin/api cf_token_check persist:true -> invalid token does NOT overwrite D1, valid token persists & clears split tokens
  let mode = 'invalid';
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(String(url));
    if (mode === 'invalid') {
      return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 401 });
    }
    if (mode === 'multi' && u.pathname === '/client/v4/zones') {
      return Response.json({ success: true, result: [
        { id: 'z2', name: 'example.com', account: { id: ACCOUNT_ID_B, name: 'Demo B' } },
        { id: 'z3', name: 'example.org', account: { id: 'c'.repeat(32), name: 'Demo C' } }
      ] });
    }
    if (u.pathname === '/client/v4/zones') {
      return Response.json({
        success: true,
        result: [{ id: 'z1', name: 'example.com', account: { id: ACCOUNT_ID_A, name: 'Primary Acct' } }]
      });
    }
    if (u.pathname === '/client/v4/graphql') {
      return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } });
    }
    if (u.pathname.endsWith('/entrypoint')) return Response.json({ success: true, result: { rules: [] } });
    return Response.json({ success: true, result: [] });
  });

  const postAdmin = (body) => worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify(body)
  }), env, { waitUntil() {} });

  // Invalid token with persist:true must NOT overwrite existing D1 token
  const invalidRes = await (await postAdmin({
    action: 'cf_token_check',
    cloudflare_token: 'cfut_bad_invalid_token_0000',
    persist: true
  })).json();
  assert.equal(invalidRes.tokenInvalid, true);
  assert.equal(invalidRes.persisted, false);
  const afterInvalid = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(afterInvalid.cloudflare_token, 'cfut_original_saved_token_999999');

  // Valid token with persist:true saves new token, clears cf_dns_token/cf_waf_token, saves auto-discovered accountId & cache
  mode = 'valid';
  const validRes = await (await postAdmin({
    action: 'cf_token_check',
    cloudflare_token: DEMO_CF_TOKEN,
    persist: true
  })).json();
  assert.equal(validRes.persisted, true);
  assert.equal(validRes.resolvedAccountId, ACCOUNT_ID_A);
  assert.equal(validRes.cloudflare_token_masked, maskSecretPreview(DEMO_CF_TOKEN));
  assert.equal(validRes.cf_token_check_cache.stale, false);
  assert.equal(JSON.stringify(validRes).includes(DEMO_CF_TOKEN), false, 'response must never echo plaintext token');

  const stored = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(stored.cloudflare_token, DEMO_CF_TOKEN);
  assert.equal(stored.cloudflare_account_id, ACCOUNT_ID_A);
  assert.equal(stored.cf_dns_token, '');
  assert.equal(stored.cf_waf_token, '');
  assert.equal(stored.cf_token_check_cache.includes(DEMO_CF_TOKEN), false, 'D1 cache must never contain plaintext token');

  // get_settings returns valid cache with stale:false
  const get1 = await (await postAdmin({ action: 'get_settings' })).json();
  assert.ok(get1.settings.cf_token_check_cache);
  assert.equal(get1.settings.cf_token_check_cache.stale, false);
  assert.equal(get1.settings.cf_token_check_cache.allPassed, true);

  // 切换到不含原绑定账户的多账户 Token，重载后仍须提供候选并保持待选。
  mode = 'multi';
  const pending = await (await postAdmin({
    action: 'cf_token_check', cloudflare_token: DEMO_CF_TOKEN_ALT, persist: true
  })).json();
  assert.equal(pending.accountSelectionRequired, true);
  const reloaded = await (await postAdmin({ action: 'get_settings' })).json();
  assert.equal(reloaded.settings.cloudflare_account_id, '');
  assert.deepEqual(reloaded.settings.cf_token_check_cache.discoveredAccounts, pending.discoveredAccounts);

  // Modifying cloudflare_token via save_settings clears cf_token_check_cache
  const saveNewTok = await postAdmin({
    action: 'save_settings',
    settings: { cloudflare_token: DEMO_CF_TOKEN }
  });
  assert.equal(saveNewTok.status, 200);
  const get2 = await (await postAdmin({ action: 'get_settings' })).json();
  assert.equal(get2.settings.cf_token_check_cache, null);
});

// ============================================================================
// 4. Module 3: Turnstile Single Master Switch Lifecycle (persist + visitor merge + inspect + disable/delete)
// ============================================================================

test('Module 3: Turnstile persist:true merges visitor_only_hosts via PUT, never leaks secret, inspects otherDomains, and deletes remote widget cleanly', async (t) => {
  const sys = await resetBaseSettings({
    cloudflare_account_id: ACCOUNT_ID_A,
    cloudflare_token: DEMO_CF_TOKEN,
    visitor_only_hosts: 'status.example.com'
  });
  const env = buildEnv();
  const adminJwt = await generateToken(env, sys);

  const widgets = new Map([
    ['0x4AAAAAAA_existing_panel', {
      sitekey: '0x4AAAAAAA_existing_panel',
      secret: '0x4AAAAAAA_existing_secret_val',
      name: 'CFSMX Existing',
      domains: ['panel.example.com', 'blog.example.com'],
      mode: 'managed',
      region: 'world'
    }]
  ]);
  const cfCalls = [];
  let deleteMode = 'ok';

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    cfCalls.push({ method, pathname: u.pathname, body });

    const base = `/client/v4/accounts/${ACCOUNT_ID_A}/challenges/widgets`;
    if (u.pathname === base && method === 'GET') {
      const result = [...widgets.values()].map(({ secret: _omit, ...summary }) => summary);
      return Response.json({ success: true, result });
    }
    const itemMatch = u.pathname.match(new RegExp(`^${base}/([^/]+)$`));
    if (itemMatch) {
      const sk = decodeURIComponent(itemMatch[1]);
      if (method === 'GET') {
        const w = widgets.get(sk);
        return w
          ? Response.json({ success: true, result: w })
          : Response.json({ success: false, errors: [{ message: 'Not found' }] }, { status: 404 });
      }
      if (method === 'PUT') {
        const w = widgets.get(sk);
        const updated = { ...w, ...body, sitekey: sk };
        widgets.set(sk, updated);
        const { secret: _omit, ...withoutSecret } = updated;
        return Response.json({ success: true, result: withoutSecret });
      }
      if (method === 'DELETE') {
        if (deleteMode === 'deny') {
          return Response.json({ success: false, errors: [{ code: 9109, message: 'Forbidden' }] }, { status: 403 });
        }
        if (!widgets.has(sk)) {
          return Response.json({ success: false, errors: [{ message: 'Not found' }] }, { status: 404 });
        }
        widgets.delete(sk);
        return Response.json({ success: true, result: { sitekey: sk } });
      }
    }
    return Response.json({ success: false, errors: [{ message: 'Unhandled' }] }, { status: 404 });
  });

  const postAdmin = (body) => worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify(body)
  }), env, { waitUntil() {} });

  // 1. turnstile_auto_setup with includeVisitorHosts:true + persist:true updates existing widget via PUT & saves D1
  const setupRes = await (await postAdmin({
    action: 'turnstile_auto_setup',
    includeVisitorHosts: true,
    scope: 'login',
    persist: true
  })).json();
  assert.equal(setupRes.success, true);
  assert.equal(setupRes.persisted, true);
  assert.equal(setupRes.action, 'updated');
  assert.equal(setupRes.sitekey, '0x4AAAAAAA_existing_panel');
  assert.equal(setupRes.secret, undefined, 'must NEVER return plaintext secret');
  assert.equal(setupRes.secretMasked, maskSecretPreview('0x4AAAAAAA_existing_secret_val'));
  assert.deepEqual(setupRes.domains, ['panel.example.com', 'blog.example.com', 'status.example.com']);
  assert.ok(cfCalls.some(c => c.method === 'PUT' && c.pathname.endsWith('/0x4AAAAAAA_existing_panel')));

  const storedAfterSetup = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(storedAfterSetup.turnstile_site_key, '0x4AAAAAAA_existing_panel');
  assert.equal(storedAfterSetup.turnstile_secret_key, '0x4AAAAAAA_existing_secret_val');
  assert.equal(storedAfterSetup.turnstile_login_enabled, 'true');
  assert.equal(storedAfterSetup.turnstile_enabled, 'false');

  // 2. turnstile_inspect_widget detects otherDomains ('blog.example.com') not belonging to panel or visitor hosts
  const inspectRes = await (await postAdmin({ action: 'turnstile_inspect_widget' })).json();
  assert.equal(inspectRes.success, true);
  assert.equal(inspectRes.configured, true);
  assert.equal(inspectRes.remoteChecked, true);
  assert.equal(inspectRes.remoteExists, true);
  assert.deepEqual(inspectRes.otherDomains, ['blog.example.com']);

  // 3. turnstile_disable_and_delete with remote failure keeps D1 intact and offers canForceLocalOnly
  deleteMode = 'deny';
  const failDelRes = await (await postAdmin({ action: 'turnstile_disable_and_delete' })).json();
  assert.equal(failDelRes.success, false);
  assert.equal(failDelRes.remoteDeleteFailed, true);
  assert.equal(failDelRes.canForceLocalOnly, true);
  assert.equal((await loadSiteSettings(db, { forceRefresh: true })).turnstile_site_key, '0x4AAAAAAA_existing_panel');

  // 4. turnstile_disable_and_delete succeeds on remote delete & clears D1
  deleteMode = 'ok';
  const okDelRes = await (await postAdmin({ action: 'turnstile_disable_and_delete' })).json();
  assert.equal(okDelRes.success, true);
  assert.equal(okDelRes.disabled, true);
  assert.equal(okDelRes.remoteDeleted, true);
  assert.equal(okDelRes.remoteNotFound, false);
  const storedAfterDel = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(storedAfterDel.turnstile_site_key, '');
  assert.equal(storedAfterDel.turnstile_secret_key, '');
  assert.equal(storedAfterDel.turnstile_managed_widget, '');
  assert.equal(storedAfterDel.turnstile_enabled, 'false');
  assert.equal(storedAfterDel.turnstile_login_enabled, 'false');

  // 5. Re-bind a non-existent sitekey -> DELETE gets 404 -> treated as idempotent success
  await saveSiteOptions(db, {
    turnstile_site_key: '0x4AAAAAAA_gone_404',
    turnstile_secret_key: '0x4AAAAAAA_gone_sec',
    turnstile_login_enabled: 'true'
  });
  const del404Res = await (await postAdmin({ action: 'turnstile_disable_and_delete' })).json();
  assert.equal(del404Res.success, true);
  assert.equal(del404Res.remoteDeleted, true);
  assert.equal(del404Res.remoteNotFound, true);
});

// ============================================================================
// 5. Module 4: End-to-End Masking + Sentinel Preservation + get_agent_install_command
// ============================================================================

test('旧版 Webhook 地址和请求头在管理端与只读接口均脱敏，回传掩码保留原值', async () => {
  const legacy = {
    notification_webhook_url: 'https://example.com/demo_token_placeholder',
    notification_webhook_headers: '{"X-Key":"demo_token_placeholder"}'
  };
  const sys = await resetBaseSettings(legacy);
  const env = buildEnv();
  const adminJwt = await generateToken(env, sys);
  const post = body => worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify(body)
  }), env, { waitUntil() {} });
  const admin = await (await post({ action: 'get_settings' })).json();
  const reader = await getSettingsForHarness(env, { authenticated: true, canRead: true });
  const masked = {};
  for (const [key, raw] of Object.entries(legacy)) {
    masked[key] = maskSecretPreview(raw);
    assert.equal(admin.settings[key], masked[key]);
    assert.equal(reader.settings[key], masked[key]);
  }
  assert.equal(JSON.stringify([admin, reader]).includes('demo_token_placeholder'), false);
  assert.equal((await post({ action: 'save_settings', settings: { ...masked, site_title: 'Demo' } })).status, 200);
  const stored = await loadSiteSettings(db, { forceRefresh: true });
  for (const [key, raw] of Object.entries(legacy)) assert.equal(stored[key], raw);
});

test('Module 4: get_settings removes plaintext api_secret & masks all secrets; sentinel saves preserve D1; get_agent_install_command masks preview and reveals on demand', async () => {
  const sys = await resetBaseSettings({
    static_visitor_put_token: 'demo_token_placeholder',
    cloudflare_token: DEMO_CF_TOKEN,
    turnstile_site_key: '0x4AAAAAAA_site_1',
    turnstile_secret_key: '0x4AAAAAAA_turnstile_secret_9999',
    turnstile_login_enabled: 'true',
    tg_bot_token: DEMO_TG_TOKEN,
    cf_dns_token: 'cf_dns_secret_token_abcd1234',
    cf_waf_token: 'cf_waf_secret_token_efgh5678',
    app_password: DEMO_APP_PWD,
    agent_report_host: INGEST_HOST,
    agent_report_path: '/u/HiddenIngestPath22',
    ua: 'custom-probe-ua'
  });

  const serverId = '33333333-3333-4333-8333-333333333333';
  await db.prepare('DELETE FROM servers').run();
  await db.prepare(`
    INSERT INTO servers (id, name, server_group, auto_update, history_partition_id, timestamp)
    VALUES (?, 'Edge Node', 'Default', '1', 1, ?)
  `).bind(serverId, Date.now()).run();

  const env = buildEnv();
  const adminJwt = await generateToken(env, sys);

  const postAdmin = (body) => worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify(body)
  }), env, { waitUntil() {} });

  // 1. get_settings MUST contain ZERO plaintext secrets and MUST NOT expose api_secret
  const getRes = await postAdmin({ action: 'get_settings' });
  assert.equal(getRes.status, 200);
  const rawText = await getRes.text();
  for (const secret of [
    'demo_token_placeholder',
    DEMO_API_SECRET,
    DEMO_CF_TOKEN,
    '0x4AAAAAAA_turnstile_secret_9999',
    DEMO_TG_TOKEN,
    'cf_dns_secret_token_abcd1234',
    'cf_waf_secret_token_efgh5678',
    DEMO_APP_PWD
  ]) {
    assert.equal(rawText.includes(secret), false, `get_settings must NEVER leak plaintext secret: ${secret}`);
  }
  const getJson = JSON.parse(rawText);
  assert.equal('api_secret' in getJson, false, 'get_settings must completely remove plaintext api_secret field');
  assert.equal(getJson.api_secret_masked, maskSecretPreview(DEMO_API_SECRET));
  assert.equal(getJson.api_secret_configured, true);
  assert.equal(getJson.settings.static_visitor_put_token, maskSecretPreview('demo_token_placeholder'));
  assert.equal(getJson.settings.cloudflare_token, maskSecretPreview(DEMO_CF_TOKEN));
  assert.equal(getJson.settings.turnstile_secret_key, maskSecretPreview('0x4AAAAAAA_turnstile_secret_9999'));
  assert.equal(getJson.settings.app_password, maskSecretPreview(DEMO_APP_PWD));
  assert.equal(getJson.settings.secret_configured.cloudflare_token, true);
  assert.equal(getJson.settings.secret_configured.app_password, true);

  // 2. Echoing masked sentinels back to save_settings preserves all D1 secrets (including Turnstile enabled check!)
  const saveSentinelRes = await postAdmin({
    action: 'save_settings',
    settings: {
      site_title: 'Updated With Masked Echo',
      static_visitor_put_token: getJson.settings.static_visitor_put_token,
      cloudflare_token: getJson.settings.cloudflare_token,
      turnstile_enabled: 'true',
      turnstile_site_key: '0x4AAAAAAA_site_1',
      turnstile_secret_key: getJson.settings.turnstile_secret_key,
      tg_bot_token: getJson.settings.tg_bot_token,
      cf_dns_token: getJson.settings.cf_dns_token,
      cf_waf_token: getJson.settings.cf_waf_token,
      app_password: getJson.settings.app_password
    }
  });
  assert.equal(saveSentinelRes.status, 200, await saveSentinelRes.clone().text());

  const storedAfterEcho = await loadSiteSettings(db, { forceRefresh: true });
  assert.equal(storedAfterEcho.static_visitor_put_token, 'demo_token_placeholder');
  assert.equal(storedAfterEcho.cloudflare_token, DEMO_CF_TOKEN);
  assert.equal(storedAfterEcho.turnstile_secret_key, '0x4AAAAAAA_turnstile_secret_9999');
  assert.equal(storedAfterEcho.tg_bot_token, DEMO_TG_TOKEN);
  assert.equal(storedAfterEcho.cf_dns_token, 'cf_dns_secret_token_abcd1234');
  assert.equal(storedAfterEcho.cf_waf_token, 'cf_waf_secret_token_efgh5678');
  assert.equal(storedAfterEcho.app_password, DEMO_APP_PWD);
  assert.equal(storedAfterEcho.turnstile_enabled, 'true');

  // 3. Passing explicit "" clears a secret cleanly
  const clearAppPwd = await postAdmin({
    action: 'save_settings',
    settings: { app_password: '', static_visitor_put_token: '' }
  });
  assert.equal(clearAppPwd.status, 200);
  assert.equal((await loadSiteSettings(db, { forceRefresh: true })).static_visitor_put_token, '');
  assert.equal((await loadSiteSettings(db, { forceRefresh: true })).app_password, '');

  // 4. get_agent_install_command: default reveal:false masks API_SECRET; reveal:true returns full command with hidden ingest URL & custom UA
  const previewServerRes = await postAdmin({
    action: 'get_agent_install_command',
    mode: 'server',
    serverId,
    os: 'linux',
    useProxy: true,
    proxyUrl: 'https://ghproxy.example.com'
  });
  assert.equal(previewServerRes.status, 200);
  assert.equal(previewServerRes.headers.get('Cache-Control'), 'private, no-store');
  const previewServer = await previewServerRes.json();
  assert.equal(previewServer.success, true);
  assert.equal(previewServer.masked, true);
  assert.equal(previewServer.reportUrl, `https://${INGEST_HOST}/u/HiddenIngestPath22`);
  assert.equal(previewServer.command.includes(DEMO_API_SECRET), false, 'preview must not contain plaintext API_SECRET');
  assert.ok(previewServer.command.includes(maskSecretPreview(DEMO_API_SECRET)));
  assert.ok(previewServer.command.includes(`https://${INGEST_HOST}/u/HiddenIngestPath22`));
  assert.ok(previewServer.command.includes("-ua='custom-probe-ua'"));

  const revealServerRes = await postAdmin({
    action: 'get_agent_install_command',
    mode: 'server',
    serverId,
    os: 'docker',
    reveal: true
  });
  assert.equal(revealServerRes.status, 200);
  const revealServer = await revealServerRes.json();
  assert.equal(revealServer.masked, false);
  assert.ok(revealServer.command.includes(DEMO_API_SECRET));
  assert.ok(revealServer.command.includes(serverId));

  const autoRevealRes = await postAdmin({
    action: 'get_agent_install_command',
    mode: 'auto',
    os: 'windows',
    reveal: true
  });
  assert.equal(autoRevealRes.status, 200);
  const autoReveal = await autoRevealRes.json();
  assert.equal(autoReveal.masked, false);
  assert.ok(autoReveal.command.includes(DEMO_API_SECRET));
  assert.ok(autoReveal.command.includes(`https://${INGEST_HOST}/u/HiddenIngestPath22`));

  // Unauthenticated get_agent_install_command -> 401
  const unauthCmd = await worker.fetch(new Request(`${PANEL_ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'get_agent_install_command', mode: 'auto', reveal: true })
  }), env, { waitUntil() {} });
  assert.equal(unauthCmd.status, 401);
});
