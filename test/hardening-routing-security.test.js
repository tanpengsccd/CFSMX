import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { initDatabase } from '../src/database/schema.js';
import { saveSiteOptions, loadSiteSettings } from '../src/utils/settings.js';
import { accessAction, guardAccess, verifyAccessJwt } from '../src/services/cfAccessService.js';
import { checkCloudflareToken } from '../src/services/cfTokenCheck.js';
import { bindWorkerDomains, runEdgeAction } from '../src/services/cfEdgeProtection.js';
import { generateEdgeRules } from '../src/services/cfEdgeRules.js';
import { readBackup, validateOverride } from '../src/services/wafBackup.js';
import { handleAdminAPI, getD1DailyUsage } from '../src/handlers/admin.js';
import { normalizeSecuritySettings, alignRoutingPatch } from '../src/shared/securitySettings.js';
import { matchAgentReportRoute } from '../src/shared/agentReport.js';
import { estimateQuota, detectQuotaAnomalies } from '../src/shared/quotaEstimator.js';

const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
after(() => mf.dispose());
const db = await mf.getD1Database('DB');
await initDatabase(db);
const panel = 'panel.example.com';
const sys = { cloudflare_token: 'demo_token_placeholder', cloudflare_account_id: 'a'.repeat(32),
  cf_waf_zone_id: 'zone', visitor_only_hosts: 'status.example.com', cf_access_emails: 'admin@example.com' };
const team = 'demo.cloudflareaccess.com';
const ok = result => Response.json({ success: true, result });
const denied = () => Response.json({ success: false }, { status: 403 });
const inactive = () => Response.json({ success: false, errors: [{ message: 'Organization not found' }] }, { status: 400 });

test('12 项权限体检只读发现服务、同 Worker 域与团队，区分缺权与未开通', async () => {
  const probe = (response, apps = () => ok([])) => checkCloudflareToken(sys, {}, { panelHost: panel, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/graphql')) return Response.json({ data: { viewer: { accounts: [{}] } } });
    assert.equal(init.method, 'GET');
    if (path.endsWith('/domains')) return ok([{ hostname: panel, service: 'demo' }, { hostname: 'other.example.com', service: 'other' }]);
    if (path.endsWith('/organizations')) return response();
    if (path.endsWith('/apps')) return apps();
    if (path.endsWith('/zone')) return ok({ id: 'zone', name: 'example.com' });
    if (path.endsWith('/entrypoint')) return ok({ rules: [] });
    return ok([]);
  } });
  const result = await probe(() => ok({ auth_domain: team }));
  assert.equal(Object.keys(result.capabilities).length, 12);
  assert.equal(result.discoveredWorkerService, 'demo');
  assert.deepEqual(result.attachedWorkerDomains, [panel]);
  assert.equal(result.accessTeamDomain, team);
  assert.equal(result.zeroTrustActivated, true);
  assert.equal((await probe(inactive, inactive)).zeroTrustActivated, false);
  assert.equal((await probe(inactive)).zeroTrustActivated, true);
  const partial = await probe(denied);
  assert.equal(partial.zeroTrustActivated, true);
  assert.equal(partial.capabilities.access.status, 'ok');
  assert.equal(partial.capabilities.accessOrg.status, 'denied');
  assert.equal(partial.allTwelvePassed, false);
  assert.ok(partial.missingKeys.includes('access_acct:read'));
  assert.ok(!partial.missingKeys.includes('access:edit'));
});

