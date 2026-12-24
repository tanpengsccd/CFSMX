import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { generateToken } from '../src/middleware/auth.js';
import { saveSiteOptions, loadSiteSettings } from '../src/utils/settings.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { provisionStaticVisitorR2, rollbackStaticVisitorR2 } from '../src/services/cfStaticProvision.js';
import { readStaticStatus, pushStaticSnapshot, syncStaticVisitorAssets } from '../src/services/staticSnapshot.js';
import { runEdgeAction } from '../src/services/cfEdgeProtection.js';
import { backupRules, restoreSnapshot } from '../src/services/wafBackup.js';
import { generateEdgeRules } from '../src/services/cfEdgeRules.js';

const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
test.after(() => mf.dispose());
const DB = await mf.getD1Database('DB');
await initDatabase(DB);
const env = { DB, API_SECRET: 'demo_token_placeholder' };
const panel = 'panel.example.com';
const hosts = ['status.example.com', 'second.example.com'];
const zone = { id: 'demo', name: 'example.com', account: { id: 'a'.repeat(32) } };
const cfg = {
  is_public: 'true', cloudflare_token: env.API_SECRET, cloudflare_account_id: zone.account.id,
  visitor_host_mode: 'dedicated', visitor_only_hosts: hosts.join(','), cf_waf_panel_hosts: panel,
  static_visitor_mode: 'static', static_visitor_enabled: 'true',
  static_visitor_r2_bucket: 'demo-bucket', static_visitor_r2_jurisdiction: 'eu',
};
const original = { bucket: cfg.static_visitor_r2_bucket, jurisdiction: 'eu', publishedHosts: hosts };
const ok = result => Response.json({ success: true, result });
const reset = async () => {
  clearAllCaches();
  await DB.batch(['site_options', 'static_visitor_status'].map(key =>
    DB.prepare('DELETE FROM settings WHERE key = ?').bind(key)));
  await saveSiteOptions(DB, { ...cfg, jwt_secret: crypto.randomUUID() });
  await DB.prepare("INSERT INTO settings(key,value) VALUES('static_visitor_status',?)").bind(JSON.stringify(original)).run();
};
test.beforeEach(reset);

test('管理、REST 与共用层保护存量绑定，允许增域和暂停，不先写入外观', async () => {
  const jwt = await generateToken(env, await loadSiteSettings(DB));
  for (const patch of [
    { static_visitor_mode: 'worker' }, { visitor_host_mode: 'follow_admin' },
    { static_visitor_r2_bucket: 'other' }, { static_visitor_r2_jurisdiction: 'us' },
    { visitor_only_hosts: hosts[0] }, { visitor_only_hosts: '' },
  ]) {
    await assert.rejects(saveSiteOptions(DB, patch), { code: 'rollback_required', status: 409 });
    for (const rest of [false, true]) {
      const res = await worker.fetch(new Request('https://' + panel + (rest ? '/api/v1/settings' : '/admin/api'), {
        method: rest ? 'PATCH' : 'POST',
        headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_settings', settings: { ...patch, site_title: 'blocked' } })
      }), env, { waitUntil() {} });
      const data = await res.json();
      assert.equal(res.status, 409, JSON.stringify(data));
      assert.equal(rest ? data.error.code : data.error, 'rollback_required');
    }
  }
  assert.equal(await DB.prepare("SELECT value FROM settings WHERE key='appearance_options'").first(), null);
  const saved = await saveSiteOptions(DB, { visitor_only_hosts: hosts.join(',') + ',new.example.com',
    static_visitor_enabled: 'false', static_visitor_edge_ttl_sec: '70' });
  assert.equal(saved.visitor_only_hosts.split(',').length, 3);
  assert.equal(saved.static_visitor_enabled, 'false');
  assert.deepEqual((await readStaticStatus(DB)).publishedHosts, hosts);
});

