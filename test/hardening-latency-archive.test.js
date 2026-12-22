import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase, clearHistory, saveMetricsHistory, weeklyCleanup } from '../src/database/schema.js';
import { saveSiteOptions } from '../src/utils/settings.js';
import { aggregateArchive, utcDay, dayMs } from '../src/shared/latencyArchiveRollup.js';
import { queryArchive, runDailyLatencyArchive, pruneArchive, pushArchive, readState, writeState } from '../src/services/latencyArchive.js';
import { checkAndNotifyD1Storage, inspectD1Storage } from '../src/services/d1StorageGuard.js';

test('ISO 周、半月、月及峰值', () => {
  const rows = ['2026-02-15', '2026-02-16', '2026-02-17', '2026-03-01'].map((day, i) => [
    day,
    2,
    { ct: [10 + i, 50 + i, i] },
  ]);
  for (const [days, granularity, n] of [
    [30, 'day', 4],
    [365, 'week', 3],
    [1095, 'biweek', 3],
    [3650, 'month', 2],
  ]) {
    const data = aggregateArchive('demo', days, rows, Date.parse('2026-03-02'));
    assert.equal(data.granularity, granularity);
    assert.equal(data.points.length, n);
    if (days === 3650)
      assert.deepEqual(
        [data.points[0].ping_ct, data.points[0].ping_ct_max, data.points[0].loss_ct],
        [11, 52, 0.1],
      );
  }
});

test('Miniflare 回填、跨表聚合、游客域、轮换及裁剪', async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response()}}',
    d1Databases: { DB: 'archive' },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const env = { DB: db, API_SECRET: 'demo_token_placeholder' };
  await initDatabase(db);
  const sys = {
    is_public: 'true',
    visitor_only_hosts: 'status.example.com',
    surge_shield_mode: 'always_static',
  };
  await saveSiteOptions(db, sys);
  await db
    .prepare(
      "INSERT INTO servers(id,name,history_partition_id,is_hidden) VALUES ('demo','demo',1,'0'),('hidden','hidden',2,'1')",
    )
    .run();
  const now = Date.parse(utcDay(Date.now())) + 3600000;
  assert.equal((await queryArchive(db, 'demo', 30)).totalDays, 0);
  for (let i = 0; i <= 14; i++)
    await saveMetricsHistory(
      db,
      'demo',
      1,
      { ping_ct: 20, loss_ct: 0, ping_cm: null, loss_cm: 100, ping_cu: 'false', loss_cu: 'false' },
      '',
      now - i * dayMs,
    );
  await db
    .prepare('CREATE TABLE metrics_history_old AS SELECT * FROM metrics_history WHERE timestamp < ?')
    .bind(now - 6 * dayMs)
    .run();
  await db
    .prepare('DELETE FROM metrics_history WHERE timestamp < ?')
    .bind(now - 6 * dayMs)
    .run();
  await saveMetricsHistory(db, 'demo', 1, { ping_ct: 30, loss_ct: 2 }, '', now - 7 * dayMs + 60000);
  assert.equal((await runDailyLatencyArchive(env, sys, new Date(now))).backfilled, false);
  assert.equal((await runDailyLatencyArchive(env, sys, new Date(now))).backfilled, false);
  assert.equal((await inspectD1Storage(db)).archiveRows, 6);
  for (const expected of [9, 12]) {
    assert.equal((await runDailyLatencyArchive(env, sys, new Date(now))).stats.archiveRows, expected);
  }
  assert.equal(await readState(db, 'history_rotation:' + utcDay(now), null), null);
  assert.equal((await runDailyLatencyArchive(env, sys, new Date(now))).backfilled, true);
  await writeState(db, 'latency_archive_state', { backfilled: true, lastArchivedDay: utcDay(now - 4 * dayMs) });
  await db.prepare('DELETE FROM latency_daily_rollup WHERE day=?').bind(utcDay(now - 2 * dayMs)).run();
  await runDailyLatencyArchive(env, sys, new Date(now), true);
  await pushArchive(db, { putObject(key, body) {
    const { servers } = JSON.parse(body);
    assert.equal(servers.demo.length, 15);
    assert.equal(servers.demo[0][0], utcDay(now - 14 * dayMs));
    assert.deepEqual(servers.demo[7][2].ct, [25, 30, 10]);
    assert.deepEqual(servers['empty"'], []);
  } }, [{ id: 'demo' }, { id: 'empty"' }], now);
  const data = await queryArchive(db, 'demo', 30, now);
  assert.equal(data.totalDays, 15);
  const p = data.points[7];
  assert.deepEqual(
    [p.ping_ct, p.ping_ct_max, p.loss_ct, p.ping_cm, p.loss_cm, p.ping_cu],
    [25, 30, 1, null, 100, undefined],
  );
  const get = (path) => worker.fetch(new Request('https://status.example.com/api/history/' + path), env, {});
  assert.equal((await get('archive?id=demo&days=10')).status, 400);
  assert.equal((await get('archive?id=hidden&days=30')).status, 404);
  assert.equal((await (await get('archive?id=demo&days=30')).json()).totalDays, 15);
  assert.equal((await (await get('all?id=demo&hours=24')).json()).shieldDegraded, false);
  const dashboard = await (
    await worker.fetch(new Request('https://status.example.com/api/servers'), env, {})
  ).json();
  assert.equal(dashboard.shield.reason, 'always_static');
  assert.ok(dashboard.servers[0].ping.length);
  assert.equal((await inspectD1Storage(db)).archiveRows, 15);
  await weeklyCleanup(db, new Date(now));
  await clearHistory(db);
  assert.equal((await inspectD1Storage(db)).archiveRows, 15);
  await assert.rejects(pruneArchive(db, 2));
  assert.equal((await pruneArchive(db, 1, true, new Date(now + 500 * dayMs))).removed, 15);
  assert.equal((await pruneArchive(db, 1, false, new Date(now + 500 * dayMs))).removed, 15);
  assert.equal((await inspectD1Storage(db)).archiveRows, 0);
});

