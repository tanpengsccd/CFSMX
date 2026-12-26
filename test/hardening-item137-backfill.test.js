import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';

import worker from '../src/index.js';
import { initDatabase, getLatestMetrics, getMetricsHistory, saveMetricsHistory } from '../src/database/schema.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { saveSiteOptions, clearSiteSettingsCache } from '../src/utils/settings.js';
import { describeAgentConfig } from '../src/utils/agentConfig.js';
import { ensureLatencyArchiveTable, queryArchive, readState, rollupLatencyDay } from '../src/services/latencyArchive.js';
import { resetBackfillRateLimitForTest } from '../src/handlers/backfill.js';
import { dayMs, utcDay } from '../src/shared/latencyArchiveRollup.js';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: { DB: 'item137-backfill-test-db' },
  cf: false
});

after(async () => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();
  await mf.dispose();
});

const db = await mf.getD1Database('DB');
await initDatabase(db);

const PANEL = 'https://panel.example.com';
const INGEST = 'https://ingest.example.com';
const VISITOR = 'https://status.example.com';
const SECRET = 'demo_secret_placeholder_item137';

function createEnv(extra = {}) {
  return {
    API_SECRET: SECRET,
    DB: db,
    METRICS_BROADCASTER: {
      idFromName() {
        assert.fail('Backfill must NEVER touch METRICS_BROADCASTER DO');
      },
      get() {
        assert.fail('Backfill must NEVER touch METRICS_BROADCASTER DO');
      }
    },
    ...extra
  };
}

function makeHistoryPayload(serverId, bucketTsList) {
  return {
    schema_version: 1,
    server_id: serverId,
    tier: 'history',
    bucket_seconds: 600,
    skip_alerts: true,
    points: bucketTsList.map((bucketTs, idx) => ({
      bucket_ts: bucketTs,
      sample_count: 30,
      cpu_avg: 18.5 + idx,
      cpu_max: 42.0 + idx,
      ram_total: 4096,
      ram_used_avg: 1420 + idx * 10,
      swap_total: 1024,
      swap_used_avg: 16,
      disk_total: 40960,
      disk_used: 12800,
      disk_max: {
        read_bps: 1048576,
        write_bps: 524288,
        read_iops: 42.5,
        write_iops: 28.0,
        await_ms: 1.2,
        util: 4.5
      },
      net_in_speed_max: 1250000,
      net_out_speed_max: 980000,
      net_rx: 9876543210,
      net_tx: 1234567890,
      net_rx_monthly: 456789012,
      net_tx_monthly: 234567890,
      processes_max: 142,
      tcp_conn_max: 38,
      udp_conn_max: 6,
      ping_ct_avg: 28 + idx,
      ping_cu_avg: 31,
      ping_cm_avg: 35,
      ping_bd_avg: 22,
      ping_node_1_avg: null,
      ping_node_2_avg: null,
      ping_node_3_avg: null,
      ping_node_4_avg: null,
      loss_ct_avg: 0,
      loss_cu_avg: 0,
      loss_cm_avg: 1,
      loss_bd_avg: 0,
      loss_node_1_avg: null,
      loss_node_2_avg: null,
      loss_node_3_avg: null,
      loss_node_4_avg: null
    }))
  };
}

function makeDailyRollupPayload(serverId, dayTsList) {
  return {
    schema_version: 1,
    server_id: serverId,
    tier: 'daily_rollup',
    bucket_seconds: 86400,
    skip_alerts: true,
    points: dayTsList.map((bucketTs, idx) => ({
      bucket_ts: bucketTs,
      utc_date: utcDay(bucketTs),
      sample_count: 1440,
      cpu_avg: 15.2 + idx,
      cpu_max: 64.0,
      ram_used_avg: 1350,
      ram_used_max: 1920,
      ram_total: 4096,
      disk_used: 12700,
      disk_total: 40960,
      net_in_speed_max: 5242880,
      net_out_speed_max: 3145728,
      net_rx_delta: 1073741824,
      net_tx_delta: 536870912,
      ping_ct_avg: 29 + idx,
      ping_cu_avg: 32,
      ping_cm_avg: 36,
      ping_bd_avg: 23,
      loss_ct_avg: 0,
      loss_cu_avg: 0,
      loss_cm_avg: 1,
      loss_bd_avg: 0
    }))
  };
}

