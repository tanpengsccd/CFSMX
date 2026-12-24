import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { buildDashboard } from '../src/handlers/dashboard.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { clearSiteSettingsCache, loadSiteSettings } from '../src/utils/settings.js';
import {
  clearDashboardLatencyHistoryCache,
  clearHistory,
  getDashboardLatencyHistory,
  saveMetricsHistory
} from '../src/database/schema.js';
import {
  deleteAssetMeta,
  deleteServerDdnsConfig,
  ensureHarnessTables
} from '../src/services/harnessStorage.js';
import { applyServerPatches, saveChangedOrder } from '../src/services/serverMutations.js';
import { generateToken } from '../src/middleware/auth.js';
import {
  DASHBOARD_LATEST_REPORT_MAX_TOTAL_SAMPLES
} from '../src/utils/config.js';
import { routeSampleSnapshot } from '../src/utils/routeSamples.js';

const D1_MAX_BIND_PARAMS = 100;

function wrapStrictD1(rawDb, stats = { maxBinds: 0, queries: 0, batches: 0, maxBatchSize: 0 }) {
  const wrapStmt = (stmt, sql) => ({
    _raw: stmt,
    _sql: sql,
    bind(...args) {
      if (args.length > stats.maxBinds) stats.maxBinds = args.length;
      if (args.length > D1_MAX_BIND_PARAMS) {
        throw new Error(`D1_ERROR: too many SQL variables (${args.length} > ${D1_MAX_BIND_PARAMS})`);
      }
      const bound = stmt.bind(...args);
      return wrapStmt(bound, sql);
    },
    async first(...args) {
      stats.queries++;
      return stmt.first(...args);
    },
    async all(...args) {
      stats.queries++;
      return stmt.all(...args);
    },
    async run(...args) {
      stats.queries++;
      return stmt.run(...args);
    }
  });

  return {
    prepare(sql) {
      return wrapStmt(rawDb.prepare(sql), sql);
    },
    async batch(statements) {
      stats.batches++;
      if (statements.length > stats.maxBatchSize) stats.maxBatchSize = statements.length;
      return rawDb.batch(statements.map(item => item._raw || item));
    },
    exec(sql) {
      return rawDb.exec(sql);
    }
  };
}

function makeServerRow(index, now, { hidden = false } = {}) {
  const num = String(index).padStart(3, '0');
  return {
    id: `node-${num}`,
    name: `Node ${num}`,
    server_group: 'Default',
    region: hidden ? '' : 'US',
    tags: hidden ? '' : 'prod',
    note: '',
    price: hidden ? '' : '10',
    billing_cycle: 'month',
    auto_renewal: '0',
    currency: '¥',
    expire_date: hidden ? '' : '2027-01-01',
    traffic_limit: hidden ? '' : '1000',
    traffic_calc_type: 'total',
    reset_day: 1,
    collect_interval: 0,
    report_interval: 60,
    wss_report_interval: 2,
    connection_mode: hidden ? 'http' : 'auto',
    ping_mode: 'tcp',
    auto_update: '0',
    is_hidden: hidden ? '1' : '0',
    sort_order: hidden ? index + 2 : index,
    history_partition_id: index,
    timestamp: now - 3_600_000
  };
}