test('容量阈值、冷却、升级、恢复', async () => {
  let size = 349,
    state,
    sent = 0;
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          this.args = args;
          return this;
        },
        first: async () =>
          sql.includes('pragma')
            ? { db_bytes: size * 1048576 }
            : sql.includes('settings')
              ? state
              : { archiveRows: 2, archiveBytes: 80 },
        async run() {
          state = { value: this.args[1] };
        },
      };
    },
  };
  const check = async (ms) =>
    (
      await checkAndNotifyD1Storage({ DB }, {}, ms, async () => {
        sent++;
        return { ok: true };
      })
    ).level;
  assert.equal(await check(1), 'normal');
  size = 350;
  assert.equal(await check(2), 'warning');
  await check(3);
  assert.equal(sent, 1);
  size = 425;
  assert.equal(await check(4), 'critical');
  await check(dayMs + 4);
  assert.equal(sent, 3);
  size = 80;
  await check(dayMs + 5);
  size = 425;
  await check(dayMs + 6);
  assert.equal(sent, 4);
});

test('整点先归档，详情分档与少点显点', () => {
  const source = (f) => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
  const cron = source('index.js').split("cron === '0 * * * *'")[1];
  assert.ok(cron.indexOf('await runDailyLatencyArchive') < cron.indexOf('await runHistoryRotation'));
  const detail = source('frontend/components/ServerDetailContent.vue');
  assert.match(detail, /\[1, 6, 12, 24\]/);
  assert.match(detail, /grid-cols-4 gap-0.5 sm:flex sm:w-auto sm:flex-wrap/);
  const ping = source('frontend/components/PingLossChart.vue');
  assert.match(ping, /s.timeoutCount && s.avgPing == null/);
  assert.equal(ping.match(/confine: true/g).length, 2);
  assert.match(detail, /staticMode \? 6/);
  for (const label of ['30d', '1y', '3y', '10y']) assert.ok(detail.includes(label));
  for (const chart of ['PingLossChart', 'LoadCharts'])
    assert.match(
      source('frontend/components/' + chart + '.vue'),
      /showSymbol: .*length <= 3,\s*symbolSize: 5/,
    );
});

test('容量回退与归档独立阈值', async () => {
  let archiveRows = 299999, archiveBytes = 80 * 1048576 - 1;
  const db = {
    prepare(sql) {
      if (sql.includes('FROM settings')) return { bind: () => ({ first: async () => null }) };
      if (sql.includes('pragma')) throw new Error('unsupported');
      return {
        all: async () => ({ meta: { size_after: 1048576 } }),
        first: async () => ({ archiveRows, archiveBytes }),
      };
    },
  };
  assert.equal((await inspectD1Storage(db)).dbBytes, 1048576);
  assert.equal((await inspectD1Storage(db)).level, 'normal');
  archiveRows++;
  assert.equal((await inspectD1Storage(db)).warningReason, 'archive_rows');
  archiveRows--;
  archiveBytes++;
  assert.equal((await inspectD1Storage(db)).warningReason, 'archive_bytes');
});
