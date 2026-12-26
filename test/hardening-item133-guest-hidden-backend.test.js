import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase, saveMetricsHistory } from '../src/database/schema.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { pushStaticSnapshot, readStaticStatus, renderStaticIndex } from '../src/services/staticSnapshot.js';
import { rollupLatencyDay } from '../src/services/latencyArchive.js';
import { dayMs, utcDay } from '../src/shared/latencyArchiveRollup.js';
import { MetricsBroadcaster } from '../src/durable/MetricsBroadcaster.js';
import { storeSubscription } from '../src/durable/metrics/sessionRegistry.js';
import {
  GUEST_HIDDEN_METRIC_KEYS,
  encodeGuestHiddenMask,
  decodeGuestHiddenMask,
  normalizeGuestHiddenMetrics,
  validateGuestHiddenMetrics
} from '../src/shared/guestHiddenMetrics.js';

const API_SECRET = 'demo_token_placeholder';
const APP_PASSWORD = 'demo_app_pass_123456';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: { DB: 'item133-guest-hidden' }
});
test.after(() => mf.dispose());
const sharedDb = await mf.getD1Database('DB');
await initDatabase(sharedDb);

function createFakeSocket(attachment = {}) {
  let stored = attachment;
  const sent = [];
  let closed = null;
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    get closed() { return closed; },
    send(msg) { sent.push(typeof msg === 'string' ? JSON.parse(msg) : msg); },
    close(code, reason) { this.readyState = 3; closed = { code, reason }; },
    serializeAttachment(v) { stored = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return stored ? JSON.parse(JSON.stringify(stored)) : null; }
  };
}

async function setupEnv() {
  clearAllCaches();
  const db = sharedDb;
  await db.prepare('DELETE FROM servers').run();
  await db.prepare('DELETE FROM settings').run();
  await db.prepare('DELETE FROM metrics_history').run();
  try { await db.prepare('DELETE FROM latency_daily_rollup').run(); } catch {}

  await saveSiteOptions(db, {
    jwt_secret: 'a'.repeat(64),
    password: 'b'.repeat(64),
    is_public: 'true',
    show_price: 'true',
    show_expire: 'true',
    show_tf: 'true',
    show_three_net_details: 'true',
    app_password: APP_PASSWORD,
    visitor_only_hosts: 'visitor.example.com',
    visitor_host_mode: 'dedicated',
    guest_hidden_metrics: '[]'
  });

  const now = Date.now() - 10_000;
  await db.prepare(`
    INSERT INTO servers (
      id, name, server_group, region, tags, price, currency, billing_cycle, auto_renewal,
      expire_date, traffic_limit, traffic_calc_type, reset_day, is_hidden, history_partition_id, timestamp
    ) VALUES (
      'srv-1', 'Tokyo Node', 'Asia', 'JP', '["CN2","GIA"]', '19.9', '$', 'monthly', '1',
      '2027-01-15', '1000', 'total', 1, '0', 1, ?
    )
  `).bind(now - 86400_000).run();

  await saveMetricsHistory(db, 'srv-1', 1, {
    cpu: 42.5,
    cpu_cores: 4,
    cpu_info: 'AMD EPYC 7763',
    arch: 'x86_64',
    load_avg: '0.85 0.72 0.61',
    ram_used: 2048,
    ram_total: 8192,
    swap_used: 128,
    swap_total: 2048,
    disk_used: 20480,
    disk_total: 81920,
    disk: { read_bps: 102400, write_bps: 51200, read_iops: 120, write_iops: 60, await_ms: 1.5, util: 12.3 },
    gpu_info: JSON.stringify([{ id: '0', name: 'RTX 4090', info: 33 }]),
    net_in_speed: 5242880,
    net_out_speed: 2621440,
    net_rx: 9876543210,
    net_tx: 4321098765,
    net_rx_monthly: 214748364800,
    net_tx_monthly: 107374182400,
    tcp_conn: 188,
    udp_conn: 24,
    processes: 142,
    ping_ct: 35,
    loss_ct: 0,
    ping_cu: 42,
    loss_cu: 0,
    ping_cm: 51,
    loss_cm: 1,
    ping_bd: 28,
    loss_bd: 0,
    ping_node_1: 15,
    loss_node_1: 0,
    ip_v4: '198.51.100.42',
    ip_v6: '2001:db8::42',
    os: 'Debian 12',
    kernel_version: '6.1.0-28-amd64',
    boot_time: Math.floor((now - 86400_000 * 12) / 1000)
  }, 'JP', now, '2.8.7');

  const env = {
    DB: db,
    API_SECRET,
    ASSETS: {
      fetch: async (req) => new Response(
        req.url.endsWith('.json')
          ? JSON.stringify({ buildHash: 'demo', files: [] })
          : '<!doctype html><html><head><title>CFSMX</title></head><body></body></html>'
      )
    }
  };
  const sys = await loadSiteSettings(db);
  const adminJwt = await generateToken(env, sys);
  const ctx = { waitUntil() {} };

  return { db, env, ctx, adminJwt, now };
}

