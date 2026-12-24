import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { getDashboardLatencyHistory, getMetricsHistory, getShardHistory, initDatabase, saveMetricsHistory, weeklyCleanup } from '../src/database/schema.js';
import { createHistoryTableSql } from '../src/utils/historyFields.js';
import { archiveStats, ensureLatencyArchiveTable, pruneArchive, queryArchive, readState, rollupLatencyDay, writeState } from '../src/services/latencyArchive.js';
import { checkDailyD1Storage } from '../src/services/d1StorageGuard.js';
import { clearAllCaches } from '../src/utils/cache.js';

const sunday = Date.parse('2026-12-20');
const hour = 3600000;
const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
test.after(() => mf.dispose());
const db = await mf.getD1Database('DB');
await initDatabase(db);

test('周日 04:00 补轮换，05:00 单机与分片双表采样、重叠去重且走主键', async t => {
  const server = { id: 'rotated', history_partition_id: 1 };
  const save = (h, ping_ct) => saveMetricsHistory(db, server.id, 1, { ping_ct }, '', sunday + h * hour);
  await save(-1, 11);
  await save(2, 22);
  const rotation = await weeklyCleanup(db, new Date(sunday + 4 * hour));
  assert.equal(rotation.stage, 'rotated');
  await save(4.5, 33);
  t.mock.timers.enable({ apis: ['Date'], now: sunday + 5 * hour });
  const sql = new Set();
  const DB = { prepare(query) { sql.add(query); return db.prepare(query); }, batch: statements => db.batch(statements) };
  const values = rows => rows.map(row => row.ping_ct);
  const run = async () => {
    clearAllCaches();
    for (const hours of [6, 24]) {
      const single = await getMetricsHistory(DB, server.id, hours, 'ping_ct', server);
      assert.deepEqual(values(single), [11, 22, 33]);
      clearAllCaches();
      const statement = await getMetricsHistory(DB, server.id, hours, 'ping_ct', server, 120, { oldTableExists: true });
      const [batch] = await DB.batch([statement]);
      assert.deepEqual(values(batch.results.filter(r => r.sample_json).map(r => JSON.parse(r.sample_json))), [11, 22, 33]);
    }
    assert.deepEqual(values((await getShardHistory(DB, [server], 'ping_ct', 120, true))[0]), [11, 22, 33]);
  };
  await run();
  await save(2, 22);
  await run();
  await save(3.75, 44);
  await db.batch([
    db.prepare('INSERT INTO metrics_history_old SELECT * FROM metrics_history WHERE ping_ct=44'),
    db.prepare('DELETE FROM metrics_history WHERE ping_ct=44')
  ]);
  const windows = await getDashboardLatencyHistory(DB, [server], { cache: false });
  assert.ok(windows.get(server.id).ping.some(row => row.ct === 44));
  t.mock.timers.setTime(sunday + 4.25 * hour);
  assert.deepEqual(values(await getMetricsHistory(DB, server.id, 1, 'ping_ct', server)), [44]);
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const name of ['metrics_history', 'metrics_history_old']) sqlite.exec(createHistoryTableSql(name));
  const queries = [...sql].filter(query => query.includes('FROM metrics_history_old'));
  assert.ok(queries.length >= 3);
  for (const query of queries) {
    const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + query).all().map(r => r.detail).join('\n');
    assert.match(plan, /SEARCH metrics_history_old USING INTEGER PRIMARY KEY/);
    assert.match(plan, /SEARCH metrics_history USING INTEGER PRIMARY KEY/);
    assert.doesNotMatch(plan, /SCAN metrics_history|AUTOMATIC/);
  }
  await writeState(db, rotation.weekKey, 1);
  clearAllCaches();
  assert.deepEqual(values(await getMetricsHistory(db, server.id, 6, 'ping_ct', server)), [11, 22]);
});

test('00:00 归档失败不阻断容量检查，01:00 恢复后当日去重', async t => {
  const now = sunday + 86400000;
  t.mock.timers.enable({ apis: ['Date'], now });
  let checks = 0, failArchive = true;
  const DB = { prepare(sql) {
    if (sql.includes('pragma_page_count')) checks++;
    if (sql.includes('FROM servers ORDER BY id ASC') && failArchive) {
      failArchive = false;
      throw new Error('模拟归档失败');
    }
    return db.prepare(sql);
  }, batch: statements => db.batch(statements) };
  const tick = () => worker.scheduled({ cron: '0 * * * *' }, { DB }, {});
  await tick();
  assert.equal((await readState(db, 'latency_archive_state')).lastError, 'archive_failed');
  assert.equal((await readState(db, 'd1_storage_alert_state')).lastCheckedAt, now);
  t.mock.timers.tick(hour);
  await tick();
  assert.equal((await readState(db, 'latency_archive_state')).lastError, '');
  assert.equal(checks, 1);
});

