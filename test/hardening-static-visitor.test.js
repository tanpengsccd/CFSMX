import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase, saveMetricsHistory } from '../src/database/schema.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { saveSiteOptions, loadSiteSettings, IMPORTABLE_SITE_FIELDS } from '../src/utils/settings.js';
import {
  estimateStaticWrites,
  STATIC_VISITOR_FIELDS,
  validateStaticPatch,
} from '../src/shared/staticVisitor.js';
import { createStaticPublisher } from '../src/services/staticPublisher.js';
import {
  pushStaticSnapshot,
  syncStaticVisitorAssets,
  readStaticStatus,
} from '../src/services/staticSnapshot.js';
import { provisionStaticVisitorR2, rollbackStaticVisitorR2 } from '../src/services/cfStaticProvision.js';
import { generateEdgeRules } from '../src/services/cfEdgeRules.js';
import { generateToken } from '../src/middleware/auth.js';

const token = 'demo_token_placeholder';
const sys = {
  is_public: 'true',
  static_visitor_enabled: 'true',
  static_visitor_mode: 'static',
  cloudflare_account_id: 'a'.repeat(32),
  cloudflare_token: token,
  visitor_only_hosts: 'status.example.com,monitor.example.org',
};
const mf = new Miniflare({
  modules: true,
  script: 'export default {fetch(){return new Response()}}',
  d1Databases: { DB: 'static' },
});
test.after(() => mf.dispose());
const DB = await mf.getD1Database('DB');
await initDatabase(DB);
async function fixture(bound = false) {
  clearAllCaches();
  await DB.prepare('DELETE FROM servers').run();
  await DB.prepare("DELETE FROM settings WHERE key='static_visitor_status'").run();
  if (bound) await DB.prepare("INSERT INTO settings(key,value) VALUES ('static_visitor_status',?)")
    .bind(JSON.stringify({ publishedHosts: sys.visitor_only_hosts.split(',') })).run();
  return { DB, API_SECRET: token };
}
test('对象路径、请求头、校验、备份排除与错误码', async () => {
  assert.ok(STATIC_VISITOR_FIELDS.every((k) => !IMPORTABLE_SITE_FIELDS.includes(k)));
  for (const patch of [
    { static_visitor_refresh_sec: '10' },
    { static_visitor_r2_bucket: 'Bad' },
    { static_visitor_push_interval_sec: '90' },
    { static_visitor_history_cycle_min: '5' },
  ])
    assert.throws(() => validateStaticPatch(patch, sys));
  {
    const cfg = sys;
    let captured;
    const pub = createStaticPublisher(cfg, async (url, init) => {
      captured = { url, ...init };
      return new Response(null, { status: init.method === 'GET' ? 404 : 200 });
    });
    await pub.putObject('snapshot/history/demo name.json', '{}');
    assert.match(captured.url, /\/snapshot\/history\/demo%20name.json$/);
    assert.equal(captured.headers.Authorization, 'Bearer ' + token);
    assert.equal(await pub.getObject('missing'), null);
  }
  for (const [status, code] of [
    [403, 'token_missing_r2_permission'],
    [404, 'bucket_not_found'],
    [429, 'rate_limited'],
  ])
    await assert.rejects(
      createStaticPublisher(sys, async () => new Response(null, { status })).putObject('demo', ''),
      { code },
    );
});
test('公开快照合并 DO，保留窗口，轮转历史，增量同步与状态节流', async (t) => {
  const env = await fixture(true),
    db = env.DB;
  await db
    .prepare(
      "INSERT INTO servers(id,name,note,history_partition_id,is_hidden) VALUES ('demo','demo','private',1,'0'),('hidden','hidden','private',2,'1')",
    )
    .run();
  for (let i = 0; i < 20; i++)
    await saveMetricsHistory(
      db,
      'demo',
      1,
      { cpu: 1, ping_ct: 20, loss_ct: 0 },
      '',
      Date.now() - 10000 - i * 360000,
    );
  env.METRICS_BROADCASTER = {
    idFromName: (x) => x,
    get: () => ({
      fetch: async () =>
        Response.json({
          updates: [
            {
              serverId: 'demo',
              reportTs: Date.now(),
              samples: [{ ts: Date.now(), data: { cpu: 88, ip_v4: '198.51.100.1', note: 'private' } }],
            },
          ],
        }),
    }),
  };
  const writes = new Map(),
    publisher = {
      putObject: async (k, v) => writes.set(k, v),
      getObject: async () => ({ files: [{ path: 'static/a.js', sha256: sha }] }),
    };
  const opts = { publisher, nowMs: 1800000 };
  await pushStaticSnapshot(env, sys, opts);
  const servers = JSON.parse(writes.get('snapshot/servers.json'));
  assert.equal(servers.servers.length, 1);
  const [row] = servers.servers;
  assert.equal(row.cpu, 88);
  assert.equal(row.ip_v4, '1');
  assert.equal(row.ping.length, 20);
  assert.equal(row.loss.length, 20);
  assert.deepEqual(servers.latestReportUpdates, []);
  assert.ok(JSON.parse(writes.get('snapshot/history/s0.json')).servers.demo.length);
  assert.equal(JSON.parse(writes.get('snapshot/config.json')).authorization, false);
  assert.doesNotMatch(
    [...writes.values()].join(''),
    /hidden|private|198\.51\.100|auto_update|bandwidth|demo_token_placeholder|agent_report/,
  );
  const before = await readStaticStatus(db);
  writes.clear();
  await pushStaticSnapshot(env, sys, { ...opts, scheduled: true });
  assert.equal(writes.has('snapshot/config.json'), false);
  assert.deepEqual(await readStaticStatus(db), before);
  const sha = createHash('sha256').update('demo').digest('hex');
  const manifest = {
    buildHash: sha,
    files: ['a', 'b', 'c'].map((x) => ({
      path: 'static/' + x + '.js',
      sha256: sha,
      contentType: 'application/javascript',
    })),
  };
  env.ASSETS = {
    fetch: async (req) =>
      req.url.endsWith('.json')
        ? Response.json(manifest)
        : new Response(
            req.url.endsWith('.html')
              ? '<head><meta name="apiBase" content="https://panel.example.com"><meta name="cfsmx-admin-entry"></head>'
              : 'demo',
          ),
  };
  const first = await syncStaticVisitorAssets(env, sys, { publisher, limit: 1 });
  assert.equal(first.nextOffset, 1);
  assert.equal(first.done, false);
  assert.equal((await syncStaticVisitorAssets(env, sys, { publisher, offset: first.nextOffset })).done, true);
  assert.equal(writes.has('static/a.js'), false);
  assert.match(writes.get('index.html'), /cfsmx-static-visitor/);
  assert.doesNotMatch(writes.get('index.html'), /apiBase|admin-entry|panel.example/);
  for (const file of ['asset-manifest', 'config', 'servers'])
    assert.ok(writes.has('snapshot/' + file + '.json'));
  manifest.files = Array.from({ length: 20 }, (_, i) => ({
    ...manifest.files[0], path: 'static/' + i + '.js',
  }));
  writes.clear();
  const capped = await syncStaticVisitorAssets(env, sys, { publisher, limit: 20, force: true });
  assert.equal(capped.nextOffset, 16);
  assert.equal(capped.done, false);
  assert.equal(writes.size, 16);
  writes.clear();
  const last = await syncStaticVisitorAssets(env, sys, { publisher, limit: 20, offset: 4, force: true });
  assert.equal(last.done, true);
  assert.equal(writes.size, 20);
});