test('旧库无版本时并发 CAS 重放，版本冲突耗尽拒绝，绑定与设置同批不丢失', async () => {
  await DB.prepare("UPDATE settings SET value=json_remove(value,'$._revision') WHERE key='site_options'").run();
  await Promise.all([
    saveSiteOptions(DB, { cf_dns_enabled: 'true' }),
    saveSiteOptions(DB, { show_tf: 'true' }),
    saveSiteOptions(DB, { static_visitor_refresh_sec: '180' }),
  ]);
  const saved = JSON.parse((await DB.prepare("SELECT value FROM settings WHERE key='site_options'").first()).value);
  assert.equal(saved._revision, 3);
  assert.equal(saved.show_tf, 'true');
  assert.equal(saved.cf_dns_enabled, 'true');
  assert.equal(saved.static_visitor_refresh_sec, '180');
  const before = await readStaticStatus(DB);
  await assert.rejects(saveSiteOptions(DB, { show_tf: 'false' }, {
    binding: { ...before, publishedHosts: [], bindingVersion: 99 }
  }), { status: 409, code: 'settings_conflict' });
  assert.deepEqual(await readStaticStatus(DB), before);
  assert.equal((await loadSiteSettings(DB, { forceRefresh: true })).show_tf, 'true');
  const plan = await DB.prepare("EXPLAIN QUERY PLAN SELECT value FROM settings WHERE key='site_options'").all();
  assert.ok(plan.results.every(r => !/SCAN|AUTOMATIC/.test(r.detail)));
});

function mockCloud({ fallback, failSecond, failUndo, merged, corruptRules } = {}) {
  const writes = [], rules = new Map();
  const external = Array.from({ length: 4 }, (_, i) => ({ ref: 'demo_' + i, action: 'log', expression: 'true' }));
  const phase = 'http_request_firewall_custom';
  const custom = '/client/v4/zones/demo/rulesets/phases/' + phase + '/entrypoint';
  if (merged) rules.set(custom, [...external, { ref: 'cfsmx_merged_block_guard', action: 'block', expression: 'old_guard' }]);
  const fetcher = async (url, init) => {
    const u = new URL(url), path = u.pathname, { method, headers } = init;
    const body = init.body && JSON.parse(init.body);
    if (method === 'GET') {
      if (path.endsWith('/workers/domains')) return fallback ? new Response(null, { status: 403 }) : ok([]);
      if (path.endsWith('/zones')) return ok(u.searchParams.get('name') === zone.name ? [zone] : []);
      if (path.endsWith('/entrypoint')) return ok({ rules: rules.get(path) || [] });
      if (path.includes('/r2/')) return ok({ enabled: true });
      return ok([]);
    }
    writes.push({ path, method, body, headers });
    if (path.endsWith('/entrypoint')) rules.set(path, body.rules);
    if (failSecond && (body?.hostname === hosts[1] || body?.pattern === hosts[1] + '/*')) {
      if (corruptRules) rules.set(custom, [{ ref: 'other', action: 'log', expression: 'false' }]);
      return new Response(null, { status: 502 });
    }
    if (failUndo && path.endsWith('/created-1')) return new Response(null, { status: 502 });
    return ok({ id: body?.name === hosts[1] ? 'created-2' : 'created-1' });
  };
  return { writes, fetcher, external, getCustom: () => rules.get(custom) };
}

const options = { restoreWorkerMode: true, currentHost: panel };
for (const rest of [false, true]) {
  for (const restoreWorkerMode of [true, false]) {
    for (const afterPreview of [false, true]) {
      test(`${rest ? 'REST' : 'Admin'} ${restoreWorkerMode ? '恢复 Worker' : '仅解绑 R2'}保留演练${afterPreview ? '后' : '前'}保存的未发布域`, async t => {
        const cloud = mockCloud({ merged: true });
        t.mock.method(globalThis, 'fetch', cloud.fetcher);
        await saveSiteOptions(DB, { password: crypto.randomUUID() });
        const jwt = await generateToken(env, await loadSiteSettings(DB));
        const invoke = async (path, body, method = 'POST') => {
          const res = await worker.fetch(new Request('https://' + panel + path, {
            method, headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          }), env, { waitUntil() {} });
          const json = await res.json();
          assert.equal(res.status, 200);
          assert.ok(rest ? json.ok : json.success);
          return rest ? json.data : json;
        };
        const draft = 'draft.example.com';
        const settings = { visitor_only_hosts: [...hosts, draft].join(',') };
        const save = () => rest ? invoke('/api/v1/settings', settings, 'PATCH')
          : invoke('/admin/api', { action: 'save_settings', settings });
        const rollback = dryRun => rest ? invoke('/api/v1/static-visitor/rollback', { dryRun, restoreWorkerMode })
          : invoke('/admin/api', { action: 'static_visitor_rollback', dryRun, restoreWorkerMode });

        if (!afterPreview) await save();
        assert.deepEqual((await rollback(true)).hosts, hosts);
        assert.equal(cloud.writes.length, 0);
        if (afterPreview) await save();
        assert.equal((await loadSiteSettings(DB, { forceRefresh: true })).visitor_only_hosts, settings.visitor_only_hosts);
        assert.deepEqual((await rollback(false)).hosts, hosts);
        assert.deepEqual(cloud.writes.filter(w => w.method === 'DELETE').map(w => w.path.split('/domains/custom/')[1]), hosts);
        assert.deepEqual(cloud.writes.filter(w => w.path.endsWith('/workers/domains')).map(w => w.body.hostname),
          restoreWorkerMode ? hosts : []);
        assert.ok(!JSON.stringify(cloud.writes).includes(draft));
        assert.deepEqual((await readStaticStatus(DB)).publishedHosts, []);
        const saved = await loadSiteSettings(DB, { forceRefresh: true });
        assert.equal(saved.static_visitor_mode, 'worker');
        assert.equal(saved.static_visitor_enabled, 'false');
        assert.equal(saved.visitor_only_hosts, settings.visitor_only_hosts);
      });
    }
  }
}