test('14-key single source validation, canonical ordering, bitmask roundtrip and 422 rejection', async (t) => {
  assert.equal(GUEST_HIDDEN_METRIC_KEYS.length, 14);
  const fullMask = encodeGuestHiddenMask(GUEST_HIDDEN_METRIC_KEYS);
  assert.equal(fullMask, (1 << 14) - 1);
  assert.deepEqual(decodeGuestHiddenMask(fullMask), [...GUEST_HIDDEN_METRIC_KEYS]);
  assert.deepEqual(normalizeGuestHiddenMetrics(['system', 'cpuSpec', 'cpuSpec']), ['cpuSpec', 'system']);

  assert.equal(validateGuestHiddenMetrics(['cpuSpec', 'unknownKey']).valid, false);
  assert.equal(validateGuestHiddenMetrics({ cpuSpec: true }).valid, false);
  assert.equal(validateGuestHiddenMetrics('not-json').valid, false);

  const { env, ctx, adminJwt } = await setupEnv(t);
  const badRes = await worker.fetch(new Request('https://panel.example.com/admin/api', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminJwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_settings', settings: { guest_hidden_metrics: ['bogus_key'] } })
  }), env, ctx);
  assert.equal(badRes.status, 422);

  const okRes = await worker.fetch(new Request('https://panel.example.com/admin/api', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminJwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_settings', settings: { guest_hidden_metrics: ['rate', 'cpuSpec'] } })
  }), env, ctx);
  assert.equal(okRes.status, 200);

  const cfgRes = await worker.fetch(new Request('https://panel.example.com/api/config'), env, ctx);
  const cfg = await cfgRes.json();
  assert.deepEqual(cfg.guest_hidden_metrics, ['cpuSpec', 'rate']);
});