async function seedServer(id, partitionId, createdTs) {
  await db.prepare(`
    INSERT OR REPLACE INTO servers (id, name, history_partition_id, timestamp, traffic_alert_state)
    VALUES (?, ?, ?, ?, ?)
  `).bind(id, `Node-${id}`, partitionId, createdTs, 'clean').run();
  clearAllCaches();
}

test('cfsmx-agent golden ConfigMD5 vectors match byte-for-byte', async () => {
  const withWss = await describeAgentConfig({
    collect_interval: 2,
    report_interval: 60,
    wss_report_interval: 2,
    reset_day: 1,
    custom_ct: '203.0.113.1:80',
    custom_cu: '203.0.113.2:80',
    custom_cm: '203.0.113.3:80',
    custom_bd: 'example.com:443',
    interface: 'eth0',
    node_1: '198.51.100.10:443',
    connection_mode: 'auto',
    ping_mode: 'tcp'
  }, { wss_report_enabled: 'true' }, 7);
  assert.equal(withWss.md5, '095d847e93174fdcb7cc2947587e0d7d');

  const httpOnly = await describeAgentConfig({
    collect_interval: 0,
    report_interval: 60,
    reset_day: 1,
    connection_mode: 'http',
    ping_mode: 'icmp'
  }, { wss_report_enabled: 'false' }, 7);
  assert.equal(httpOnly.md5, '17d165a2600d358a921258e65d26489a');
});

test('backfill auth, UA verification, custom derived path, host isolation, and Visitor-only domain block', async () => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();

  const now = Date.now();
  const serverId = 'srv-backfill-auth-01';
  await seedServer(serverId, 11, now - 7 * dayMs);
  await saveSiteOptions(db, {
    ua: 'cfsm-custom-ua',
    agent_report_host: 'ingest.example.com',
    agent_report_path: '/u/CustomIngestPath',
    agent_report_host_only: 'true',
    agent_report_host_block_web: 'true',
    visitor_only_hosts: 'status.example.com',
    is_public: 'true',
    turnstile_enabled: 'true',
    turnstile_secret_key: 'turnstile_demo_secret'
  });

  const env = createEnv();
  const bucketTs = Math.floor((now - 3600_000) / 600_000) * 600_000;
  const body = JSON.stringify(makeHistoryPayload(serverId, [bucketTs]));

  // 1. Visitor-only domain MUST strictly block both canonical & derived backfill paths (404)
  for (const p of ['/api/agent/backfill', '/u/CustomIngestPath/backfill']) {
    const res = await worker.fetch(new Request(VISITOR + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm-custom-ua' },
      body
    }), env, { waitUntil() {} });
    assert.equal(res.status, 404, `visitor-only host must block ${p}`);
  }

  // 2. Panel host blocked with 404 when agent_report_host_only === 'true'
  for (const p of ['/api/agent/backfill', '/u/CustomIngestPath/backfill']) {
    const res = await worker.fetch(new Request(PANEL + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm-custom-ua' },
      body
    }), env, { waitUntil() {} });
    assert.equal(res.status, 404, `isolated panel host must block ${p}`);
  }

  // 3. Dedicated ingest host accepts canonical /api/agent/backfill AND derived /u/CustomIngestPath/backfill
  //    Wrong secret -> 401 (no X-Ua header leak)
  const badSecret = await worker.fetch(new Request(INGEST + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': 'wrong', 'User-Agent': 'cfsm-custom-ua' },
    body
  }), env, { waitUntil() {} });
  assert.equal(badSecret.status, 401);
  assert.equal(badSecret.headers.get('X-Ua'), null);

  //    Wrong User-Agent -> 403 (no X-Ua header leak)
  const badUa = await worker.fetch(new Request(INGEST + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'curl/8.0' },
    body
  }), env, { waitUntil() {} });
  assert.equal(badUa.status, 403);
  assert.equal(badUa.headers.get('X-Ua'), null);

  //    Non-POST method -> 405
  const getMethod = await worker.fetch(new Request(INGEST + '/api/agent/backfill', {
    method: 'GET',
    headers: { 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm-custom-ua' }
  }), env, { waitUntil() {} });
  assert.equal(getMethod.status, 405);
  assert.equal(getMethod.headers.get('Allow'), 'POST');

  //    Canonical /api/agent/backfill succeeds (and bypasses global Turnstile)
  const okCanonical = await worker.fetch(new Request(INGEST + '/api/agent/backfill', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CFSM-Secret': SECRET,
      'User-Agent': 'cfsm-custom-ua',
      'X-Agent-Config-Schema': '7',
      'X-Agent-Version': '0.1.0-beta.1'
    },
    body
  }), env, { waitUntil() {} });
  assert.equal(okCanonical.status, 200);
  assert.equal(okCanonical.headers.get('X-Ua'), 'cfsm-custom-ua');
  const canonicalJson = await okCanonical.json();
  assert.deepEqual(canonicalJson, {
    ok: true,
    accepted: 1,
    deduplicated: 0,
    highest_bucket_ts: bucketTs,
    retry_after_sec: 20
  });

  //    Custom derived path /u/CustomIngestPath/backfill works and deduplicates the already-inserted bucket
  resetBackfillRateLimitForTest();
  const okDerived = await worker.fetch(new Request(INGEST + '/u/CustomIngestPath/backfill', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CFSM-Secret': SECRET,
      'User-Agent': 'cfsm-custom-ua',
      'X-Agent-Version': '0.1.0-beta.1'
    },
    body
  }), env, { waitUntil() {} });
  assert.equal(okDerived.status, 200);
  const derivedJson = await okDerived.json();
  assert.deepEqual(derivedJson, {
    ok: true,
    accepted: 0,
    deduplicated: 1,
    highest_bucket_ts: bucketTs,
    retry_after_sec: 20
  });
});