test('多域首项、旧设置与隔离互斥', async () => {
  const hosts = 'a.example.com,b.example.com';
  const saved = await saveSiteOptions(db, { agent_report_hosts: hosts, visitor_only_hosts: 'status.example.com' });
  assert.equal(saved.agent_report_host, 'a.example.com');
  for (const host of hosts.split(',')) {
    assert.equal(matchAgentReportRoute(new URL('https://' + host + '/update'), saved), true);
    assert.equal(matchAgentReportRoute(new URL('https://' + host + '/admin'), saved), false);
  }
  assert.equal(alignRoutingPatch({ agent_report_hosts: hosts + ',' + panel }, {}, {}, panel), 'agent_host_conflict');
  assert.equal(alignRoutingPatch({ visitor_host_mode: 'follow_admin', static_visitor_mode: 'static' }, {}, {}, panel), 'dedicated_visitor_required');
  assert.throws(() => normalizeSecuritySettings({ cf_access_emails: 'wrong' }));
  assert.throws(() => normalizeSecuritySettings({ cf_access_emails: Array.from({length:21}, (_,i) => i + '@example.com').join(',') }));
});

test('Worker 绑定跨 Zone、已存在、缺权与冲突', async () => {
  const data = { side: 'admin', hosts: [panel, 'more.example.com', 'admin.example.org'], script: 'demo' };
  const writes = [];
  const result = await bindWorkerDomains(sys, data, panel, async (url, init) => {
    if (init.method === 'PUT') { writes.push(JSON.parse(init.body)); return ok({}); }
    if (url.endsWith('/domains')) return ok([{ hostname: panel, service: 'demo' }]);
    const name = new URL(url).searchParams.get('name');
    return ok(name.split('.').length === 2 ? [{ name, id: name.split('.')[1] }] : []);
  });
  assert.equal(result.results[0].status, 'existing');
  assert.deepEqual(writes.map(w => w.zone_id), ['com', 'org']);
  const failed = await bindWorkerDomains(sys, data, panel, denied);
  assert.match(failed.dashboardUrl, /demo\/production/);
  assert.deepEqual(failed.missingPermissions, ['workers_scripts:edit']);
  assert.equal((await bindWorkerDomains(sys, data, panel, () => ok([{ hostname: panel, service: 'other' }]))).error, 'domain_conflict');
  assert.equal((await bindWorkerDomains({}, data, panel)).error, 'missing_token');
});

test('Access 创建、更新、删除及未开通引导，整域排除心跳', async () => {
  const sync = { action: 'cf_access_sync' };
  const calls = [];
  const mock = async (url, init) => {
    if (url.endsWith('/organizations')) return ok({ auth_domain: team });
    calls.push(init.method);
    if (init.method === 'GET') return ok([]);
    if (init.method === 'DELETE') return new Response(null, { status: 404 });
    const app = JSON.parse(init.body);
    assert.equal(app.policies[0].include[0].email.email, sys.cf_access_emails);
    assert.equal(app.destinations[0].overrides[0].path_pattern, '/update');
    assert.equal(app.destinations.length, 1);
    return ok({ id: 'demo', aud: 'aud' });
  };
  const cfg = { ...sys, cf_access_scope: 'whole_host' };
  assert.equal((await accessAction(db, { ...cfg, cf_access_emails: '' }, panel, sync, mock)).status, 422);
  assert.equal((await accessAction(db, cfg, panel, sync, inactive)).error, 'zero_trust_not_activated');
  const blocked = await accessAction(db, cfg, panel, sync, denied);
  assert.equal(blocked.error, 'missing_permission');
  assert.deepEqual(blocked.missingPermissions, ['access_acct:read']);
  const manual = await accessAction(db, { ...cfg, cf_access_team_domain: team }, panel,
    { ...sync, dryRun: true }, url => url.endsWith('/organizations') ? denied() : ok([]));
  assert.equal(manual.success, true);
  assert.equal(manual.teamDomain, team);
  assert.equal((await accessAction(db, cfg, panel, sync, mock)).appId, 'demo');
  cfg.cf_access_app_id = 'demo';
  assert.equal((await accessAction(db, cfg, panel, sync, mock)).aud, 'aud');
  assert.equal((await accessAction(db, cfg, panel, { action: 'cf_access_remove' }, mock)).success, true);
  assert.equal((await loadSiteSettings(db)).cf_access_enabled, 'false');
  assert.deepEqual(calls, ['GET','POST','PUT','DELETE']);
});