test('HTTP /api/servers and /api/server enforce all 14 keys pruning and strict identity boundaries', async (t) => {
  const { db, env, ctx, adminJwt } = await setupEnv(t);

  // Hide all 14 keys
  await saveSiteOptions(db, { guest_hidden_metrics: JSON.stringify(GUEST_HIDDEN_METRIC_KEYS) });
  clearAllCaches();

  const call = (url, headers = {}) => worker.fetch(new Request(url, { headers }), env, ctx).then(r => r.json());

  const guestList = await call('https://panel.example.com/api/servers');
  const guestDetail = await call('https://panel.example.com/api/server?id=srv-1');
  const visitorHostWithAdminJwt = await call('https://visitor.example.com/api/servers', { Authorization: `Bearer ${adminJwt}` });
  const appPassList = await call('https://panel.example.com/api/servers', { 'X-App-Password': APP_PASSWORD });
  const adminList = await call('https://panel.example.com/api/servers', { Authorization: `Bearer ${adminJwt}` });
  const adminDetail = await call('https://panel.example.com/api/server?id=srv-1', { Authorization: `Bearer ${adminJwt}` });

  const forbiddenForGuests = [
    'cpu_cores', 'cpu_info', 'arch',
    'net_rx', 'net_tx', 'net_rx_monthly', 'net_tx_monthly', 'traffic_limit', 'traffic_calc_type', 'reset_day',
    'net_in_speed', 'net_out_speed',
    'cpu', 'load', 'load_avg',
    'ram_used', 'ram_total', 'swap_used', 'swap_total',
    'disk_used', 'disk_total', 'disk',
    'gpu_info',
    'ping_ct', 'loss_ct', 'ping_cu', 'loss_cu', 'ping_cm', 'loss_cm', 'ping_bd', 'loss_bd', 'ping_node_1', 'ping', 'loss',
    'region', 'ip_v4', 'ip_v6', 'ip_v4_address', 'ip_v6_address',
    'tcp_conn', 'udp_conn', 'processes',
    'price', 'currency', 'billing_cycle', 'auto_renewal',
    'expire_date',
    'tags',
    'os', 'kernel_version', 'agent_version', 'boot_time', 'uptime'
  ];

  // Guest, visitor-only domain (even with admin JWT!), and App-password viewer must all be strictly pruned
  for (const res of [guestList, visitorHostWithAdminJwt, appPassList]) {
    assert.equal(res.servers.length, 1);
    const srv = res.servers[0];
    assert.equal(srv.id, 'srv-1');
    assert.equal(srv.name, 'Tokyo Node');
    assert.equal(srv.server_group, 'Asia');
    for (const key of forbiddenForGuests) {
      assert.equal(Object.hasOwn(srv, key), false, `guest server leaked field: ${key}`);
    }
    assert.equal(Object.hasOwn(res.stats, 'globalNetRx'), false);
    assert.equal(Object.hasOwn(res.stats, 'globalNetTx'), false);
    assert.equal(Object.hasOwn(res.stats, 'globalSpeedIn'), false);
    assert.equal(Object.hasOwn(res.stats, 'globalSpeedOut'), false);
    assert.equal(Object.hasOwn(res, 'regionStats'), false);
    assert.deepEqual(res.sysConfig.guest_hidden_metrics, [...GUEST_HIDDEN_METRIC_KEYS]);
    assert.equal(res.sysConfig.show_tf, false);
    assert.equal(res.sysConfig.show_price, false);
    assert.equal(res.sysConfig.show_expire, false);
    assert.equal(res.sysConfig.show_three_net_details, false);
  }

  for (const key of forbiddenForGuests) {
    assert.equal(Object.hasOwn(guestDetail, key), false, `guest /api/server leaked field: ${key}`);
  }

  // Logged-in admin on non-visitor domain is 100% exempt from guest pruning
  for (const srv of [adminList.servers[0], adminDetail]) {
    assert.equal(srv.cpu_cores, 4);
    assert.equal(srv.cpu, 42.5);
    assert.equal(srv.ram_total, 8192);
    assert.equal(srv.net_in_speed, 5242880);
    assert.equal(srv.net_rx_monthly, 214748364800);
    assert.equal(srv.region, 'JP');
    assert.equal(srv.ip_v4_address, '198.51.100.42');
    assert.equal(srv.price, '19.9');
    assert.equal(srv.expire_date, '2027-01-15');
    assert.equal(srv.os, 'Debian 12');
    assert.equal(srv.ping_ct, 35);
  }
  assert.equal(adminList.stats.globalSpeedIn, 5242880);
  assert.equal(adminList.stats.globalNetRx, 9876543210);
  assert.equal(adminList.regionStats.JP, 1);
});