test('tier=history idempotency, zero live-state overwrite, zero alerts, and history query visibility', async (t) => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();

  const now = Date.now();
  const serverId = 'srv-backfill-hist-02';
  const createdTs = now - 5 * dayMs;
  await seedServer(serverId, 12, createdTs);
  await saveSiteOptions(db, {
    ua: 'cfsm',
    agent_report_host: '',
    agent_report_path: '',
    agent_report_host_only: 'false',
    visitor_only_hosts: '',
    turnstile_enabled: 'false'
  });

  // Seed a newer live heartbeat first so we verify backfill NEVER overwrites live status
  const liveTs = now - 30_000;
  const liveWrite = await saveMetricsHistory(db, serverId, 12, {
    cpu: 7.5,
    ram_total: 4096,
    ram_used: 900,
    ping_ct: 19,
    loss_ct: 0
  }, 'JP', liveTs, '0.1.0-beta.1');
  assert.equal(liveWrite.ok, true);

  let outboundFetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    outboundFetchCount++;
    return new Response('unexpected alert fetch', { status: 500 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const env = createEnv();
  const baseBucket = Math.floor((now - 3 * 3600_000) / 600_000) * 600_000;
  const buckets = [baseBucket, baseBucket + 600_000, baseBucket + 1200_000];
  // Include an in-batch duplicate to verify in-batch dedup as well
  const payload = makeHistoryPayload(serverId, [...buckets, buckets[1]]);

  const res1 = await worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CFSM-Secret': SECRET,
      'User-Agent': 'cfsm',
      'X-Agent-Version': '0.1.0-beta.1'
    },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.deepEqual(json1, {
    ok: true,
    accepted: 3,
    deduplicated: 1,
    highest_bucket_ts: buckets[2],
    retry_after_sec: 20
  });

  // Re-submitting same payload is 100% idempotent
  resetBackfillRateLimitForTest();
  const res2 = await worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CFSM-Secret': SECRET,
      'User-Agent': 'cfsm'
    },
    body: JSON.stringify(makeHistoryPayload(serverId, buckets))
  }), env, { waitUntil() {} });
  assert.equal(res2.status, 200);
  const json2 = await res2.json();
  assert.equal(json2.accepted, 0);
  assert.equal(json2.deduplicated, 3);

  // Verify servers row untouched (timestamp & traffic_alert_state unchanged)
  const serverRow = await db.prepare('SELECT timestamp, traffic_alert_state FROM servers WHERE id = ?').bind(serverId).first();
  assert.equal(serverRow.timestamp, createdTs);
  assert.equal(serverRow.traffic_alert_state, 'clean');

  // Verify latest metrics is STILL the newer live heartbeat (cpu=7.5), NOT backfilled history
  const latest = await getLatestMetrics(db, serverId);
  assert.equal(latest.timestamp, liveTs);
  assert.equal(latest.cpu, 7.5);

  // Verify ZERO alert webhooks fired
  assert.equal(outboundFetchCount, 0);

  // Verify backfilled history rows are queryable by existing history endpoint logic
  const historyRows = await getMetricsHistory(db, serverId, 6, 'cpu,ping_ct,disk_read_bps', {
    id: serverId,
    history_partition_id: 12,
    timestamp: createdTs
  });
  assert.ok(historyRows.some((r) => r.timestamp === buckets[0] && r.cpu === 18.5 && r.ping_ct === 28));
  assert.ok(historyRows.some((r) => r.timestamp === buckets[2] && r.cpu === 20.5));
});