function mockCloud({ dns = false, route = false, disabled = false, bound = false, restore = false } = {}) {
  const calls = [];
  const fetcher = async (url, { method, body }) => {
    const u = new URL(url),
      path = u.pathname;
    calls.push({ path, method, body: body ? JSON.parse(body) : null });
    const ok = (result) => Response.json({ success: true, result });
    if (method !== 'GET') return ok({});
    if (path.endsWith('/workers/domains')) return restore ? new Response(null, { status: 403 }) : ok([]);
    if (path.endsWith('/zones')) {
      const name = u.searchParams.get('name');
      return ok(name.split('.').length === 2 ? [{ id: name.replace('.', '_'), name, account: { id: sys.cloudflare_account_id } }] : []);
    }
    if (path.includes('/r2/')) {
      if (disabled) return Response.json({ errors: [{ code: 10042 }] }, { status: 403 });
      return bound ? ok({ enabled: true }) : Response.json({ success: false }, { status: 404 });
    }
    const host = path.includes('example_com') ? 'status.example.com' : 'monitor.example.org';
    if (path.endsWith('/workers/routes'))
      return ok(
        restore || bound
          ? []
          : [{ id: 'old', pattern: host + '/*', script: route ? 'other' : 'cf-server-monitor' }],
      );
    if (path.endsWith('/dns_records'))
      return ok(
        restore ? [] : [{ id: 'old', type: dns ? 'A' : 'AAAA', content: dns ? '198.51.100.1' : '0100::' }],
      );
    if (path.endsWith('/entrypoint'))
      return ok({
        rules: [
          { ref: 'user_rule', version: '1', enabled: true },
          ...(restore ? [{ ref: 'cfsmx_static_old' }] : []),
        ],
      });
    throw new Error('unexpected request');
  };
  return { fetcher, writes: () => calls.filter((c) => c.method !== 'GET') };
}
test('跨区预检、冲突硬拒绝、幂等、迁移与回退', async (t) => {
  const env = await fixture();
  const preview = mockCloud();
  const result = await provisionStaticVisitorR2(env, sys, { dryRun: true }, preview.fetcher);
  assert.equal(result.zones.length, 2);
  assert.equal(preview.writes().length, 0);
  for (const [flag, code] of [
    ['dns', 'dns_conflict'],
    ['route', 'route_conflict'],
    ['disabled', 'r2_not_enabled'],
  ]) {
    const mock = mockCloud({ [flag]: true });
    await assert.rejects(provisionStaticVisitorR2(env, sys, {}, mock.fetcher), { code });
    assert.equal(mock.writes().length, 0);
  }
  const mock = mockCloud();
  await provisionStaticVisitorR2(env, sys, {}, mock.fetcher);
  assert.equal(mock.writes().filter((c) => c.method === 'DELETE').length, 4);
  assert.equal(mock.writes().filter((c) => c.path.endsWith('/domains/custom')).length, 2);
  assert.equal(mock.writes().filter((c) => c.path.endsWith('/buckets')).length, 1);
  const plans = mock.writes().filter((c) => c.method === 'PUT');
  assert.equal(plans.length, 6);
  for (const plan of plans) {
    assert.deepEqual(plan.body.rules[0], { ref: 'user_rule', enabled: true });
    assert.ok(plan.body.rules[1].ref.startsWith('cfsmx_static_'));
    assert.match(
      plan.body.rules[1].expression,
      plan.path.includes('example_com') ? /status\.example\.com/ : /monitor\.example\.org/,
    );
  }
  const waf = generateEdgeRules(sys, 'panel.example.com', 'example.com').custom.find((r) =>
    r.ref.startsWith('cfsmx_static_'),
  );
  assert.match(waf.expression, /snapshot/);
  assert.doesNotMatch(waf.expression, /\/api/);
  for (const restoreWorkerMode of [false, true]) {
    const bound = mockCloud({ bound: true });
    await provisionStaticVisitorR2(env, sys, {}, bound.fetcher);
    assert.ok(bound.writes().every((c) => c.method === 'PUT'));
    const back = mockCloud({ restore: true });
    await rollbackStaticVisitorR2(env, sys, { restoreWorkerMode }, back.fetcher);
    assert.equal(back.writes().filter((c) => c.method === 'DELETE').length, 2);
    assert.equal(back.writes().filter((c) => c.method === 'POST').length, restoreWorkerMode ? 4 : 0);
    assert.doesNotMatch(JSON.stringify(back.writes()), /cfsmx_static_/);
    if (restoreWorkerMode) assert.match(JSON.stringify(back.writes()), /cfsmx_visitor_path_allowlist/);
    assert.equal((await loadSiteSettings(env.DB)).static_visitor_mode, 'worker');
  }
});
test('管理和 REST 共享权限与旧设置兼容，Cron 失败隔离、节流与恢复', async (t) => {
  const env = await fixture(true);
  env.ASSETS = { fetch: async () => Response.json({ buildHash: 'demo', files: [] }) };
  await saveSiteOptions(env.DB, {
    ...sys,
    static_visitor_push_interval_sec: '60',
    jwt_secret: crypto.randomUUID().repeat(2),
  });
  await env.DB.prepare(
    `UPDATE settings SET value=json_set(value,'$.static_visitor_provider','http_put','$.static_visitor_put_token',?,'$.static_visitor_put_base_url','bad') WHERE key='site_options'`,
  )
    .bind(token)
    .run();
  const loaded = await loadSiteSettings(env.DB, { forceRefresh: true });
  assert.equal(loaded.static_visitor_provider, undefined);
  assert.equal(loaded.static_visitor_put_token, undefined);
  const jwt = await generateToken(env, await loadSiteSettings(env.DB));
  const call = (path, body, auth = true) =>
    worker.fetch(
      new Request('https://panel.example.com' + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(auth ? { Authorization: 'Bearer ' + jwt } : {}), 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
      env,
      { waitUntil() {} },
    );
  assert.equal((await call('/api/v1/static-visitor/status', null, false)).status, 401);
  const status = await call('/api/v1/static-visitor/status');
  assert.equal(status.status, 200, await status.clone().text());
  const info = (await status.json()).data;
  assert.equal(info.buildHash, 'demo');
  assert.equal(info.d1Storage.limitBytes, 524288000);
  const maintenance = '/api/v1/maintenance/latency-archive/';
  assert.equal((await call(maintenance + 'status', null, false)).status, 401);
  assert.equal((await call(maintenance + 'status')).status, 200);
  assert.equal((await call(maintenance + 'run', { dryRun: true })).status, 200);
  assert.equal((await call(maintenance + 'prune', { retainYears: 2 })).status, 422);
  assert.equal(info.monthlyWrites.serverCount, 0);
  assert.equal(info.baseline50Writes.total, 57600);
  const settings = await (await call('/api/v1/settings?include_secrets=true')).json();
  assert.equal(settings.data.settings.static_visitor_put_token, undefined);
  const spec = await (await call('/api/v1/openapi.json')).json();
  assert.equal(Object.keys(spec.paths).filter((p) => p.includes('/static-visitor/')).length, 5);
  assert.equal(spec.paths[maintenance + 'status'].get.operationId, 'latency_archive_status');
  assert.deepEqual(spec.paths[maintenance + 'prune'].post.requestBody.content['application/json'].schema.properties.retainYears.enum, [1,3,5,10]);
  let broken = true;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: broken ? 429 : 200 }));
  const tick = () => worker.scheduled({ cron: '*/1 * * * *' }, env, { waitUntil() {} });
  await tick();
  const failed = await readStaticStatus(env.DB);
  assert.equal(failed.lastErrorCode, 'rate_limited');
  await tick();
  assert.deepEqual(await readStaticStatus(env.DB), failed);
  broken = false;
  await tick();
  assert.equal((await readStaticStatus(env.DB)).consecutiveErrors, 0);
});