test('回退在途另存域名和缓存时长仍保留，空绑定重试不触碰草稿', async () => {
  const cloud = mockCloud();
  const draft = { visitor_only_hosts: [...hosts, 'draft.example.com'].join(','), static_visitor_edge_ttl_sec: '90' };
  await rollbackStaticVisitorR2(env, cfg, options, async (url, init) => {
    if (init.method === 'DELETE' && !cloud.writes.length) await saveSiteOptions(DB, draft);
    return cloud.fetcher(url, init);
  });
  const saved = await loadSiteSettings(DB, { forceRefresh: true });
  assert.equal(saved.visitor_only_hosts, draft.visitor_only_hosts);
  assert.equal(saved.static_visitor_edge_ttl_sec, draft.static_visitor_edge_ttl_sec);
  for (const dryRun of [true, false]) {
    await assert.rejects(rollbackStaticVisitorR2(env, saved, { ...options, dryRun }, () => assert.fail('不应访问云端')),
      { code: 'static_not_provisioned' });
  }
});

test('回退读取原管辖区，损坏交接信息降级并报告，空管辖区也覆盖当前值', async () => {
  for (const jurisdiction of ['eu', '']) {
    await DB.prepare("UPDATE settings SET value=? WHERE key='static_visitor_status'")
      .bind(JSON.stringify({ ...original, jurisdiction })).run();
    const mock = mockCloud();
    const back = await rollbackStaticVisitorR2(env, { ...cfg, static_visitor_r2_jurisdiction: 'us',
      static_visitor_handoff_meta: '{' }, options, mock.fetcher);
    assert.deepEqual(back.warnings, ['invalid_handoff_meta']);
    assert.equal(mock.writes[0].headers['cf-r2-jurisdiction'], jurisdiction || undefined);
    assert.equal((await readStaticStatus(DB)).jurisdiction, jurisdiction);
    assert.equal((await loadSiteSettings(DB)).static_visitor_r2_jurisdiction, jurisdiction);
  }
});

test('多域半失败先移除本次新建的 Worker 或后备 DNS 与路由，最后恢复 R2，失败可定位', async () => {
  for (const fallback of [false, true]) {
    for (const failUndo of [true, false]) {
      const mock = mockCloud({ fallback, failSecond: true, failUndo, corruptRules: failUndo });
      await assert.rejects(rollbackStaticVisitorR2(env, cfg, options, mock.fetcher), e => {
        assert.equal(e.details.recoveryIncomplete, failUndo);
        if (failUndo) {
          assert.ok(e.details.recoveryFailures.some(f => f.resource === 'rules' && f.error === 'changed'));
          assert.ok(e.details.recoveryFailures.some(f => f.target === hosts[0]));
        }
        return true;
      });
      const cleanup = mock.writes.filter(c => c.method === 'DELETE' && !c.path.includes('/r2/'));
      assert.deepEqual(cleanup.map(c => c.path.split('/').slice(-2).join('/')), fallback ?
        ['dns_records/created-2', 'routes/created-1', 'dns_records/created-1'] : ['domains/created-1']);
      assert.deepEqual(mock.writes.slice(-2).map(c => c.body.domain), [...hosts].reverse());
      assert.deepEqual((await readStaticStatus(DB)).publishedHosts, hosts);
    }
  }
});