test('tier=daily_rollup idempotency, archive compatibility, non-clobber of existing panel rollups, and EXPLAIN zero SCAN', async (t) => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();

  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now });

  const serverId = 'srv-backfill-daily-03';
  await seedServer(serverId, 13, now - 40 * dayMs);
  await saveSiteOptions(db, {
    ua: 'cfsm',
    agent_report_host: '',
    agent_report_path: '',
    agent_report_host_only: 'false',
    visitor_only_hosts: ''
  });

  // Pre-seed one day via existing panel rollupLatencyDay to prove backfill NEVER clobbers richer panel data
  const existingDayTs = Date.UTC(2026, 11, 10, 0, 0, 0);
  const existingDay = utcDay(existingDayTs);
  await saveMetricsHistory(db, serverId, 13, { ping_ct: 99, loss_ct: 0 }, '', existingDayTs + 60_000);
  await rollupLatencyDay(db, existingDay, [{ id: serverId, history_partition_id: 13 }], ['metrics_history']);
  const beforeState = await readState(db, 'latency_archive_state');
  const beforeRows = beforeState.stats.archiveRows;

  const newDay1 = Date.UTC(2026, 11, 11, 0, 0, 0);
  const newDay2 = Date.UTC(2026, 11, 12, 0, 0, 0);

  const env = createEnv();
  const res1 = await worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm' },
    body: JSON.stringify(makeDailyRollupPayload(serverId, [existingDayTs, newDay1, newDay2]))
  }), env, { waitUntil() {} });
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.deepEqual(json1, {
    ok: true,
    accepted: 2,
    deduplicated: 1,
    highest_bucket_ts: newDay2,
    retry_after_sec: 20
  });

  // Panel-computed existingDay MUST still have ping_ct=99 (not overwritten by backfill's 29)
  const existingRow = await db.prepare('SELECT summary_json FROM latency_daily_rollup WHERE server_id=? AND day=?')
    .bind(serverId, existingDay).first();
  assert.equal(JSON.parse(existingRow.summary_json).ct[0], 99);

  // Newly backfilled days MUST be readable via existing queryArchive()
  const archived = await queryArchive(db, serverId, 30, now);
  const d1Point = archived.points.find((p) => p.day === utcDay(newDay1));
  const d2Point = archived.points.find((p) => p.day === utcDay(newDay2));
  assert.ok(d1Point, 'newDay1 must appear in queryArchive');
  assert.equal(d1Point.ping_ct, 30);
  assert.equal(d1Point.loss_cm, 1);
  assert.ok(d2Point, 'newDay2 must appear in queryArchive');
  assert.equal(d2Point.ping_ct, 31);

  // Resource rollup row persisted with full fidelity
  const resRow = await db.prepare('SELECT summary_json FROM agent_daily_resource_rollup WHERE server_id=? AND day=?')
    .bind(serverId, utcDay(newDay1)).first();
  assert.ok(resRow);
  const parsedRes = JSON.parse(resRow.summary_json);
  assert.equal(parsedRes.net_rx_delta, 1073741824);
  assert.equal(parsedRes.ram_total, 4096);

  // Archive stats counter incremented accurately by exactly 2
  const afterState = await readState(db, 'latency_archive_state');
  assert.equal(afterState.stats.archiveRows, beforeRows + 2);

  // Repeat submission is 100% idempotent and stats stay unchanged
  resetBackfillRateLimitForTest();
  const res2 = await worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm' },
    body: JSON.stringify(makeDailyRollupPayload(serverId, [existingDayTs, newDay1, newDay2]))
  }), env, { waitUntil() {} });
  assert.equal(res2.status, 200);
  const json2 = await res2.json();
  assert.equal(json2.accepted, 0);
  assert.equal(json2.deduplicated, 3);
  const afterReplayState = await readState(db, 'latency_archive_state');
  assert.equal(afterReplayState.stats.archiveRows, beforeRows + 2);

  // EXPLAIN QUERY PLAN check: zero SCAN on latency_daily_rollup
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)');
  await ensureLatencyArchiveTable({
    prepare(sql) {
      return { run: () => sqlite.exec(sql) };
    }
  });
  const plan = sqlite.prepare(`
    EXPLAIN QUERY PLAN
    WITH incoming AS (
      SELECT value->>0 AS id, value->>1 AS date, value->>3 AS summary FROM json_each(?)
    ), delta AS (
      SELECT COUNT(*) AS n
      FROM incoming LEFT JOIN latency_daily_rollup ON server_id=id AND day=date
      WHERE latency_daily_rollup.server_id IS NULL
    )
    SELECT n FROM delta
  `).all().map((r) => r.detail).join('\n');
  assert.doesNotMatch(plan, /SCAN latency_daily_rollup|AUTOMATIC/);
  assert.match(plan, /SEARCH latency_daily_rollup USING PRIMARY KEY/);
});