test('50 台默认五片，按分钟轮转，无游标写入', async () => {
  const env = await fixture(true);
  const baseline = estimateStaticWrites({});
  assert.deepEqual(
    [baseline.serversWrites, baseline.historyWrites, baseline.total, baseline.pct],
    [21600, 14400, 36000, 3.6],
  );
  assert.equal(estimateStaticWrites({ static_visitor_history_enabled: 'false' }).pct, 2.2);
  assert.equal(estimateStaticWrites({ static_visitor_push_interval_sec: '60' }).pct, 5.8);
  assert.equal(estimateStaticWrites({}, 0).historyWrites, 0);
  await DB.batch(
    Array.from({ length: 50 }, (_, i) =>
      DB.prepare("INSERT INTO servers(id,name,history_partition_id,is_hidden) VALUES (?,?,?,'0')").bind(
        'demo' + i,
        'demo',
        i + 1,
      ),
    ),
  );
  const writes = [];
  const publisher = { putObject: async (key, value) => writes.push([key, JSON.parse(value)]) };
  await pushStaticSnapshot(env, sys, { publisher });
  assert.equal(writes.length, 12);
  assert.equal(writes[1][1].servers[2].id, 'demo2');
  assert.equal(writes[7][0], 'snapshot/archive/s0.json');
  assert.equal(Object.keys(writes[7][1].servers).length, 10);
  for (const [i, [key, data]] of writes.slice(2,7).entries()) {
    assert.equal(key, 'snapshot/history/s' + i + '.json');
    assert.equal(Object.keys(data.servers).length, 10);
    assert.deepEqual(
      Object.keys(data.servers),
      writes[1][1].servers.filter((s) => s.historyShard === i).map((s) => s.id).sort(),
    );
  }
  for (let minute = 1; minute <= 15; minute++) {
    writes.length = 0;
    await pushStaticSnapshot(env, sys, { publisher, scheduled: true, nowMs: minute * 60000 });
    assert.equal(writes.length, Number(minute % 2 === 0) + Number(minute % 3 === 0));
    if (minute % 3 === 0) assert.equal(writes.at(-1)[0], 'snapshot/history/s' + ((minute / 3) % 5) + '.json');
  }
});