test('WebCrypto 验签、免密管理、Tier 2 与独立域放行', async t => {
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const pair = await crypto.subtle.generateKey({ ...alg, modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]) }, true, ['sign','verify']);
  const key = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const cfg = { ...sys, cf_access_enabled: 'true', cf_access_skip_password: 'true', cf_access_scope: 'whole_host',
    cf_access_aud: 'aud', cf_access_team_domain: team, agent_report_hosts: 'agent.example.com' };
  let reads = 0;
  const certs = async (_, init) => {
    if (init.redirect === 'error') throw new TypeError('Invalid redirect value');
    assert.equal(init.redirect, 'manual');
    return Response.json({ keys: [{ ...key, kid: String(++reads) }] });
  };
  const encode = v => Buffer.from(JSON.stringify(v)).toString('base64url');
  const sign = async (patch, kid = '1') => {
    const body = encode({ alg: 'RS256', kid }) + '.' + encode({ aud: ['aud'], iss: 'https://' + team,
      exp: Date.now()/1000 + 600, email: sys.cf_access_emails, ...patch });
    return body + '.' + Buffer.from(await crypto.subtle.sign(alg, pair.privateKey, Buffer.from(body))).toString('base64url');
  };
  const url = 'https://' + panel + '/admin/api';
  let redirects = 0;
  assert.equal(await verifyAccessJwt(await sign({}), cfg, async (_, init) => {
    if (init.redirect === 'manual') redirects++;
    return Response.json({ keys: [{ ...key, kid: '1' }] }, { status: 302, headers: { Location: 'https://example.com/' } });
  }), false);
  assert.equal(redirects, 1);
  for (const bad of [{ aud: 'other' }, { exp: 0 }, { email: 'other@example.com' }, { nbf: Date.now()/1000 + 300 }, { iss: 'bad' }])
    assert.equal(await verifyAccessJwt(await sign(bad), cfg, certs), false);
  assert.equal((await guardAccess(new Request(url), cfg, certs)).status, 403);
  for (const target of ['status.example.com/', 'agent.example.com/update', panel + '/update'])
    assert.equal(await guardAccess(new Request('https://' + target), cfg, certs), undefined);
  for (const action of ['verify','get_settings','api_token_create']) {
    const request = new Request(url, { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await sign({}) }, body: JSON.stringify({ action }) });
    assert.equal(await guardAccess(request, cfg, certs), undefined);
    const response = await handleAdminAPI(request, { DB: db }, cfg);
    assert.equal(response.status, action === 'api_token_create' ? 403 : 200);
  }
  const outbound = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    outbound.push(init?.method || 'GET');
    return denied();
  });
  const invoke = async (action, data = {}) => {
    const request = new Request(url, { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await sign({}) },
      body: JSON.stringify({ action, ...data }) });
    assert.equal(await guardAccess(request, cfg, certs), undefined);
    return handleAdminAPI(request, { DB: db, API_SECRET: 'demo_token_placeholder' }, { ...cfg });
  };
  const blocked = async response => {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { success: false, error: 'password_verification_required' });
  };
  const actions = ['cf_access_sync','cf_access_remove','cf_worker_domain_bind','cf_waf_apply','cf_waf_sync',
    'cf_waf_restore','cf_waf_remove','cf_waf_rollback','static_visitor_provision','static_visitor_rollback',
    'static_visitor_sync_assets','static_visitor_push_snapshot','static_visitor_push_now','latency_archive_run'];
  for (const action of [...actions, 'export_servers', 'import_servers']) await blocked(await invoke(action));
  for (const key of ['cloudflare_token','cf_dns_token','cf_waf_token','cf_access_enabled','cf_access_emails',
    'cf_access_skip_password','cf_access_scope','cf_access_team_domain','cf_access_aud','username','password','jwt_secret'])
    await blocked(await invoke('save_settings', { settings: { [key]: cfg[key] ? '' : 'demo_token_placeholder' } }));
  await blocked(await invoke('cf_token_check', { persist: true }));
  await blocked(await invoke('cf_waf_remove', { dryRun: 'true' }));
  await blocked(await invoke('cf_access_remove', { verify_admin_password: 'wrong' }));
  assert.deepEqual(outbound, []);
  for (const action of actions) assert.notEqual((await invoke(action, { dryRun: true })).status, 403);
  assert.ok(outbound.every(method => method === 'GET'));
  assert.equal((await invoke('cf_token_check', { persist: false, cloudflare_token: '' })).status, 200);
  assert.equal((await invoke('cf_access_status')).status, 200);
  assert.notEqual((await invoke('save_settings', { settings: {
    cf_access_enabled: true, cf_access_scope: cfg.cf_access_scope, cf_access_emails: cfg.cf_access_emails,
    cloudflare_token: '***configured***', cf_waf_token: '••••••'
  } })).status, 403);
  assert.notEqual((await invoke('cf_waf_restore', { verify_admin_password: 'demo_token_placeholder' })).status, 403);
  const { LEGACY_BUILTIN_EMERALD_OWNER, LEGACY_BUILTIN_EMERALD_REPO } = await import('../src/shared/themeFallback.js');
  const theme = ['https://github.com', LEGACY_BUILTIN_EMERALD_OWNER, LEGACY_BUILTIN_EMERALD_REPO, 'tree', 'dist'].join('/');
  const preview = await invoke('start_theme_preview', { theme_url: theme, scope: 'admin' });
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('set-cookie'), /^cfsmx_theme_preview_auth=.*HttpOnly/);
  assert.equal(await verifyAccessJwt(await sign({}, '2'), cfg, certs), true);
  assert.equal(reads, 2);
});