async function seedServers(db, count, now) {
  const stmts = [];
  for (let i = 1; i <= count; i++) {
    const hidden = i === count;
    const row = makeServerRow(i, now, { hidden });
    stmts.push(db.prepare(`
      INSERT INTO servers (
        id, name, server_group, region, tags, price, expire_date, traffic_limit,
        is_hidden, history_partition_id, ping_mode, report_interval, collect_interval,
        wss_report_interval, connection_mode, sort_order, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      row.id, row.name, row.server_group, row.region, row.tags, row.price,
      row.expire_date, row.traffic_limit, row.is_hidden, row.history_partition_id,
      row.ping_mode, row.report_interval, row.collect_interval, row.wss_report_interval,
      row.connection_mode, row.sort_order, row.timestamp
    ));
  }
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }
}

test('Item 135: readRealtimeUpdates never poisons isolate on cross-request I/O error and recovers when DO heals', async t => {
  clearAllCaches();
  clearDashboardLatencyHistoryCache();
  t.after(() => {
    clearAllCaches();
    clearDashboardLatencyHistoryCache();
  });
  t.mock.method(console, 'warn', () => {});

  const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const rawDb = await mf.getD1Database('DB');
  const db = wrapStrictD1(rawDb);
  await clearHistory(db);

  const now = Date.now();
  const jwtSecret = 'a'.repeat(64);
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_options', ?)").bind(JSON.stringify({
    jwt_secret: jwtSecret,
    is_public: 'true',
    show_three_net_details: 'true',
    surge_shield_mode: 'always_static'
  })).run();
  await seedServers(db, 33, now);
  await saveMetricsHistory(db, 'node-001', 1, { cpu: 18.5, ram_total: 1000, ram_used: 400, ping_ct: 25, loss_ct: 0 }, 'US', now - 10_000);
  await saveMetricsHistory(db, 'node-033', 33, { cpu: 9.2, ram_total: 1000, ram_used: 150, ping_ct: 19, loss_ct: 0 }, '', now - 10_000);

  let doCalls = 0;
  const env = {
    API_SECRET: 'demo_secret_1234567890_abcdef123456',
    DB: db,
    METRICS_BROADCASTER: {
      idFromName: () => 'global',
      get: () => ({
        fetch: async () => {
          doCalls++;
          if (doCalls === 1) {
            throw new Error('Cannot perform I/O on behalf of a different request');
          }
          if (doCalls === 2) {
            return new Response('DO transient error', { status: 500 });
          }
          return Response.json({
            updates: [{
              serverId: 'node-001',
              reportTs: Date.now(),
              samples: [{ ts: Date.now(), data: { cpu: 44.4, ip_v4: '198.51.100.1' } }]
            }]
          });
        }
      })
    }
  };

  const token = await generateToken(env, { jwt_secret: jwtSecret });
  const req = () => new Request('https://panel.example.com/api/servers', {
    headers: { Authorization: `Bearer ${token}` }
  });

  // Request 1: DO throws cross-request I/O error -> degrades cleanly to 200 OK with all 33 D1 servers
  const r1 = await worker.fetch(req(), env, {});
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.servers.length, 33);
  assert.equal(d1.servers.find(s => s.id === 'node-033')?.cpu, 9.2);
  assert.equal(d1.latestReportUpdates.length, 0);

  // Request 2: DO returns 500 -> still degrades cleanly to 200 OK and does not poison cache
  const r2 = await worker.fetch(req(), env, {});
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.servers.length, 33);
  assert.equal(d2.latestReportUpdates.length, 0);

  // Requests 3..12: DO heals -> Request 3 immediately recovers realtime updates and subsequent requests hit plain-data cache
  for (let i = 3; i <= 12; i++) {
    const r = await worker.fetch(req(), env, {});
    assert.equal(r.status, 200, `request #${i} should stay 200 OK`);
    const body = await r.json();
    assert.equal(body.servers.length, 33);
    assert.equal(body.latestReportUpdates.length, 1);
    assert.equal(body.latestReportUpdates[0].serverId, 'node-001');
    assert.equal(body.latestReportUpdates[0].samples[0].data.cpu, 44.4);
  }
  assert.equal(doCalls, 3, 'DO should be queried on failures (not cached) and cached cleanly once healthy');
});

test('Item 135: concurrent admin /api/servers and settings reads isolate per-request I/O contexts without cross-request failure propagation', async t => {
  clearAllCaches();
  clearDashboardLatencyHistoryCache();
  t.after(() => {
    clearAllCaches();
    clearDashboardLatencyHistoryCache();
  });
  t.mock.method(console, 'warn', () => {});

  const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const rawDb = await mf.getD1Database('DB');
  const db = wrapStrictD1(rawDb);
  await clearHistory(db);
  const now = Date.now();
  const jwtSecret = 'b'.repeat(64);
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_options', ?)").bind(JSON.stringify({
    jwt_secret: jwtSecret,
    is_public: 'true',
    show_three_net_details: 'false'
  })).run();
  await seedServers(db, 33, now);

  let doAttempt = 0;
  const env = {
    API_SECRET: 'demo_secret_1234567890_abcdef123456',
    DB: db,
    METRICS_BROADCASTER: {
      idFromName: () => 'global',
      get: () => ({
        fetch: async () => {
          const current = ++doAttempt;
          await new Promise(resolve => setTimeout(resolve, current === 1 ? 25 : 5));
          if (current === 1) {
            throw new Error('Cannot perform I/O on behalf of a different request');
          }
          return Response.json({
            updates: [{
              serverId: 'node-001',
              reportTs: Date.now(),
              samples: [{ ts: Date.now(), data: { cpu: 33.3 } }]
            }]
          });
        }
      })
    }
  };

  const token = await generateToken(env, { jwt_secret: jwtSecret });
  const responses = await Promise.all(Array.from({ length: 4 }, () =>
    worker.fetch(new Request('https://panel.example.com/api/servers', {
      headers: { Authorization: `Bearer ${token}` }
    }), env, {})
  ));
  assert.ok(responses.every(r => r.status === 200));
  const payloads = await Promise.all(responses.map(r => r.json()));
  assert.ok(payloads.every(p => p.servers.length === 33));
  assert.ok(doAttempt >= 2, 'concurrent misses must execute independently per request rather than awaiting a failing shared DO promise');

  // Verify loadSiteSettings recovers if a concurrent settings read succeeds after cache clear
  clearSiteSettingsCache();
  const settingsBatch = await Promise.all(Array.from({ length: 5 }, () => loadSiteSettings(db)));
  assert.ok(settingsBatch.every(s => s.jwt_secret === jwtSecret));
});