test('同账户父子 Zone 逐主机取最长匹配，正反序预检一致并缓存精确命中', async () => {
  const env = await fixture();
  async function preview(hosts) {
    const queries = [];
    const result = await provisionStaticVisitorR2(env, sys, { hosts, dryRun: true }, async (url, { method }) => {
      assert.equal(method, 'GET');
      const { pathname, searchParams } = new URL(url);
      if (pathname.includes('/r2/')) return new Response(null, { status: 404 });
      const name = searchParams.get('name');
      let result = [];
      if (pathname.endsWith('/zones')) {
        queries.push(name);
        if (['example.com', 'sub.example.com'].includes(name))
          result = [{ id: name.replaceAll('.', '_'), name, account: { id: sys.cloudflare_account_id } }];
      }
      if (pathname.endsWith('/entrypoint')) result = { rules: [] };
      return Response.json({ success: true, result });
    });
    assert.equal(new Set(queries).size, queries.length);
    return result;
  }
  const hosts = ['a.example.com', 'b.sub.example.com'];
  const forward = await preview(hosts);
  assert.deepEqual(forward.zones, [{ name: 'example.com', hosts: [hosts[0]] }, { name: 'sub.example.com', hosts: [hosts[1]] }]);
  assert.deepEqual(await preview([...hosts].reverse()), forward);
  assert.equal((await preview([...hosts, 'c.example.com'])).zones.length, 2);
});