test('容量探测和通知失败不标完成，下个整点重试，成功后去重', async () => {
  let attempts = 0, sent = 0;
  const DB = { prepare(sql) {
    if (sql.includes('pragma_page_count')) return { first: () => ({ db_bytes: ++attempts === 1 ? null : 400 * 1048576 }) };
    if (sql === 'SELECT 1') return { all: () => ({ meta: {} }) };
    return db.prepare(sql);
  } };
  const now = sunday + 2 * 86400000;
  const previous = await readState(db, 'd1_storage_alert_state');
  const check = n => checkDailyD1Storage({ DB }, {}, now + n * hour, () => ({ ok: ++sent > 1 }));
  await assert.rejects(check(0), /storage_unavailable/);
  await assert.rejects(check(1), /storage_notification_failed/);
  assert.deepEqual(await readState(db, 'd1_storage_alert_state'), previous);
  await check(2);
  await check(3);
  assert.equal((await readState(db, 'd1_storage_alert_state')).lastCheckedAt, now + 2 * hour);
  assert.equal(attempts, 3);
  assert.equal(sent, 2);
});

test('十年 50 台归档按日增量、重放、失败回滚与跨批裁剪都使用复合主键', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const sql = new Set();
  const DB = {
    prepare(query) {
      sql.add(query);
      const stmt = sqlite.prepare(query);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        all: () => ({ results: stmt.all(...args) }),
        first: () => stmt.get(...args),
        run: () => ({ meta: stmt.run(...args) }),
        execute: () => stmt.columns().length ? { results: stmt.all(...args) } : { meta: stmt.run(...args) }
      };
    },
    batch(statements) {
      assert.ok(statements.length <= 50);
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(stmt => stmt.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  sqlite.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
  sqlite.exec(createHistoryTableSql('metrics_history'));
  await ensureLatencyArchiveTable(DB);
  sqlite.exec(`WITH RECURSIVE servers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM servers WHERE n<50),
    days(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM days WHERE i<3649)
    INSERT INTO latency_daily_rollup(server_id,day,samples,summary_json)
    SELECT 'node-'||n,date('2026-12-19','-'||i||' days'),1,'{}' FROM servers CROSS JOIN days`);
  const truth = () => ({ ...sqlite.prepare(`SELECT COUNT(*) archiveRows,
    COALESCE(SUM(LENGTH(server_id)+LENGTH(day)+LENGTH(summary_json)+40),0) archiveBytes,
    MIN(day) earliestDay, MAX(day) latestDay FROM latency_daily_rollup`).get() });
  const compare = async () => {
    const { updatedAt, ...stats } = (await readState(DB, 'latency_archive_state')).stats;
    assert.ok(updatedAt);
    assert.deepEqual(stats, truth());
  };
  const servers = [{ id: 'node-1', history_partition_id: 1 }];
  await saveMetricsHistory(DB, 'node-1', 1, { ping_ct: 20 }, '', sunday + hour);
  const rollup = () => rollupLatencyDay(DB, '2026-12-20', servers, ['metrics_history']);
  assert.equal((await archiveStats(DB)).archiveRows, 182500);
  await rollup();
  await compare();
  const sqlForRebuild = [...sql].find(q => q.includes('CROSS JOIN latency_daily_rollup'));
  sql.clear();
  sqlite.exec('UPDATE metrics_history SET ping_ct=1234');
  await rollup();
  await rollup();
  await compare();
  assert.equal(truth().archiveRows, 182501);
  assert.ok(!sql.has(sqlForRebuild));
  const data = await queryArchive(DB, 'node-1', 30, sunday);
  assert.equal(data.points.at(-1).ping_ct, 1234);
  sqlite.exec(`UPDATE metrics_history SET ping_ct=2;
    CREATE TRIGGER abort_write BEFORE UPDATE ON latency_daily_rollup BEGIN SELECT RAISE(ABORT,'rollback'); END`);
  await assert.rejects(rollup(), /rollback/);
  await compare();
  const preview = await pruneArchive(DB, 1, true, new Date(sunday));
  assert.ok(preview.removed > 0);
  assert.equal(truth().archiveRows, 182501);
  assert.deepEqual(await pruneArchive(DB, 1, false, new Date(sunday)), preview);
  await compare();
  assert.equal(truth().archiveRows, 182501 - preview.removed);
  sql.add(sqlForRebuild);
  const plans = [];
  for (const query of sql) {
    if (!query.includes('FROM latency_daily_rollup') && !query.includes('JOIN latency_daily_rollup')) continue;
    const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + query).all().map(r => r.detail).join('\n');
    assert.doesNotMatch(plan, /SCAN latency_daily_rollup|AUTOMATIC/);
    assert.match(plan, /SEARCH latency_daily_rollup USING PRIMARY KEY/);
    if (/DELETE FROM/.test(query)) assert.match(plan, /server_id=\? AND day<\?/);
    plans.push(plan);
  }
  assert.ok(plans.length >= 7);
});