test('分侧、压缩、全量覆盖和 D1 最近十份快照与双向恢复', async () => {
  const disabled = { ...sys, admin_waf_enabled: 'false', visitor_waf_enabled: 'false', agent_waf_enabled: 'false' };
  assert.deepEqual(generateEdgeRules(disabled, panel, 'example.com'), { custom: [], rate: [] });
  const onlyStatic = generateEdgeRules({ ...disabled, static_visitor_mode: 'static' }, panel, 'example.com');
  assert.equal(onlyStatic.custom[0].side, 'static');
  assert.equal(onlyStatic.rate.length, 0);
  const rule = { ref: 'demo', description: 'demo', action: 'block', expression: '(http.host in {"panel.example.com"}) and (true)' };
  const state = { custom: [], rate: [] };
  let writes = 0;
  const mock = async (url, init) => {
    if (url.endsWith('/zone')) return ok({ name: 'example.com' });
    const phase = url.includes('ratelimit') ? 'rate' : 'custom';
    if (init.method === 'PUT') {
      assert.ok((await readBackup(db, { action: 'cf_waf_backup_list' })).backups.length);
      state[phase] = JSON.parse(init.body).rules;
      writes++;
    }
    return ok({ rules: state[phase] });
  };
  const run = (action, params) => runEdgeAction(sys, panel, { action: 'cf_waf_' + action, ...params }, mock, db);
  for (const n of [0,3,5]) {
    state.custom = Array.from({length:n}, (_,i) => ({ ...rule, ref: 'demo' + i }));
    const preview = await run('preview');
    assert.equal(preview.compressionApplied, n > 0);
    assert.equal(preview.slotStatus.overflow, n === 5);
    if (n) assert.equal(preview.mergedRules[0].ref, 'cfsmx_merged_block_guard');
    if (n === 5) assert.match(preview.aiMergePrompt, /4096/);
  }
  for (const bad of [[], Array(6).fill(rule), [null], [{ ...rule, expression: 'x\ny' }], [{ ...rule, action: 'other' }], [{ ...rule, ref: ' ' }]])
    assert.throws(() => validateOverride(bad));
  const override = { customRulesOverride: [rule] };
  assert.equal((await run('apply', override)).status, 422);
  assert.equal((await run('preview', override)).custom.diff.before.length, 5);
  assert.equal(writes, 0);
  const applied = await run('apply', { ...override, confirmFullOverride: true });
  assert.equal(applied.backup.snapshot.custom.length, 5);
  assert.deepEqual(state.custom, [rule]);
  const backupId = applied.backup.id;
  const backup = (await run('backup_download', { backupId })).backup;
  assert.equal((await run('restore', { backupId, dryRun: true })).custom.diff.after.length, 5);
  assert.deepEqual(state.custom, [rule]);
  assert.ok((await run('restore', { backupId })).backup);
  assert.equal(state.custom.length, 5);
  assert.equal((await run('restore', { backupJson: 'bad' })).status, 422);
  for (let i = 0; i < 10; i++) assert.ok((await run('restore', { backupJson: JSON.stringify(backup.snapshot) })).success);
  assert.equal((await run('backup_list')).backups.length, 10);
  assert.equal((await run('backup_download', { backupId })).error, 'backup_not_found');
});