test('backfill rate limiting returns 429 + Retry-After and strict validation rejects bad payloads/tiers/timestamps/servers', async () => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();

  const now = Date.now();
  const serverId = 'srv-backfill-guard-04';
  const otherServerId = 'srv-backfill-guard-05';
  await seedServer(serverId, 14, now - 5 * dayMs);
  await seedServer(otherServerId, 15, now - 5 * dayMs);
  await saveSiteOptions(db, {
    ua: 'cfsm',
    agent_report_host: '',
    agent_report_path: '',
    agent_report_host_only: 'false',
    visitor_only_hosts: ''
  });

  const env = createEnv();
  const post = (bodyStr) => worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm' },
    body: bodyStr
  }), env, { waitUntil() {} });

  // Malformed JSON -> 400
  assert.equal((await post('{not-json')).status, 400);

  // Invalid tier -> 422
  assert.equal((await post(JSON.stringify({
    schema_version: 1,
    server_id: serverId,
    tier: 'raw_stream',
    bucket_seconds: 600,
    skip_alerts: true,
    points: [{ bucket_ts: now - 600_000 }]
  }))).status, 422);

  // Future bucket_ts -> 422 (must NOT consume rate limit slot!)
  assert.equal((await post(JSON.stringify(makeHistoryPayload(serverId, [now + 3600_000])))).status, 422);

  // Too old history bucket_ts (> 8 days) -> 422
  assert.equal((await post(JSON.stringify(makeHistoryPayload(serverId, [now - 10 * dayMs])))).status, 422);

  // Too old daily_rollup (> 366 days) -> 422
  assert.equal((await post(JSON.stringify(makeDailyRollupPayload(serverId, [now - 400 * dayMs])))).status, 422);

  // Too many points (> 48) -> 413
  const manyTs = Array.from({ length: 49 }, (_, i) => Math.floor((now - (i + 2) * 600_000) / 600_000) * 600_000);
  assert.equal((await post(JSON.stringify(makeHistoryPayload(serverId, manyTs)))).status, 413);

  // Non-existent server -> 404 and MUST NOT create a server row
  const missingId = 'srv-does-not-exist-999';
  const missingRes = await post(JSON.stringify(makeHistoryPayload(missingId, [now - 600_000])));
  assert.equal(missingRes.status, 404);
  const ghost = await db.prepare('SELECT id FROM servers WHERE id = ?').bind(missingId).first();
  assert.equal(ghost, null);

  // Valid request succeeds, immediate 2nd request for same server_id triggers 429 + Retry-After
  const validTs = Math.floor((now - 1800_000) / 600_000) * 600_000;
  const firstOk = await post(JSON.stringify(makeHistoryPayload(serverId, [validTs])));
  assert.equal(firstOk.status, 200);

  const throttled = await post(JSON.stringify(makeHistoryPayload(serverId, [validTs - 600_000])));
  assert.equal(throttled.status, 429);
  const retryAfter = Number(throttled.headers.get('Retry-After'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 10, `expected Retry-After >= 10, got ${retryAfter}`);
  const throttledBody = await throttled.json();
  assert.equal(throttledBody.ok, false);
  assert.equal(throttledBody.text, 'rate_limited');
  assert.equal(throttledBody.retry_after_sec, retryAfter);

  // Another server_id is NOT affected by serverId's rate limit
  const otherOk = await post(JSON.stringify(makeHistoryPayload(otherServerId, [validTs])));
  assert.equal(otherOk.status, 200);
});

