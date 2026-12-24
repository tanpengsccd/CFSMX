import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { generateToken } from '../src/middleware/auth.js';
import { saveSiteOptions, loadSiteSettings, loadAppearanceOptions, IMPORTABLE_SITE_FIELDS } from '../src/utils/settings.js';
import { createApiToken } from '../src/services/harnessStorage.js';
import { buildBackgroundStyle } from '../src/utils/csp.js';
import { renderStaticIndex } from '../src/services/staticSnapshot.js';
import { checkCloudflareToken } from '../src/services/cfTokenCheck.js';
import { testCloudflareDdnsConnection } from '../src/services/ddnsService.js';
import { autoSetupCloudflareTurnstile } from '../src/services/turnstileService.js';
import { estimateQuota, quotaNoiseFloor, quotaAnomaly, detectQuotaAnomalies } from '../src/shared/quotaEstimator.js';
import { buildOpenApiSpec } from '../src/services/openapiSpec.js';
import { alignRoutingPatch } from '../src/shared/securitySettings.js';

const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
test.after(() => mf.dispose());
const DB = await mf.getD1Database('DB');
await initDatabase(DB);
const token = 'demo_token_placeholder';
const accountId = 'a'.repeat(32);
const env = { DB, API_SECRET: token, ASSETS: { fetch: async req => req.url.endsWith('.json')
  ? Response.json({ buildHash: 'demo', files: [] }) : new Response('<html><head></head></html>') } };
await saveSiteOptions(DB, { jwt_secret: crypto.randomUUID(), password: crypto.randomUUID() });
const jwt = await generateToken(env, await loadSiteSettings(DB));
const panel = 'panel.example.com';
function invoke(path, method, data, auth = jwt) {
  const request = new Request('https://' + panel + path, {
    method, headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data)
  });
  return worker.fetch(request, env, { waitUntil() {} });
}
const admin = data => invoke('/admin/api', 'POST', data);

test('图片保存与 R2 首页拒绝不安全值，历史脏值不插入 HTML', async () => {
  for (const url of ['/assets/a.png', 'https://example.com/a', 'http://example.com/path?v=1'])
    assert.ok(buildBackgroundStyle(url).includes(url));
  for (const url of ['https://example.com/a</style>', '/a;', '/a"', "/a'", '/a(', '/a)', '/a\\b',
    '/a\n', '/a\r', 'javascript:0', 'data:text/plain,x', '//example.com', 'file:///a', 'x.jpg']) {
    assert.equal(buildBackgroundStyle(url, url), '');
    const html = await renderStaticIndex(env, { custom_bg: url, custom_bg_mobile: url, favicon: url });
    assert.doesNotMatch(html, /data-cfsmx-bg|rel="icon"|<\/style>/);
  }
  for (const key of ['custom_bg', 'custom_bg_mobile', 'favicon']) {
    const settings = { [key]: '/demo</style>' };
    for (const res of [await admin({ action: 'save_settings', settings }), await invoke('/api/v1/settings', 'PATCH', settings)]) {
      assert.equal(res.status, 422);
      const { error } = await res.json();
      assert.equal(error.code || error, 'invalid_image_url');
    }
  }
});

test('管理和 REST 备份导入仅显式布尔值允许代码，保留正常外观和通知字段', async () => {
  const fields = ['tg_bot_token', 'notification_webhook_url', 'notification_webhook_headers'];
  assert.ok(fields.every(key => IMPORTABLE_SITE_FIELDS.includes(key)));
  for (const rest of [false, true]) {
    for (const includeCustomCode of [undefined, 'true', true]) {
      const previous = await loadAppearanceOptions(DB);
      const code = 'demo-' + rest + '-' + typeof includeCustomCode;
      const payload = { action: 'import_servers', includeCustomCode, settings: {
        site: { tg_bot_token: token }, appearance: { site_title: 'Demo', custom_bg: '/a.png',
          custom_script: code, custom_head: code, favicon: 'data:bad' }
      } };
      const res = rest ? await invoke('/api/v1/backup/import', 'POST', payload) : await admin(payload);
      assert.equal(res.status, 200);
      const data = await res.json();
      const { ignoredFields } = rest ? data.data.settings_imported : data.settings;
      assert.ok(ignoredFields.includes('favicon'));
      const saved = await loadAppearanceOptions(DB);
      for (const key of ['custom_script', 'custom_head']) {
        assert.equal(ignoredFields.includes(key), includeCustomCode !== true);
        assert.equal(saved[key], includeCustomCode === true ? code : previous[key]);
      }
      assert.equal(saved.custom_bg, '/a.png');
      assert.equal((await loadSiteSettings(DB)).tg_bot_token, token);
    }
  }
});