test('单次 GraphQL、按真实台数与周期核算、R2 计费分类和告警', async t => {
  await db.prepare("INSERT INTO servers(id, name, is_hidden, report_interval) VALUES('demo','demo','0',60),('other','other','1',120)").run();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async (_, init) => {
    calls++;
    const { query, variables } = JSON.parse(init.body);
    assert.match(query, /scriptName: \$script/);
    assert.match(query, /datetime_geq: \$prevstartTime/);
    assert.match(variables.month, /-01T00/);
    const bucketName = 'cfsmx-static-visitor';
    const account = { workersInvocationsAdaptive: [{ sum: { requests: 100 } }], workersProject: [{ sum: { requests: 80, errors: 1, subrequests: 4 } }],
      r2OperationsAdaptiveGroups: ['PutObject','ListObjects','GetObject','DeleteObject'].map(actionType => ({ dimensions: { bucketName, actionType }, sum: { requests: 5 } })),
      r2StorageAdaptiveGroups: [2,1].map(datetime => ({ dimensions: { bucketName, datetime }, max: { payloadSize: datetime, metadataSize: 3, objectCount: 1 } })) };
    return Response.json({ data: { viewer: { accounts: [account], previous: [{}] } } });
  };
  const result = await getD1DailyUsage('demo_token_placeholder', 'demo', db, sys);
  assert.equal(calls, 1);
  assert.equal(result.workers.requests, 100);
  assert.equal(result.workersProject.requests, 80);
  assert.equal(result.r2.classA, 10);
  assert.equal(result.r2.classB, 5);
  assert.equal(result.r2.bucket.storageBytes, 5);
  assert.equal(result.actualServerCount, 2);
  assert.equal(result.publicServerCount, 1);
  assert.equal(result.estimated.workersRequests, 2160);
  const estimate = estimateQuota({ visitor_host_mode: 'dedicated', static_visitor_mode: 'static', static_visitor_enabled: 'true' }, 0);
  assert.equal(estimate.workersRequests, 0);
  assert.ok(estimate.classA > 0);
  assert.equal(detectQuotaAnomalies(estimate, { rowsRead: 150000 }).length, 0);
  assert.equal(detectQuotaAnomalies(estimate, { rowsRead: 150001, workersRequests: 6000, classB: 8500000 }).length, 3);
});

test('Worker 入口未同步放行，已同步保护管理路径且拒绝伪造头', async () => {
  const { default: worker } = await import('../src/index.js');
  const env = { DB: db, API_SECRET: crypto.randomUUID() };
  const fetchAdmin = () => worker.fetch(new Request('https://' + panel + '/admin/api', {
    method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': 'invalid' }, body: JSON.stringify({ action: 'verify' })
  }), env, { waitUntil() {} });
  await saveSiteOptions(db, { cf_access_enabled: 'true', cf_access_aud: '', cf_access_team_domain: team, cf_access_emails: sys.cf_access_emails });
  assert.notEqual((await fetchAdmin()).status, 403);
  await saveSiteOptions(db, { cf_access_aud: 'aud' });
  const denied = await fetchAdmin();
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'cf_access_required');
  for (const host of ['status.example.com','b.example.com']) {
    const response = await worker.fetch(new Request('https://' + host + '/admin'), env, { waitUntil() {} });
    assert.equal(response.status, 404);
  }
});