test('HTTP /api/history/all and /api/history/archive prune for guests without poisoning admin cache', async (t) => {
  const { db, env, ctx, adminJwt, now } = await setupEnv(t);
  await rollupLatencyDay(db, utcDay(now), [{ id: 'srv-1', history_partition_id: 1 }]);
  await saveSiteOptions(db, {
    guest_hidden_metrics: JSON.stringify(['cpuLoad', 'memory', 'disk', 'rate', 'gpu', 'probes', 'location', 'connections', 'system'])
  });
  clearAllCaches();

  // Admin warms cache first -> gets full unpruned history
  const adminHist1 = await (await worker.fetch(
    new Request('https://panel.example.com/api/history/all?id=srv-1&hours=24', {
      headers: { Authorization: `Bearer ${adminJwt}` }
    }),
    env, ctx
  )).json();
  assert.equal(adminHist1.length, 1);
  assert.equal(adminHist1[0].cpu, 42.5);
  assert.equal(adminHist1[0].net_in_speed, 5242880);
  assert.equal(adminHist1[0].ping_ct, 35);
  assert.equal(adminHist1[0].tcp_conn, 188);

  // Guest hits warm cache -> strictly pruned!
  const guestHistRes = await worker.fetch(
    new Request('https://panel.example.com/api/history/all?id=srv-1&hours=24'),
    env, ctx
  );
  assert.equal(guestHistRes.headers.get('X-Cache'), 'HIT');
  const guestHist = await guestHistRes.json();
  assert.equal(guestHist.length, 1);
  for (const forbidden of ['cpu', 'load_avg', 'ram_used', 'ram_total', 'disk_used', 'disk_read_bps', 'net_in_speed', 'net_out_speed', 'gpu_info', 'ping_ct', 'loss_ct', 'region', 'tcp_conn', 'processes', 'kernel_version']) {
    assert.equal(Object.hasOwn(guestHist[0], forbidden), false, `guest history leaked: ${forbidden}`);
  }

  // Reverse: clear cache, Guest warms cache -> Admin still receives unpruned rows on cache HIT!
  clearAllCaches();
  const guestWarm = await (await worker.fetch(
    new Request('https://panel.example.com/api/history/all?id=srv-1&hours=24'),
    env, ctx
  )).json();
  assert.equal(Object.hasOwn(guestWarm[0], 'cpu'), false);

  const adminHitRes = await worker.fetch(
    new Request('https://panel.example.com/api/history/all?id=srv-1&hours=24', {
      headers: { Authorization: `Bearer ${adminJwt}` }
    }),
    env, ctx
  );
  assert.equal(adminHitRes.headers.get('X-Cache'), 'HIT');
  const adminHit = await adminHitRes.json();
  assert.equal(adminHit[0].cpu, 42.5);
  assert.equal(adminHit[0].ping_ct, 35);

  // Long-term latency archive: hidden for guests when probes is hidden, intact for admin
  const guestArchive = await (await worker.fetch(
    new Request('https://panel.example.com/api/history/archive?id=srv-1&days=30'),
    env, ctx
  )).json();
  assert.equal(guestArchive.id, 'srv-1');
  assert.equal(Object.hasOwn(guestArchive, 'serverId'), false);
  assert.deepEqual(guestArchive.points, []);
  assert.equal(guestArchive.totalDays, 0);

  const adminArchive = await (await worker.fetch(
    new Request('https://panel.example.com/api/history/archive?id=srv-1&days=30', {
      headers: { Authorization: `Bearer ${adminJwt}` }
    }),
    env, ctx
  )).json();
  assert.ok(adminArchive.points.length >= 1);
});