test('同区 4 条外部规则与合并规则，回退重编译三侧，再开通恢复快照白名单', async () => {
  const cloud = mockCloud({ merged: true });
  const settings = { ...cfg, agent_report_hosts: 'agent.example.com', agent_host_mode: 'dedicated' };
  await rollbackStaticVisitorR2(env, settings, options, cloud.fetcher);
  const rules = cloud.getCustom();
  assert.deepEqual(rules.slice(0, 4), cloud.external);
  assert.equal(rules.length, 5);
  assert.equal(rules[4].ref, 'cfsmx_merged_block_guard');
  for (const path of ['/api/config', '/api/servers', '/api/ws', '/admin/', 'agent.example.com'])
    assert.ok(rules[4].expression.includes(path), path);
  assert.doesNotMatch(rules[4].expression, /old_guard|snapshot/);
  await provisionStaticVisitorR2(env, settings, { currentHost: panel }, cloud.fetcher);
  assert.equal(cloud.getCustom().length, 5);
  assert.match(cloud.getCustom()[4].expression, /snapshot/);
  const status = await readStaticStatus(DB);
  assert.equal(status.bindingVersion, 2);
  assert.equal(status.jurisdiction, 'eu');
});

test('推流与回退交错，成功或失败的旧回执均不能复活绑定或继续写对象', async () => {
  for (const kind of ['snapshot', 'failure', 'assets']) {
    await reset();
    let puts = 0;
    const publisher = { async putObject() {
      puts++;
      await rollbackStaticVisitorR2(env, cfg, options, mockCloud().fetcher);
      if (kind === 'failure') throw new Error('expired');
    } };
    const files = ['a.js', 'b.js'].map(path => ({ path, sha256: createHash('sha256').update('demo').digest('hex') }));
    const ASSETS = { fetch: async req => req.url.endsWith('.json') ? Response.json({ buildHash: 'demo', files }) : new Response('demo') };
    await assert.rejects(kind === 'assets'
      ? syncStaticVisitorAssets({ DB, ASSETS }, cfg, { force: true, publisher })
      : pushStaticSnapshot(env, cfg, { publisher, scheduled: true, nowMs: 120000 }), { code: 'binding_changed' });
    assert.equal(puts, 1);
    const state = await readStaticStatus(DB);
    assert.deepEqual(state.publishedHosts, []);
    assert.equal(state.lastErrorCode, '');
    assert.equal(state.bindingVersion, 1);
    assert.equal((await loadSiteSettings(DB)).static_visitor_mode, 'worker');
  }
});

test('多行、多动作、超过免费套餐容量的快照支持按 ID 及 JSON 恢复，仍拒绝控制字符和跨区', async () => {
  const actions = ['execute', 'ddos_dynamic', 'redirect', 'rewrite', 'block', 'log'];
  const custom = actions.map((action, i) => ({ ref: 'demo_' + i, action, expression: '(true and\n false)' }));
  const rate = custom.slice(4).map(r => ({ ...r, ratelimit: { period: 10 } }));
  const backup = await backupRules(DB, 'admin', 'test', { zoneId: zone.id, zoneName: zone.name }, { custom, rate });
  assert.deepEqual(await restoreSnapshot(DB, { backupId: backup.id }), backup.snapshot);
  const written = [];
  const fetcher = async (url, init) => {
    if (init.method === 'PUT') written.push(JSON.parse(init.body).rules);
    return ok(url.endsWith('/demo') ? zone : { rules: [] });
  };
  const restore = snapshot => runEdgeAction(cfg, panel,
    { action: 'cf_waf_restore', backupJson: snapshot }, fetcher, DB);
  assert.equal((await restore(backup.snapshot)).success, true);
  assert.deepEqual(written, [custom, rate]);
  assert.equal((await restore({ ...backup.snapshot, zoneName: 'other.example.com' })).error, 'zone_mismatch');
  for (const expression of ['a\0b', 'a\x1fb', 'a\rb']) {
    await assert.rejects(restoreSnapshot(DB, { backupJson: { ...backup.snapshot,
      custom: [{ action: 'block', expression }] } }), { error: 'invalid_backup' });
  }
  assert.match(generateEdgeRules(cfg, panel, zone.name).custom.find(r => r.ref === 'cfsmx_path_allowlist').expression, /"\/admin\/"/);
});