test('额度实查保留 GraphQL 部分成功，错误不透传', async t => {
  const { generateToken } = await import('../src/middleware/auth.js');
  const env = { DB: db, API_SECRET: crypto.randomUUID() };
  const token = await generateToken(env, sys);
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 42 } }], r2StorageAdaptiveGroups: null }] } },
    errors: [{ message: 'dataset unavailable', path: ['viewer', 'accounts', 0, 'r2StorageAdaptiveGroups'] }]
  }));
  const response = await handleAdminAPI(new Request('https://' + panel + '/admin/api', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify({ action: 'd1_usage' })
  }), env, sys);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.usage.today.workersRequests, 42);
  assert.equal(body.usage.r2.storageBytes, null);
  assert.equal(body.usage.yesterday.workersRequests, null);
  assert.ok(body.usage.issues.some(issue => issue.dataset === 'r2StorageAdaptiveGroups'));
  assert.doesNotMatch(JSON.stringify(body), /dataset unavailable/);
});

test('UTC 月初零点及 00:31 的空桶是零，缺失桶不可用', async t => {
  let now;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { variables } = JSON.parse(init.body);
    assert.equal(variables.start, '2026-01-01');
    assert.equal(variables.prevend, '2025-12-31');
    assert.equal(Date.parse(variables.month), Date.parse(variables.startTime));
    assert.equal(Date.parse(variables.endTime), now);
    return Response.json({ errors: [], data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [], r2OperationsAdaptiveGroups: [] }] } } });
  });
  for (const minutes of [0, 31]) {
    now = Date.UTC(2026, 0, 1, 0, minutes);
    const usage = await getD1DailyUsage(sys.cloudflare_token, sys.cloudflare_account_id);
    assert.equal(usage.today.rowsRead, 0);
    assert.equal(usage.today.workersRequests, null);
    assert.equal(usage.r2.classA, 0);
  }
});

test('缺少 Account Analytics 时不重复请求，提示补权且保留本地容量', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    errors: [{ message: 'not authorized for account' }]
  }, { status: 403 }));
  const result = await getD1DailyUsage(sys.cloudflare_token, sys.cloudflare_account_id, db);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(result.issues[0].code, 'denied');
  assert.match(result.issues[0].zh, /Account Analytics: Read/);
  assert.match(result.issues[0].en, /Account Analytics: Read/);
  assert.ok(result.d1Storage.dbBytes > 0);
});

test('整批数据集错误只拆分一次，非 JSON 不影响其他数据集', async t => {
  const request = t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes('r2Storage') && query.includes('workersProject'))
      return Response.json({ errors: [{ message: 'dataset unavailable' }] });
    if (query.includes('r2Storage')) return new Response('bad gateway', { status: 502 });
    return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 12 } }] }] } } });
  });
  const result = await getD1DailyUsage(sys.cloudflare_token, sys.cloudflare_account_id);
  assert.equal(request.mock.callCount(), 8);
  assert.equal(result.today.rowsRead, 12);
  assert.equal(result.r2.storageBytes, null);
});