test('Item 135: Sunday UTC historyWindow errors, malformed region/updates, sample budget cap, and top-level fetch boundary', async t => {
  clearAllCaches();
  clearDashboardLatencyHistoryCache();
  t.after(() => {
    clearAllCaches();
    clearDashboardLatencyHistoryCache();
  });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  // 1. Sunday UTC 01:00Z: historyWindow queries settings/sqlite_master; corrupt JSON and D1 errors must degrade cleanly
  const sundayNow = Date.UTC(2026, 11, 20, 1, 0, 0);
  const corruptRotationDb = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (/sqlite_master/.test(sql)) return { name: 'metrics_history_old' };
          if (/FROM settings/.test(sql)) return { value: '{corrupt-json' };
          return null;
        },
        async all() { return { results: [] }; }
      };
    },
    async batch(stmts) {
      return stmts.map(() => ({ results: [] }));
    }
  };
  const winCorrupt = await getDashboardLatencyHistory(corruptRotationDb, [
    { id: 'node-001', history_partition_id: 1, timestamp: sundayNow - 7_200_000 }
  ], { now: sundayNow, cache: false });
  assert.equal(winCorrupt.has('node-001'), true);

  const throwingWindowDb = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (/sqlite_master/.test(sql)) throw new Error('D1_ERROR: transient Sunday outage');
          return null;
        },
        async all() { return { results: [] }; }
      };
    },
    async batch(stmts) {
      return stmts.map(() => ({ results: [] }));
    }
  };
  const winFallback = await getDashboardLatencyHistory(throwingWindowDb, [
    { id: 'node-001', history_partition_id: 1, timestamp: sundayNow - 7_200_000 }
  ], { now: sundayNow, cache: false });
  assert.equal(winFallback.has('node-001'), true);

  // 2. Non-string server.region, malformed DO updates, and 50-node x 60-sample replay payload cap
  const now = Date.now();
  const servers50 = Array.from({ length: 50 }, (_, idx) => ({
    ...makeServerRow(idx + 1, now, { hidden: idx === 49 }),
    id: `cap-node-${String(idx + 1).padStart(3, '0')}`,
    region: idx === 0 ? 123 : (idx === 1 ? true : (idx === 49 ? '' : 'US'))
  }));
  const heavyUpdates = [
    null,
    { serverId: 'broken', samples: null },
    ...servers50.map(server => ({
      serverId: server.id,
      reportTs: now - 500,
      samples: [
        null,
        ...Array.from({ length: 60 }, (_, j) => ({
          ts: now - (60 - j) * 1000,
          data: { cpu: j + 1, ip_v4: '198.51.100.10' }
        }))
      ]
    }))
  ];
  const mockEnv = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() { return null; },
          async all() { return { results: servers50 }; }
        };
      },
      async batch(stmts) { return stmts.map(() => ({ results: [] })); }
    },
    METRICS_BROADCASTER: {
      idFromName: () => 'global',
      get: () => ({ fetch: async () => Response.json({ updates: heavyUpdates }) })
    }
  };
  const dash = await buildDashboard(mockEnv, { is_public: 'true', show_three_net_details: 'false' }, true, true, false);
  assert.equal(dash.servers.length, 50);
  assert.equal(dash.regionStats['123'], 1);
  assert.equal(dash.regionStats.TRUE, 1);
  const totalSamples = dash.latestReportUpdates.reduce((sum, u) => sum + u.samples.length, 0);
  assert.ok(totalSamples <= DASHBOARD_LATEST_REPORT_MAX_TOTAL_SAMPLES, `expected <= ${DASHBOARD_LATEST_REPORT_MAX_TOTAL_SAMPLES}, got ${totalSamples}`);
  // Every node must keep its newest sample (cpu = 60)
  for (const update of dash.latestReportUpdates) {
    assert.equal(update.samples.at(-1).data.cpu, 60);
  }

  // 3. Top-level fetch() catch boundary returns sanitized JSON 500 without leaking stack and records route="list" 5xx
  const before5xx = routeSampleSnapshot().rows
    .filter(r => r.route === 'list' && r.statusClass === '5xx')
    .reduce((sum, r) => sum + r.count, 0);
  const crashingEnv = {
    get API_SECRET() {
      throw new Error('simulated_unexpected_crash');
    },
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() { return { value: JSON.stringify({ jwt_secret: 'c'.repeat(64) }) }; },
          async all() { return { results: [] }; }
        };
      }
    }
  };
  clearSiteSettingsCache();
  const errRes = await worker.fetch(new Request('https://panel.example.com/api/servers'), crashingEnv, {});
  assert.equal(errRes.status, 500);
  const errBody = await errRes.json();
  assert.deepEqual(errBody, { error: 'Internal Server Error', code: 500 });
  const after5xx = routeSampleSnapshot().rows
    .filter(r => r.route === 'list' && r.statusClass === '5xx')
    .reduce((sum, r) => sum + r.count, 0);
  assert.equal(after5xx, before5xx + 1);
});