test('只读归档、静态和安全查询及 dryRun 不写审计，read 令牌禁止维护', async t => {
  const { token: read } = await createApiToken(DB, { name: 'demo', scope: 'read' });
  const count = async () => (await DB.prepare('SELECT COUNT(*) AS n FROM api_audit_logs').first()).n;
  const before = await count();
  const root = '/api/v1/maintenance/latency-archive/';
  assert.equal((await invoke(root + 'status', 'GET', null, read)).status, 200);
  assert.equal((await invoke(root + 'run', 'POST', {}, read)).status, 403);
  assert.equal((await invoke(root + 'run', 'POST', { dryRun: true })).status, 200);
  const external = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  for (const action of ['cf_access_status', 'cf_waf_backup_list', 'cf_waf_preview',
    'surge_shield_status', 'static_visitor_status', 'latency_archive_status'])
    assert.equal((await admin({ action })).status, 200, action);
  for (const action of ['static_visitor_provision','static_visitor_rollback','static_visitor_sync_assets',
    'static_visitor_push_now','cf_access_sync','cf_waf_apply','cf_token_check'])
    await admin({ action, dryRun: true, persist: true });
  assert.equal(external.mock.callCount(), 0);
  assert.equal(await count(), before);
});

test('精确按主机逐级定位、目标在第二页、不回退其他区，截断时拒绝误测', async () => {
  const run = async scenario => {
    const queries = [], probes = [];
    const fetchImpl = async url => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/zones')) {
        const page = +(searchParams.get('page') || 1);
        queries.push([searchParams.get('name'), searchParams.get('status'), page]);
        const result = page === 2 && scenario === 'match'
          ? [{ id: 'target', name: 'example.com' }] : [{ id: 'other', name: 'other.example.com' }];
        return Response.json({ success: true, result, result_info: { page, total_pages: scenario === 'cut' ? 12 : 2 } });
      }
      probes.push(pathname);
      return Response.json({ success: true, result: pathname.endsWith('/entrypoint') ? { rules: [] } : [] });
    };
    const res = await checkCloudflareToken({ cloudflare_token: token }, {}, { panelHost: panel, fetchImpl });
    assert.equal(probes.some(path => path.includes('/zones/other/')), false);
    assert.deepEqual(queries[0], [panel, 'active', 1]);
    if (scenario === 'cut') assert.equal(queries.length, 10);
    else assert.ok(queries.some(([name, , page]) => name === 'example.com' && page === 2));
    return res;
  };
  assert.equal((await run('match')).targetZone.id, 'target');
  assert.equal((await run('miss')).targetZone, null);
  assert.equal((await run('cut')).capabilities.zones.status, 'error');
});

test('第 101 个 Turnstile 组件复用、截断拒绝创建，DDNS 跨页，全程有超时且不跟随重定向', async () => {
  const calls = [];
  const widget = { sitekey: 'demo', domains: [panel], secret: token };
  let truncated = false;
  const fetchImpl = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const page = +(searchParams.get('page') || 1);
    calls.push({ init, page });
    const widgets = pathname.endsWith('/widgets');
    const result = widgets ? (page === 2 ? [widget] : Array.from({ length: 100 }, () => ({ domains: [] })))
      : pathname.endsWith('/demo') ? widget : [{ id: 'zone' + page, name: 'example.com' }];
    return Response.json({ success: true, result, result_info: { page, total_pages: truncated ? 20 : 2 } });
  };
  const turnstile = () => autoSetupCloudflareTurnstile({ accountId, token, domains: [panel], fetchImpl });
  assert.equal((await turnstile()).action, 'reused');
  assert.equal(calls[1].page, 2);
  const ddns = await testCloudflareDdnsConnection({ cf_dns_token: token }, { fetchImpl });
  assert.equal(ddns.zones.length, 2);
  truncated = true;
  assert.equal((await turnstile()).ok, false);
  assert.ok(calls.every(({ init }) => init.method === 'GET' && init.redirect === 'manual' && init.signal instanceof AbortSignal));
});

