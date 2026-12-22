import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';
import { initDatabase, saveMetricsHistory, weeklyCleanup } from '../src/database/schema.js';
import { createHistoryTableSql } from '../src/utils/historyFields.js';
import { runDailyLatencyArchive } from '../src/services/latencyArchive.js';
import { inspectD1Storage } from '../src/services/d1StorageGuard.js';
import { staticSnapshotDue } from '../src/services/staticSnapshot.js';
import { dayMs, utcDay } from '../src/shared/latencyArchiveRollup.js';
import {
  findServerDdnsConfig, loadCachedDdnsMap, upsertServerDdnsConfig, updateServerDdnsSyncState,
} from '../src/services/harnessStorage.js';

async function fixture(t) {
  const mf = new Miniflare({
    modules: true, script: 'export default {fetch(){return new Response()}}', d1Databases: { DB: 'budget' },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await initDatabase(db);
  const queries = [];
  const DB = {
    prepare(sql) {
      queries.push(sql);
      return db.prepare(sql);
    },
    batch(statements) {
      assert.ok(statements.length <= 50);
      return db.batch(statements);
    },
  };
  return { db, DB, queries };
}

test('归档逐条检查主键计划、14 天回填、周日跨表与整点零历史读取', async t => {
  const { db, DB, queries } = await fixture(t);
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const name of ['metrics_history', 'metrics_history_old']) sqlite.exec(createHistoryTableSql(name));
  const sunday = Date.parse('2026-03-01');
  await db.prepare("INSERT INTO servers(id,name,history_partition_id) VALUES ('demo','demo',1)").run();
  for (let i = 14; i >= 0; i--)
    await saveMetricsHistory(db, 'demo', 1, { ping_ct: 10, loss_ct: 0 }, '', sunday - i * dayMs + 1000);
  for (const n of [3, 6, 9, 12, 14]) {
    const state = await runDailyLatencyArchive({ DB }, {}, new Date(sunday));
    assert.equal(state.stats.archiveRows, n);
    assert.equal(state.backfilled, n === 14);
  }
  assert.ok((await weeklyCleanup(db, new Date(sunday))).success);
  for (const offset of [60000, 120000])
    await saveMetricsHistory(db, 'demo', 1, { ping_ct: 40, loss_ct: 3 }, '', sunday + offset);
  const monday = sunday + dayMs;
  const state = await runDailyLatencyArchive({ DB }, {}, new Date(monday));
  assert.equal(state.stats.archiveRows, 15);
  const row = await db.prepare('SELECT * FROM latency_daily_rollup WHERE day=?').bind(utcDay(sunday)).first();
  assert.deepEqual(JSON.parse(row.summary_json).ct, [30, 40, 20]);
  assert.ok(!queries.some(sql => /SELECT\s+DISTINCT/i.test(sql)));
  const history = queries.filter(sql => /FROM metrics_history/.test(sql));
  assert.equal(history.length, 16);
  assert.ok(history.some(sql => sql.includes('metrics_history_old')));
  for (const sql of history) {
    const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(r => r.detail).join('\n');
    assert.doesNotMatch(plan, /AUTOMATIC|SCAN metrics_history(?:_old)?|TEMP B-TREE/);
    assert.match(plan, /SEARCH metrics_history(?:_old)? USING INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/);
  }
  queries.length = 0;
  for (let hour = 1; hour < 24; hour++)
    await runDailyLatencyArchive({ DB }, {}, new Date(monday + hour * 3600000));
  assert.equal((await inspectD1Storage(DB)).archiveRows, 15);
  assert.ok(!queries.some(sql => /metrics_history|latency_daily_rollup|FROM servers/.test(sql)));
});

test('DDNS 单机与列表缓存 60 秒，保存失效、同步刷新', async t => {
  const { DB, queries } = await fixture(t);
  const save = domain => upsertServerDdnsConfig(DB, 'demo', { domain });
  assert.ok((await save('a.example.com')).ok);
  const now = Date.now();
  queries.length = 0;
  for (const offset of [0, 59999, 60000]) await findServerDdnsConfig(DB, 'demo', now + offset);
  assert.equal(queries.length, 2);
  assert.ok(queries.every(sql => sql.includes('WHERE server_id = ?')));
  queries.length = 0;
  for (const offset of [0, 59999, 60000]) await loadCachedDdnsMap(DB, now + offset);
  assert.equal(queries.length, 2);
  assert.ok((await save('b.example.com')).ok);
  assert.equal((await loadCachedDdnsMap(DB)).get('demo').domain, 'b.example.com');
  await updateServerDdnsSyncState(DB, 'demo', { last_status: 'ok' });
  assert.equal((await findServerDdnsConfig(DB, 'demo')).last_status, 'ok');
});

test('静态快照按可见台数分片，空闲分钟复用缓存', async () => {
  const sys = { is_public: 'true', static_visitor_mode: 'static', static_visitor_enabled: 'true' };
  let reads = 0;
  const db = { prepare() {
    reads++;
    return { first: () => ({ value: JSON.stringify({ serversCount: 50 }) }) };
  } };
  for (const minute of [1, 5, 7, 11]) assert.equal(await staticSnapshotDue(db, sys, minute * 60000), false);
  assert.equal(await staticSnapshotDue(db, sys, 180000), true);
  assert.equal(reads, 1);
});