test('tier=daily_rollup preserves 0ms LAN RTT as 1ms instead of unreachable -1 (P3-1)', async (t) => {
  clearAllCaches();
  clearSiteSettingsCache();
  resetBackfillRateLimitForTest();

  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now });

  const serverId = 'srv-backfill-zero-rtt-06';
  await seedServer(serverId, 16, now - 30 * dayMs);
  await saveSiteOptions(db, {
    ua: 'cfsm',
    agent_report_host: '',
    agent_report_path: '',
    agent_report_host_only: 'false',
    visitor_only_hosts: ''
  });

  const dayTs = Date.UTC(2026, 11, 15, 0, 0, 0);
  const payload = makeDailyRollupPayload(serverId, [dayTs]);
  // Sub-1ms LAN RTT rounded to 0 by agent; null ping with 100% loss stays -1
  payload.points[0].ping_ct_avg = 0;
  payload.points[0].loss_ct_avg = 0;
  payload.points[0].ping_bd_avg = null;
  payload.points[0].loss_bd_avg = 100;

  const env = createEnv();
  const res = await worker.fetch(new Request(PANEL + '/api/agent/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CFSM-Secret': SECRET, 'User-Agent': 'cfsm' },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
  assert.equal(res.status, 200);

  const row = await db.prepare('SELECT summary_json FROM latency_daily_rollup WHERE server_id=? AND day=?')
    .bind(serverId, utcDay(dayTs)).first();
  const summary = JSON.parse(row.summary_json);
  assert.deepEqual(summary.ct, [1, 1, 0], '0ms RTT must be preserved as 1ms, not -1');
  assert.deepEqual(summary.bd, [-1, -1, 1000], 'null ping with 100% loss stays unreachable -1');

  const archived = await queryArchive(db, serverId, 30, now);
  const pt = archived.points.find((p) => p.day === utcDay(dayTs));
  assert.equal(pt.ping_ct, 1);
  assert.equal(pt.ping_bd, null);
  assert.equal(pt.loss_bd, 100);
});