test('Item 135: strict D1 100-bind limit passes across 33 / 50 / 100 / 120 nodes (servers, asset_meta, ddns, patches, sort order)', async t => {
  clearAllCaches();
  clearDashboardLatencyHistoryCache();
  t.after(() => {
    clearAllCaches();
    clearDashboardLatencyHistoryCache();
  });

  const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const rawDb = await mf.getD1Database('DB');
  const stats = { maxBinds: 0, queries: 0, batches: 0, maxBatchSize: 0 };
  const db = wrapStrictD1(rawDb, stats);
  await clearHistory(db);
  await ensureHarnessTables(db);

  const now = Date.now();
  const jwtSecret = 'd'.repeat(64);
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_options', ?)").bind(JSON.stringify({
    jwt_secret: jwtSecret,
    is_public: 'true',
    show_three_net_details: 'true',
    surge_shield_mode: 'always_static'
  })).run();

  const env = {
    API_SECRET: 'demo_secret_1234567890_abcdef123456',
    DB: db,
    METRICS_BROADCASTER: {
      idFromName: () => 'global',
      get: () => ({ fetch: async () => Response.json({ updates: [] }) })
    }
  };
  const token = await generateToken(env, { jwt_secret: jwtSecret });

  // Verify GET /api/servers for 33, 50, and 100 nodes under strict <=100 SQL bind check
  for (const targetCount of [33, 50, 100]) {
    await db.prepare('DELETE FROM servers').run();
    clearAllCaches();
    clearDashboardLatencyHistoryCache();
    await seedServers(db, targetCount, now);
    await saveMetricsHistory(db, `node-${String(targetCount).padStart(3, '0')}`, targetCount, {
      cpu: 12.3, ram_total: 1000, ram_used: 300, ping_ct: 22, loss_ct: 0
    }, '', now - 5_000);

    const res = await worker.fetch(new Request('https://panel.example.com/api/servers', {
      headers: { Authorization: `Bearer ${token}` }
    }), env, {});
    assert.equal(res.status, 200, `/api/servers must succeed for ${targetCount} nodes`);
    const body = await res.json();
    assert.equal(body.servers.length, targetCount);
    assert.ok(stats.maxBinds <= D1_MAX_BIND_PARAMS);
  }

  // Verify applyServerPatches(100) + saveChangedOrder(100) keep batch size bounded and atomic per server
  const ids100 = Array.from({ length: 100 }, (_, i) => `node-${String(i + 1).padStart(3, '0')}`);
  stats.maxBatchSize = 0;
  const patchResult = await applyServerPatches(
    env,
    { waitUntil() {} },
    ids100,
    { server_group: 'BatchGroup', asset_meta: { provider: 'DemoCloud' } },
    { wss_report_enabled: 'false' }
  );
  assert.equal(patchResult.updated_count, 100);
  assert.equal(patchResult.failed_count, 0);
  assert.ok(stats.maxBatchSize <= 40, `applyServerPatches batch size should be <= 40, got ${stats.maxBatchSize}`);

  stats.maxBatchSize = 0;
  const reordered = await saveChangedOrder(db, [...ids100].reverse());
  assert.ok(reordered >= 99 && reordered <= 100, `expected 99-100 sort_order updates, got ${reordered}`);
  assert.ok(stats.maxBatchSize <= 50, `saveChangedOrder batch size should be <= 50, got ${stats.maxBatchSize}`);

  // Verify deleteAssetMeta(120) and deleteServerDdnsConfig(120) chunk IN (...) <= 80 binds
  const ids120 = Array.from({ length: 120 }, (_, i) => `bulk-node-${String(i + 1).padStart(3, '0')}`);
  const seedMetaStmts = ids120.map(id => db.prepare(
    'INSERT OR REPLACE INTO server_asset_meta (server_id, provider, updated_at) VALUES (?, ?, ?)'
  ).bind(id, 'DemoCloud', now));
  const seedDdnsStmts = ids120.map(id => db.prepare(
    'INSERT OR REPLACE INTO server_ddns_configs (server_id, enabled, domain, record_types, updated_at) VALUES (?, 1, ?, ?, ?)'
  ).bind(id, `${id}.example.com`, 'A', now));
  for (let i = 0; i < seedMetaStmts.length; i += 40) {
    await db.batch(seedMetaStmts.slice(i, i + 40));
    await db.batch(seedDdnsStmts.slice(i, i + 40));
  }
  stats.maxBinds = 0;
  await deleteAssetMeta(db, ids120);
  await deleteServerDdnsConfig(db, ids120);
  assert.ok(stats.maxBinds <= 80, `IN (...) deletes must stay <= 80 binds, got ${stats.maxBinds}`);

  const remainingMeta = await db.prepare("SELECT COUNT(*) AS n FROM server_asset_meta WHERE server_id LIKE 'bulk-node-%'").first();
  const remainingDdns = await db.prepare("SELECT COUNT(*) AS n FROM server_ddns_configs WHERE server_id LIKE 'bulk-node-%'").first();
  assert.equal(remainingMeta.n, 0);
  assert.equal(remainingDdns.n, 0);
});