test('跟随模式清理旧域后再检查冲突，暂停、历史点数、每日归档与噪声下限同源', () => {
  const sys = { agent_report_host: panel, agent_report_hosts: panel, visitor_only_hosts: 'status.example.com' };
  const patch = { agent_host_mode: 'follow_admin', visitor_host_mode: 'follow_admin', cf_waf_panel_hosts: panel };
  assert.equal(alignRoutingPatch(patch, sys, {}, panel), undefined);
  assert.equal(patch.agent_report_hosts, '');
  assert.equal(patch.visitor_only_hosts, '');
  const cfg = { ...sys, static_visitor_mode: 'static', static_visitor_enabled: 'true' };
  const estimate = extra => estimateQuota({ ...cfg, ...extra }, 50, 50);
  assert.equal(estimate().classA, 36150);
  assert.equal(estimate().archiveWrites, 150);
  assert.equal(estimate({ static_visitor_enabled: 'false' }).classA, 0);
  assert.equal(estimate({ static_visitor_history_enabled: 'false' }).classA, 21600);
  assert.equal(estimate({ long_history_points: '240' }).rowsRead - estimate({ long_history_points: '60' }).rowsRead, 864000);
  assert.equal(quotaNoiseFloor('rowsRead'), 150000);
  assert.equal(quotaAnomaly('workersRequests', 5000, 0), null);
  assert.deepEqual(quotaAnomaly('classA', 1001, 1), detectQuotaAnomalies({ classA: 1 }, { classA: 1001 })[0]);
  assert.equal(quotaAnomaly('classA', 850000, 900000).level, 'critical');
});

test('OpenAPI 对齐只读权限、备份导入和静态回退字段', () => {
  const { paths } = buildOpenApiSpec();
  const properties = path => paths['/api/v1/' + path].post.requestBody.content['application/json'].schema.properties;
  assert.match(paths['/api/v1/maintenance/latency-archive/status'].get.summary, /read/);
  assert.ok(paths['/api/v1/settings'].patch.responses['409']);
  assert.equal(properties('backup/import').includeCustomCode.default, false);
  assert.equal(properties('static-visitor/rollback').restoreWorkerMode.default, false);
  assert.equal(properties('static-visitor/sync-assets').buildHash.type, 'string');
  assert.equal(properties('static-visitor/push').includeArchive.default, true);
  assert.equal(properties('cloudflare/token-check').persist.default, false);
});

test('CI 只构造非密配置，特殊字符逐值精确保留，Secret 只经标准输入', t => {
  const temp = mkdtempSync(join(tmpdir(), 'deploy-demo-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  copyFileSync('wrangler.toml', join(temp, 'wrangler.toml'));
  const value = 'demo&|\\\\"$&$(demo)\n[vars]\n#';
  execFileSync(process.execPath, [resolve('scripts/prepare-deploy.mjs')], { cwd: temp,
    env: { D1_DATABASE_ID: value, CORS_ALLOWED_ORIGINS: value, API_USER_NAME: value, API_SECRET: token } });
  const config = readFileSync(join(temp, 'wrangler.ci.toml'), 'utf8');
  assert.match(config, /^name = "cf-server-monitor"$/m);
  assert.doesNotMatch(config, /API_SECRET|demo_token_placeholder/);
  for (const key of ['database_id', 'CORS_ALLOWED_ORIGINS', 'API_USER_NAME']) {
    const line = config.split('\n').find(line => line.startsWith(key + ' = '));
    assert.equal(JSON.parse(line.slice(line.indexOf('=') + 1)), value);
  }
  const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.doesNotMatch(workflow, /sed -i|API_SECRET =/);
  assert.match(workflow, /printf '%s' "\$API_SECRET" \| npx wrangler secret put API_SECRET/);
  assert.match(readFileSync('scripts/ios-scriptable-widget.js', 'utf8'), /https:\/\/panel\.example\.com/);
});