test('跨 Zone 接管、槽位、补偿、回退与静态规则归属', async () => {
  const { provisionStaticVisitorR2, rollbackStaticVisitorR2 } = await import('../src/services/cfStaticProvision.js');
  const { staticAction } = await import('../src/services/staticActions.js');
  const currentHost = 'admin.example.com', host = 'status.example.org';
  const account = { id: sys.cloudflare_account_id };
  const config = { ...sys, is_public: 'true', visitor_host_mode: 'dedicated', visitor_only_hosts: host,
    static_visitor_mode: 'worker', cf_waf_panel_hosts: currentHost };
  const original = { hostname: host, service: 'demo-worker', environment: 'production', zone_id: 'visitor' };
  const env = { DB: db };
  await saveSiteOptions(db, config);
  for (const action of ['sync_assets', 'push_now']) {
    const result = await staticAction(env, { kind: 'admin', canMutate: true }, 'static_visitor_' + action, {}, currentHost);
    assert.equal(result.error, 'static_not_provisioned');
  }
  let scenario = '';
  const writes = [], rules = new Map();
  const mock = async (url, { method, body }) => {
    const u = new URL(url), path = u.pathname;
    if (method !== 'GET') {
      writes.push({ path, method, data: body && JSON.parse(body) });
      if (scenario === 'bind_failure' && path.endsWith('/domains/custom'))
        return Response.json({ errors: [{ code: 123, message: 'domain already in use' }] }, { status: 409 });
      if (path.endsWith('/entrypoint')) {
        const row = await db.prepare('SELECT id FROM cf_waf_backups WHERE zone_id = ? ORDER BY id DESC LIMIT 1').bind('visitor').first();
        assert.ok(row);
        rules.set(path, JSON.parse(body).rules);
      }
      return ok({});
    }
    if (path.endsWith('/domains')) return scenario === 'denied' ? denied() : scenario === 'detached' ? ok([]) : ok([
      { hostname: currentHost, service: original.service },
      { ...original, id: 'old', service: scenario === 'foreign' ? 'other' : original.service },
    ]);
    if (path.includes('/r2/')) return new Response(null, { status: 404 });
    if (path.endsWith('/zones/zone')) return ok({ id: 'zone', name: 'example.com', account });
    if (path.endsWith('/zones')) {
      const name = u.searchParams.get('name');
      return ok(name === 'example.org' ? [{ id: 'visitor', name, account: scenario === 'wrong' ? { id: 'other' } : account }] : []);
    }
    if (path.endsWith('/dns_records')) return ok([{ id: 'managed', type: 'AAAA', meta: { read_only: true, origin_worker_id: 'old' } }]);
    if (path.endsWith('/entrypoint')) return ok({ rules: scenario === 'full' && path.includes('firewall_custom')
      ? Array.from({ length: 5 }, (_, i) => ({ ref: 'external_' + i })) : rules.get(path) || [] });
    return ok([]);
  };
  const provision = dryRun => provisionStaticVisitorR2(env, config, { currentHost, dryRun }, mock);
  for (const [flag, code] of [['foreign', 'worker_domain_conflict'], ['denied', 'worker_domain_permission_required'],
    ['wrong', 'zone_account_mismatch'], ['full', 'slots']]) {
    scenario = flag;
    await assert.rejects(provision(true), e => (e.error || e.code) === code);
  }
  scenario = '';
  assert.equal((await provision(true)).changes[0].action, 'detach_worker_domain');
  assert.equal(writes.length, 0);
  scenario = 'bind_failure';
  await assert.rejects(provision(false), e => e.details.category === 'domain_conflict');
  assert.deepEqual(writes.at(-1).data, original);
  assert.equal((await loadSiteSettings(db)).static_visitor_mode, 'worker');
  scenario = '';
  writes.length = 0;
  const result = await provision(false);
  assert.equal(result.wafBackups[0].zoneName, 'example.org');
  assert.match(writes[1].path, /workers\/domains\/old$/);
  assert.equal(writes[1].method, 'DELETE');
  assert.match(writes[2].path, /domains\/custom$/);
  assert.ok(writes.slice(3).every(w => w.path.includes('/zones/visitor/rulesets/')));
  assert.equal(writes.length, 6);
  const saved = await loadSiteSettings(db);
  assert.equal(saved.static_visitor_mode, 'static');
  assert.deepEqual(JSON.parse(saved.static_visitor_handoff_meta), [original]);
  const summary = await runEdgeAction({ ...config, static_visitor_mode: 'static' }, currentHost, { action: 'cf_waf_preview' }, mock, db);
  assert.equal(summary.staticRules, undefined);
  assert.equal(summary.visitorZones[0].staticRules.length, 4);
  const report = await checkCloudflareToken(config, {}, { panelHost: currentHost, fetchImpl: mock });
  assert.deepEqual(report.missingVisitorZones, ['example.org']);
  writes.length = 0;
  scenario = 'detached';
  await rollbackStaticVisitorR2(env, saved, { currentHost, restoreWorkerMode: true }, mock);
  assert.equal(writes[0].method, 'DELETE');
  assert.match(writes.at(-1).path, /workers\/domains$/);
  assert.deepEqual(writes.at(-1).data, original);
  assert.equal((await loadSiteSettings(db)).static_visitor_mode, 'worker');
});