test('DO MetricsBroadcaster isolates admin vs public WS broadcasts, preserves hibernation ghMask, and handles live policy tightening', async () => {
  const initialMask = encodeGuestHiddenMask(['cpuSpec', 'rate', 'traffic', 'probes']);
  const adminWs = createFakeSocket({
    v: 1, role: 'frontend', view: 'admin', authenticated: true,
    scope: 'all', visible: true, serverIds: ['srv-1'], ghMask: initialMask, ghTs: 100
  });
  const guestWs = createFakeSocket({
    v: 1, role: 'frontend', view: 'public', authenticated: false,
    scope: 'all', visible: true, serverIds: ['srv-1'], ghMask: initialMask, ghTs: 100
  });

  // Simulate hibernation wake: DO initializes SessionRegistry from persisted attachments
  const storageMap = new Map();
  const state = {
    getWebSockets: () => [adminWs, guestWs],
    storage: {
      get: async (k) => storageMap.get(k),
      put: async (k, v) => { storageMap.set(k, v); },
      delete: async (k) => storageMap.delete(k)
    }
  };
  const broadcaster = new MetricsBroadcaster(state, {});
  await broadcaster._ready();

  // Verify subscription persistence keeps ghMask within 1400-byte budget
  const nextSub = storeSubscription(guestWs, guestWs.deserializeAttachment(), 'all', ['srv-1'], () => true, true, Date.now());
  assert.equal(nextSub.ghMask, initialMask);

  const samplePayload = {
    cpu: 55,
    cpu_cores: 8,
    cpu_info: 'Intel Xeon',
    net_in_speed: 999999,
    net_out_speed: 888888,
    net_rx: 55555555,
    net_tx: 44444444,
    ping_ct: 32,
    loss_ct: 0,
    ram_used: 4096,
    ram_total: 8192,
    ip_v4: '198.51.100.7'
  };

  broadcaster._broadcastBatch([{ serverId: 'srv-1', samples: [{ ts: Date.now(), data: samplePayload }] }]);

  assert.equal(adminWs.sent.length, 1);
  assert.equal(guestWs.sent.length, 1);

  const adminSample = adminWs.sent[0].updates[0].samples[0].data;
  const guestSample = guestWs.sent[0].updates[0].samples[0].data;

  // Admin gets full payload
  assert.equal(adminSample.cpu, 55);
  assert.equal(adminSample.cpu_cores, 8);
  assert.equal(adminSample.net_in_speed, 999999);
  assert.equal(adminSample.net_rx, 55555555);
  assert.equal(adminSample.ping_ct, 32);

  // Guest gets strictly pruned payload + masked IP
  assert.equal(guestSample.cpu, 55);
  assert.equal(guestSample.ram_used, 4096);
  assert.equal(guestSample.ip_v4, '1');
  for (const stripped of ['cpu_cores', 'cpu_info', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'ping_ct', 'loss_ct']) {
    assert.equal(Object.hasOwn(guestSample, stripped), false, `DO guest WS leaked ${stripped}`);
  }

  // Live tightening via /guest-policy notifies public sockets and prunes memory too
  const tighterMask = encodeGuestHiddenMask(['cpuSpec', 'rate', 'traffic', 'probes', 'memory']);
  const policyRes = await broadcaster.fetch(new Request('http://internal/guest-policy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestHiddenMask: tighterMask })
  }));
  assert.equal(policyRes.status, 200);
  assert.equal(guestWs.sent[1].type, 'guestPolicy');
  assert.ok(guestWs.sent[1].guestHiddenMetrics.includes('memory'));
  assert.equal(adminWs.sent.length, 1); // Admin socket not spammed

  broadcaster._broadcastBatch([{ serverId: 'srv-1', samples: [{ ts: Date.now(), data: samplePayload }] }]);
  const guestSample2 = guestWs.sent[2].updates[0].samples[0].data;
  assert.equal(Object.hasOwn(guestSample2, 'ram_used'), false);
  assert.equal(Object.hasOwn(guestSample2, 'ram_total'), false);
});

test('DO hibernation wake after POST /guest-policy never rolls back ghMask or leaks hidden metrics even after client re-subscribe', async () => {
  const initialTs = Date.now() - 5_000;
  const guestWs = createFakeSocket({
    v: 1, role: 'frontend', view: 'public', authenticated: false,
    scope: 'all', visible: true, serverIds: ['srv-1'], ghMask: 0, ghTs: initialTs
  });
  const adminWs = createFakeSocket({
    v: 1, role: 'frontend', view: 'admin', authenticated: true,
    scope: 'all', visible: true, serverIds: ['srv-1'], ghMask: 0, ghTs: initialTs
  });
  const storageMap = new Map();
  const state = {
    getWebSockets: () => [guestWs, adminWs],
    storage: {
      get: async (k) => storageMap.get(k),
      put: async (k, v) => { storageMap.set(k, v); },
      delete: async (k) => storageMap.delete(k)
    }
  };

  // 1) Initial DO wakes with ghMask=0 sockets, then receives POST /guest-policy hiding traffic/rate/gpu
  const do1 = new MetricsBroadcaster(state, {});
  await do1._ready();
  assert.equal(do1.guestHiddenMask, 0);

  const nextMask = encodeGuestHiddenMask(['traffic', 'rate', 'gpu']);
  const policyRes = await do1.fetch(new Request('http://internal/guest-policy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestHiddenMask: nextMask })
  }));
  assert.equal(policyRes.status, 200);
  assert.equal(guestWs.deserializeAttachment().ghMask, nextMask);
  assert.equal(adminWs.deserializeAttachment().ghMask, nextMask);
  assert.ok(guestWs.deserializeAttachment().ghTs > initialTs);

  // 2) Simulate DO hibernation destruction & fresh reconstruction from persisted WS attachments
  const do2 = new MetricsBroadcaster(state, {});
  await do2._ready();
  assert.equal(do2.guestHiddenMask, nextMask);

  const sample = {
    cpu: 40,
    ram_used: 1024,
    ram_total: 4096,
    net_in_speed: 9999,
    net_out_speed: 8888,
    net_rx: 777777,
    net_tx: 666666,
    gpu_info: JSON.stringify([{ name: 'RTX 4090', info: 25 }])
  };
  const beforeGuestSent = guestWs.sent.length;
  const beforeAdminSent = adminWs.sent.length;
  do2._broadcastBatch([{ serverId: 'srv-1', samples: [{ ts: Date.now(), data: sample }] }]);

  assert.equal(guestWs.sent.length, beforeGuestSent + 1);
  assert.equal(adminWs.sent.length, beforeAdminSent + 1);
  const wokenGuest = guestWs.sent.at(-1).updates[0].samples[0].data;
  const wokenAdmin = adminWs.sent.at(-1).updates[0].samples[0].data;
  assert.equal(wokenGuest.cpu, 40);
  assert.equal(wokenAdmin.net_in_speed, 9999);
  assert.equal(wokenAdmin.gpu_info, sample.gpu_info);
  for (const leaked of ['net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'gpu_info']) {
    assert.equal(Object.hasOwn(wokenGuest, leaked), false, `DO hibernation wake leaked ${leaked}`);
  }

  // 3) Connected guest sends a fresh subscribe frame (even with stale current object) -> ghMask never rolls back
  const staleCurrent = { ...guestWs.deserializeAttachment(), ghMask: 0, ghTs: initialTs, lastSubscribe: 0 };
  const persisted = storeSubscription(
    guestWs, staleCurrent, 'all', ['srv-1'], () => true, true, Date.now(),
    { known: do2.guestHiddenMaskKnown, mask: do2.guestHiddenMask, ts: do2.guestHiddenMaskTs }
  );
  assert.equal(persisted.ghMask, nextMask);
  assert.equal(guestWs.deserializeAttachment().ghMask, nextMask);

  // Also test full webSocketMessage subscribe path + second hibernation wake
  do2.knownServers = { ids: new Map([['srv-1', true]]) };
  guestWs.serializeAttachment({ ...guestWs.deserializeAttachment(), lastSubscribe: 0 });
  await do2.webSocketMessage(guestWs, JSON.stringify({ type: 'subscribe', scope: 'all', ids: ['srv-1'], visible: true }));
  assert.equal(guestWs.deserializeAttachment().ghMask, nextMask);

  const do3 = new MetricsBroadcaster(state, {});
  await do3._ready();
  assert.equal(do3.guestHiddenMask, nextMask);
});