test('Access 云端已写而 D1 失败，重试分页定位受控域并复用 PUT', async () => {
  const sync = { action: 'cf_access_sync' };
  const writes = [];
  let upstream;
  const mock = async (url, { method, body }) => {
    if (url.endsWith('/organizations')) return ok({ auth_domain: team });
    if (method === 'GET') {
      const page = Number(new URL(url).searchParams.get('page'));
      assert.ok(page === 1 || page === 2);
      return Response.json({ success: true, result_info: { page, total_pages: 2 },
        result: page === 2 ? (upstream ? [upstream] : []) : [
          { name: 'CFSMX Managed Admin', domain: panel, id: 'wrong-path' },
          { name: 'Other', domain: panel + '/admin', id: 'wrong-owner' }
        ] });
    }
    writes.push(method);
    if (method === 'PUT') assert.ok(url.endsWith('/apps/reused'));
    upstream = { ...JSON.parse(body), id: 'reused', aud: 'demo-aud' };
    return ok(upstream);
  };
  const badDb = { prepare() { throw new Error('D1 unavailable'); } };
  const failed = await accessAction(badDb, sys, panel, sync, mock);
  assert.equal(failed.error, 'access_persist_failed');
  assert.ok(failed.partialSuccess && failed.retryable && failed.message.includes('重试'));
  assert.equal(failed.appId, 'reused');
  assert.equal(failed.aud, 'demo-aud');
  const saved = await accessAction(db, sys, panel, sync, mock);
  assert.equal(saved.success, true);
  assert.equal((await loadSiteSettings(db, { forceRefresh: true })).cf_access_app_id, 'reused');
  assert.deepEqual(writes, ['POST', 'PUT']);
  const conflict = await accessAction(db, sys, panel, sync, url => url.endsWith('/organizations')
    ? ok({ auth_domain: team }) : ok([upstream, { ...upstream, id: 'duplicate' }]));
  assert.equal(conflict.error, 'access_app_conflict');
  let pages = 0;
  const partial = await accessAction(db, sys, panel, sync, (url, { method }) => {
    assert.equal(method, 'GET');
    if (url.endsWith('/organizations')) return ok({ auth_domain: team });
    return Response.json({ success: true, result: [{ name: 'Other' }], result_info: { page: ++pages, total_pages: 11 } });
  });
  assert.equal(partial.error, 'partial_response');
  assert.equal(pages, 10);
  for (const invalid of [
    { result: [{ name: 'CFSMX Managed Admin', id: 'missing-domain' }] },
    { result: [], result_info: { total_pages: 'unknown' } }
  ]) {
    const response = await accessAction(db, sys, panel, sync, (url, { method }) => {
      assert.equal(method, 'GET');
      return url.endsWith('/organizations') ? ok({ auth_domain: team }) : Response.json({ success: true, ...invalid });
    });
    assert.equal(response.error, 'invalid_access_response');
  }
  await saveSiteOptions(db, { cf_access_enabled: 'false', cf_access_app_id: '', cf_access_aud: '' });
});