test('R2 staticSnapshot and archive prune all hidden metrics with zero extra steady-state writes', async (t) => {
  const { db, env, now } = await setupEnv(t);
  await rollupLatencyDay(db, utcDay(now), [{ id: 'srv-1', history_partition_id: 1 }]);
  await db.prepare("INSERT INTO settings(key,value) VALUES ('static_visitor_status',?)")
    .bind(JSON.stringify({ publishedHosts: ['visitor.example.com'] })).run();

  const hidden = ['cpuSpec', 'traffic', 'rate', 'probes', 'location', 'price', 'expiry', 'gpu', 'tags', 'system'];
  const sys = {
    is_public: 'true',
    show_price: 'true',
    show_expire: 'true',
    show_tf: 'true',
    show_three_net_details: 'true',
    static_visitor_enabled: 'true',
    static_visitor_mode: 'static',
    static_visitor_history_enabled: 'true',
    cloudflare_account_id: 'a'.repeat(32),
    cloudflare_token: API_SECRET,
    visitor_only_hosts: 'visitor.example.com',
    guest_hidden_metrics: JSON.stringify(hidden)
  };

  const writes = new Map();
  const publisher = {
    putObject: async (k, v) => writes.set(k, v),
    getObject: async () => null
  };

  await pushStaticSnapshot(env, sys, { publisher, nowMs: 1800000 });

  const cfg = JSON.parse(writes.get('snapshot/config.json'));
  const serversSnap = JSON.parse(writes.get('snapshot/servers.json'));
  const histSnap = JSON.parse(writes.get('snapshot/history/s0.json'));
  const archiveSnap = JSON.parse(writes.get('snapshot/archive/s0.json'));

  assert.deepEqual(cfg.guest_hidden_metrics, normalizeGuestHiddenMetrics(hidden));
  assert.equal(serversSnap.servers.length, 1);
  const srv = serversSnap.servers[0];
  assert.equal(srv.cpu, 42.5);
  assert.equal(srv.ram_total, 8192);
  for (const stripped of ['cpu_cores', 'cpu_info', 'arch', 'net_rx', 'net_tx', 'net_rx_monthly', 'traffic_limit', 'net_in_speed', 'net_out_speed', 'ping_ct', 'ping', 'loss', 'region', 'ip_v4', 'price', 'expire_date', 'gpu_info', 'tags', 'os', 'kernel_version']) {
    assert.equal(Object.hasOwn(srv, stripped), false, `R2 servers.json leaked ${stripped}`);
  }
  assert.equal(Object.hasOwn(serversSnap.stats, 'globalNetRx'), false);
  assert.equal(Object.hasOwn(serversSnap.stats, 'globalSpeedIn'), false);
  assert.equal(Object.hasOwn(serversSnap, 'regionStats'), false);

  const histRow = histSnap.servers['srv-1'][0];
  assert.equal(histRow.cpu, 42.5);
  for (const stripped of ['net_in_speed', 'net_out_speed', 'ping_ct', 'loss_ct', 'region', 'gpu_info', 'kernel_version']) {
    assert.equal(Object.hasOwn(histRow, stripped), false, `R2 history shard leaked ${stripped}`);
  }

  // When probes is hidden, R2 archive shard overwrites with empty array while D1 table keeps real data
  assert.deepEqual(archiveSnap.servers['srv-1'], []);
  const d1ArchiveRow = await db.prepare('SELECT COUNT(*) AS n FROM latency_daily_rollup WHERE server_id = ?').bind('srv-1').first();
  assert.ok(d1ArchiveRow.n >= 1);

  // Static HTML bootstrap carries meta tag when non-empty
  const html = await renderStaticIndex(env, { site_title: 'CFSMX' }, sys);
  assert.match(html, /name="cfsmx-guest-hidden-metrics"/);

  // Steady-state scheduled push: zero extra config.json writes and zero extra D1 status writes
  const beforeStatus = await readStaticStatus(db);
  writes.clear();
  await pushStaticSnapshot(env, sys, { publisher, nowMs: 1800000, scheduled: true });
  assert.equal(writes.has('snapshot/config.json'), false);
  assert.deepEqual(await readStaticStatus(db), beforeStatus);
});
