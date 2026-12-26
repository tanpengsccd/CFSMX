import { getHistoryIdRange } from '../database/indexOptimization.js';
import { isGuestMetricHidden } from '../shared/guestHiddenMetrics.js';
import { aggregateArchive, archiveStart, dayMs, utcDay } from '../shared/latencyArchiveRollup.js';
import { boundPublisher, readStaticStatus } from './staticBinding.js';
import { createStaticPublisher } from './staticPublisher.js';

const ready = new WeakSet();
const resourceRollupReady = new WeakSet();
const caches = new WeakMap();
export async function ensureLatencyArchiveTable(db) {
  if (ready.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS latency_daily_rollup (
    server_id TEXT NOT NULL, day TEXT NOT NULL, samples INTEGER DEFAULT 0,
    summary_json TEXT NOT NULL, updated_at INTEGER DEFAULT 0,
    PRIMARY KEY (server_id, day)) WITHOUT ROWID`,
    )
    .run();
  ready.add(db);
}

export async function ensureAgentDailyResourceRollupTable(db) {
  if (resourceRollupReady.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS agent_daily_resource_rollup (
    server_id TEXT NOT NULL, day TEXT NOT NULL, bucket_ts INTEGER NOT NULL,
    samples INTEGER DEFAULT 0, summary_json TEXT NOT NULL, updated_at INTEGER DEFAULT 0,
    PRIMARY KEY (server_id, day)) WITHOUT ROWID`,
    )
    .run();
  resourceRollupReady.add(db);
}

export async function readState(db, key, fallback = {}) {
  const row = await db.prepare('SELECT value FROM settings WHERE key=?').bind(key).first();
  return row ? JSON.parse(row.value) : fallback;
}
export function writeState(db, key, value) {
  return db
    .prepare(
      'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    .bind(key, JSON.stringify(value))
    .run();
}

const probes = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];
const valid = (k) =>
  `(ping_${k}>0 AND ping_${k}!='false' OR ping_${k} IS NULL AND loss_${k}>=100 AND loss_${k}!='false')`;
const aggregates = probes
  .map(
    (k) => `COUNT(CASE WHEN ping_${k}>0 AND ping_${k}!='false' THEN 1 END) n_${k},
  SUM(CASE WHEN ping_${k}>0 AND ping_${k}!='false' THEN ping_${k} END) a_${k},
  MAX(CASE WHEN ping_${k}>0 AND ping_${k}!='false' THEN ping_${k} END) m_${k},
  COUNT(CASE WHEN ${valid(k)} AND loss_${k}>=0 AND loss_${k}!='false' THEN 1 END) c_${k},
  SUM(CASE WHEN ${valid(k)} AND loss_${k}>=0 AND loss_${k}!='false' THEN MIN(100,loss_${k}) END) l_${k}`,
  )
  .join(',');

async function historyTables(db) {
  return (
    await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('metrics_history','metrics_history_old')",
      )
      .all()
  ).results.map((r) => r.name);
}

export async function rollupLatencyDay(db, day, servers, tables) {
  await ensureLatencyArchiveTable(db);
  await ensureArchiveStats(db);
  return aggregateDay(db, day, servers, tables ?? await historyTables(db));
}

async function aggregateDay(db, day, servers, tables) {
  const start = Date.parse(day);
  if (utcDay(start) !== day) throw new Error('invalid_day');
  if (!tables.length) return 0;
  const active = servers.filter((s) => s.history_partition_id > 0);
  let count = 0;
  for (let i = 0; i < active.length; i += 50) {
    const batch = active.slice(i, i + 50);
    const rows = batch.map(() => []);
    for (const table of tables) {
      const sql = `SELECT COUNT(*) samples,${aggregates} FROM ${table}
        WHERE id >= ? AND id <= ? AND +server_id = ? AND timestamp >= ? AND timestamp < ?
        AND (${probes.map(valid).join(' OR ')})`;
      const results = await db.batch(batch.map((server) => {
        const { startId, endId } = getHistoryIdRange(server.history_partition_id, start, start + dayMs - 1);
        return db.prepare(sql).bind(startId, endId, String(server.id), start, start + dayMs);
      }));
      results.forEach(({ results }, index) => rows[index].push(results[0]));
    }
    const values = [];
    for (const [index, parts] of rows.entries()) {
      const sum = (field) => parts.reduce((total, row) => total + (row[field] ?? 0), 0);
      const samples = sum('samples');
      if (!samples) continue;
      const summary = {};
      for (const k of probes) {
        const n = sum('n_' + k), c = sum('c_' + k);
        if (!n && !c) continue;
        summary[k] = [
          n ? Math.max(1, Math.round(sum('a_' + k) / n)) : -1,
          n ? Math.max(1, Math.round(Math.max(...parts.map(row => row['m_' + k])))) : -1,
          c ? Math.round(sum('l_' + k) * 10 / c) : 0,
        ];
      }
      values.push([batch[index].id, samples, JSON.stringify(summary)]);
    }
    if (!values.length) continue;
    await writeDailyRows(db, day, values);
    count += values.length;
  }
  return count;
}

async function compactRows(db, id, start) {
  try {
    const { results } = await db
      .prepare(
        'SELECT day,samples,summary_json FROM latency_daily_rollup WHERE server_id=? AND day>=? ORDER BY day ASC',
      )
      .bind(id, start)
      .all();
    return results.map((r) => [r.day, r.samples, JSON.parse(r.summary_json)]);
  } catch (e) {
    if (/no such table: latency_daily_rollup/.test(e.message)) return [];
    throw e;
  }
}
export async function queryArchive(db, id, days, now = Date.now()) {
  if (!caches.has(db)) caches.set(db, new Map());
  const cache = caches.get(db),
    key = JSON.stringify([id, days, utcDay(now)]);
  const hit = cache.get(key);
  if (hit && now - hit.at < 1800000) return hit.data;
  const data = aggregateArchive(id, days, await compactRows(db, id, archiveStart(days, now)), now);
  if (cache.size >= 100) cache.delete(cache.keys().next().value);
  cache.set(key, { data, at: now });
  return data;
}

export async function pushArchive(db, publisher, rows, now, limit = 20, offset = 0, options = {}) {
  const hideProbes = Boolean(options?.hideProbes);
  const shardCount = Math.ceil(rows.length / 10);
  for (let shard = offset; shard < Math.min(shardCount, offset + limit); shard++) {
    const servers = Object.create(null);
    const ids = rows.slice(shard * 10, shard * 10 + 10).map((s) => s.id);
    for (const id of ids) servers[id] = '[]';
    if (!hideProbes) {
      try {
        const { results } = await db
          .prepare(
            `SELECT server_id,json_group_array(json_array(day,samples,json(summary_json))) AS entries
        FROM (SELECT server_id,day,samples,summary_json FROM latency_daily_rollup
        WHERE server_id IN (SELECT value FROM json_each(?)) AND day>=? ORDER BY server_id,day) GROUP BY server_id`,
          )
          .bind(JSON.stringify(ids), archiveStart(3650, now))
          .all();
        for (const row of results)
          servers[row.server_id] = row.entries;
      } catch (e) {
        if (!/no such table: latency_daily_rollup/.test(e.message)) throw e;
      }
    }
    // 每台一行，直接拼接 SQLite 生成的 JSON，避免逐日解析后再序列化。
    const header = JSON.stringify({ shard, shardCount, shardSize: 10, generatedAt: new Date(now).toISOString() });
    const body = ids.map((id) => JSON.stringify(id) + ':' + servers[id]).join(',');
    await publisher.putObject(
      'snapshot/archive/s' + shard + '.json',
      header.slice(0, -1) + ',"servers":{' + body + '}}',
    );
  }
}

// 按主键跳到下一个节点，包含已从 servers 删除但仍保留归档的节点。
const archiveIds = `WITH RECURSIVE nodes(id) AS (
  SELECT MIN(server_id) FROM latency_daily_rollup WHERE server_id >= ''
  UNION ALL
  SELECT (SELECT MIN(server_id) FROM latency_daily_rollup WHERE server_id > nodes.id)
  FROM nodes WHERE id IS NOT NULL
)`;
const rowBytes = 'LENGTH(server_id)+LENGTH(day)+LENGTH(summary_json)+40';
const archiveKey = 'latency_archive_state';

// 仅旧库缺少摘要或显式对账时逐节点重建。日常读取只查 settings 主键。
export function archiveStats(db) {
  return db.prepare(`${archiveIds}
    SELECT COUNT(*) archiveRows, COALESCE(SUM(${rowBytes}),0) archiveBytes,
      MIN(day) earliestDay, MAX(day) latestDay
    FROM nodes CROSS JOIN latency_daily_rollup WHERE server_id=nodes.id`).first();
}

async function ensureArchiveStats(db) {
  const state = await readState(db, archiveKey);
  if (state.stats) return;
  const stats = { ...await archiveStats(db), updatedAt: Date.now() };
  await db.prepare(`INSERT INTO settings(key,value) VALUES (?,json_object('stats',json(?)))
    ON CONFLICT(key) DO UPDATE SET value=json_set(value,'$.stats',json_extract(excluded.value,'$.stats'))
    WHERE json_extract(value,'$.stats') IS NULL`).bind(archiveKey, JSON.stringify(stats)).run();
}

async function writeDailyRows(db, day, values) {
  const rows = JSON.stringify(values);
  const now = Date.now();
  // 仅查当天将覆盖的主键。增量和 UPSERT 同批提交，重放或失败都不会重复计数。
  await db.batch([
    db.prepare(`WITH incoming AS (
        SELECT value->>0 AS id, value->>2 AS summary, ? AS date FROM json_each(?)
      ), delta AS (
        SELECT COUNT(*) - COUNT(server_id) AS n,
          SUM(LENGTH(id)+LENGTH(date)+LENGTH(summary)+40-COALESCE(${rowBytes},0)) AS bytes
        FROM incoming LEFT JOIN latency_daily_rollup ON server_id=id AND day=date
      )
      UPDATE settings SET value=json_set(value,
        '$.stats.archiveRows', json_extract(value,'$.stats.archiveRows')+(SELECT n FROM delta),
        '$.stats.archiveBytes', json_extract(value,'$.stats.archiveBytes')+(SELECT bytes FROM delta),
        '$.stats.earliestDay', MIN(COALESCE(json_extract(value,'$.stats.earliestDay'),?),?),
        '$.stats.latestDay', MAX(COALESCE(json_extract(value,'$.stats.latestDay'),?),?),
        '$.stats.updatedAt', ?)
      WHERE key=?`).bind(day, rows, day, day, day, day, now, archiveKey),
    db.prepare(`INSERT INTO latency_daily_rollup(server_id,day,samples,summary_json,updated_at)
      SELECT value->>0,?,value->>1,value->>2,? FROM json_each(?) WHERE true
      ON CONFLICT(server_id,day) DO UPDATE SET samples=excluded.samples,summary_json=excluded.summary_json,updated_at=excluded.updated_at`)
      .bind(day, now, rows),
  ]);
  caches.delete(db);
}

/**
 * 幂等写入探针离线日级归档（tier = "daily_rollup"）：
 * - 严格按 (server_id, day) 复合主键去重（ON CONFLICT DO NOTHING），绝不覆盖面板已生成的更精细归档；
 * - 同步在单次 db.batch 事务内增量维护 latency_archive_state 摘要（零全表 SCAN）；
 * - 完整落盘资源日摘要至 agent_daily_resource_rollup，不破坏 latency_daily_rollup 的 summary_json 契约。
 */
export async function upsertBackfillDailyRollups(db, serverId, entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { accepted: 0, deduplicated: 0 };
  }
  await ensureLatencyArchiveTable(db);
  await ensureAgentDailyResourceRollupTable(db);
  await ensureArchiveStats(db);

  const now = Date.now();
  const latencyPayload = JSON.stringify(
    entries.map((e) => [serverId, e.day, e.samples, e.latencySummaryJson])
  );
  const resourcePayload = JSON.stringify(
    entries.map((e) => [serverId, e.day, e.bucketTs, e.samples, e.resourceSummaryJson])
  );

  const results = await db.batch([
    db.prepare(`WITH incoming AS (
        SELECT value->>0 AS id, value->>1 AS date, value->>3 AS summary FROM json_each(?)
      ), delta AS (
        SELECT COUNT(*) AS n,
          COALESCE(SUM(LENGTH(id)+LENGTH(date)+LENGTH(summary)+40), 0) AS bytes,
          MIN(date) AS min_day,
          MAX(date) AS max_day
        FROM incoming LEFT JOIN latency_daily_rollup ON server_id=id AND day=date
        WHERE latency_daily_rollup.server_id IS NULL
      )
      UPDATE settings SET value=json_set(value,
        '$.stats.archiveRows', json_extract(value,'$.stats.archiveRows')+(SELECT n FROM delta),
        '$.stats.archiveBytes', json_extract(value,'$.stats.archiveBytes')+(SELECT bytes FROM delta),
        '$.stats.earliestDay', CASE WHEN (SELECT n FROM delta)>0 THEN MIN(COALESCE(json_extract(value,'$.stats.earliestDay'),(SELECT min_day FROM delta)),(SELECT min_day FROM delta)) ELSE json_extract(value,'$.stats.earliestDay') END,
        '$.stats.latestDay', CASE WHEN (SELECT n FROM delta)>0 THEN MAX(COALESCE(json_extract(value,'$.stats.latestDay'),(SELECT max_day FROM delta)),(SELECT max_day FROM delta)) ELSE json_extract(value,'$.stats.latestDay') END,
        '$.stats.updatedAt', ?)
      WHERE key=?`).bind(latencyPayload, now, archiveKey),
    db.prepare(`INSERT INTO latency_daily_rollup(server_id,day,samples,summary_json,updated_at)
      SELECT value->>0,value->>1,CAST(value->>2 AS INTEGER),value->>3,? FROM json_each(?) WHERE true
      ON CONFLICT(server_id,day) DO NOTHING`).bind(now, latencyPayload),
    db.prepare(`INSERT INTO agent_daily_resource_rollup(server_id,day,bucket_ts,samples,summary_json,updated_at)
      SELECT value->>0,value->>1,CAST(value->>2 AS INTEGER),CAST(value->>3 AS INTEGER),value->>4,? FROM json_each(?) WHERE true
      ON CONFLICT(server_id,day) DO NOTHING`).bind(now, resourcePayload)
  ]);

  const accepted = Math.max(0, Number(results?.[1]?.meta?.changes ?? 0));
  const deduplicated = Math.max(0, entries.length - accepted);
  if (accepted > 0) {
    caches.delete(db);
  }
  return { accepted, deduplicated };
}

export async function pruneArchive(db, years, dryRun = false, now = new Date()) {
  if (![1, 3, 5, 10].includes(years))
    throw Object.assign(new Error('invalid_retention'), { code: 'invalid_retention' });
  if (!dryRun) {
    await ensureLatencyArchiveTable(db);
    await ensureArchiveStats(db);
  }
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  const before = utcDay(cutoff);
  let removed = 0, nodes;
  try {
    nodes = (await db.prepare(`${archiveIds} SELECT id FROM nodes WHERE id IS NOT NULL`).all()).results;
  } catch (e) {
    if (!dryRun || !/no such table: latency_daily_rollup/.test(e.message)) throw e;
    return { before, removed };
  }
  // 每批最多 50 条语句。先扣减本批摘要，删除后只按节点定位首日。
  for (let i = 0; i < nodes.length; i += 48) {
    const ids = nodes.slice(i, i + 48).map(node => node.id);
    if (dryRun) {
      const counts = await db.batch(ids.map(id => db.prepare(
        'SELECT COUNT(*) AS n FROM latency_daily_rollup WHERE server_id=? AND day<?'
      ).bind(id, before)));
      removed += counts.reduce((n, row) => n + row.results[0].n, 0);
      continue;
    }
    const results = await db.batch([
      db.prepare(`WITH delta AS (
          SELECT COUNT(*) AS n, COALESCE(SUM(${rowBytes}),0) AS bytes FROM latency_daily_rollup
          WHERE server_id IN (SELECT value FROM json_each(?)) AND day<?
        )
        UPDATE settings SET value=json_set(value,
          '$.stats.archiveRows', json_extract(value,'$.stats.archiveRows')-(SELECT n FROM delta),
          '$.stats.archiveBytes', json_extract(value,'$.stats.archiveBytes')-(SELECT bytes FROM delta),
          '$.stats.updatedAt', ?)
        WHERE key=?`).bind(JSON.stringify(ids), before, Date.now(), archiveKey),
      ...ids.map(id => db.prepare('DELETE FROM latency_daily_rollup WHERE server_id=? AND day<?').bind(id, before)),
      db.prepare(`${archiveIds}
        UPDATE settings SET value=json_set(value,
          '$.stats.earliestDay', (SELECT MIN((SELECT MIN(day) FROM latency_daily_rollup WHERE server_id=nodes.id)) FROM nodes),
          '$.stats.latestDay', CASE WHEN json_extract(value,'$.stats.archiveRows')>0 THEN json_extract(value,'$.stats.latestDay') END)
        WHERE key=?`).bind(archiveKey),
    ]);
    removed += results.slice(1, -1).reduce((n, result) => n + result.meta.changes, 0);
    caches.delete(db);
  }
  return { before, removed };
}

export async function runDailyLatencyArchive(env, sys, date = new Date(), manual = false) {
  const db = env.DB,
    now = +date,
    today = utcDay(now),
    yesterday = utcDay(now - dayMs);
  const key = archiveKey;
  const state = {
    backfilled: false,
    lastArchivedDay: '',
    lastArchivePushDay: '',
    ...(await readState(db, key)),
    lastRunAt: now,
    lastError: '',
  };
  const publish = sys.is_public === 'true' && sys.static_visitor_enabled === 'true' &&
    sys.static_visitor_mode === 'static' && sys.static_visitor_history_enabled !== 'false' &&
    (manual || state.lastArchivePushDay !== today);
  if (!manual && state.backfilled && state.lastArchivedDay >= yesterday && !publish && state.stats) return state;
  try {
    await ensureLatencyArchiveTable(db);
    if (!state.stats) await ensureArchiveStats(db);
    const days = Array.from({ length: 14 }, (_, i) => utcDay(now - (14 - i) * dayMs))
      .filter(day => day > state.lastArchivedDay);
    const limit = manual ? 7 : 3;
    const servers = days.length || manual || publish ? (await db
      .prepare('SELECT id,history_partition_id,is_hidden FROM servers ORDER BY id ASC')
      .all()).results : [];
    if (days.length || manual) {
      const tables = await historyTables(db);
      const sunday = utcDay(now - new Date(now).getUTCDay() * dayMs);
      // 周日零点后、实际轮换前写入的样本也会随表迁入旧表。
      const rotated = tables.includes('metrics_history_old') && await readState(db, 'history_rotation:' + sunday, null);
      const sources = day => tables.filter(table => table === 'metrics_history' || day < sunday || (day === sunday && rotated));
      for (const day of days.slice(0, limit)) {
        await aggregateDay(db, day, servers, sources(day));
        state.lastArchivedDay = day;
      }
      if (manual) await aggregateDay(db, today, servers, sources(today));
    }
    state.backfilled = days.length <= limit;
    if ((manual || state.backfilled) && publish) {
      const visible = servers.filter((s) => String(s.is_hidden) === '0');
      try {
        const publisher = boundPublisher(db, sys, await readStaticStatus(db), createStaticPublisher(sys));
        await pushArchive(db, publisher, visible, now, 20, state.pushOffset || 0, {
          hideProbes: isGuestMetricHidden(sys.guest_hidden_metrics, 'probes')
        });
      } catch (e) {
        state.lastError = e.code || 'archive_push_failed';
        if (manual) throw e;
        return state;
      }
      state.pushOffset = (state.pushOffset || 0) + 20;
      if (state.pushOffset * 10 < visible.length) return state;
      state.pushOffset = 0;
      state.lastArchivePushDay = today;
    }
    return state;
  } catch (e) {
    state.lastError = e.code || 'archive_failed';
    throw e;
  } finally {
    // 只更新游标，保留已提交的摘要，避免回写旧快照覆盖并发裁剪。
    const { stats, ...progress } = state;
    const saved = await db.prepare(`INSERT INTO settings(key,value) VALUES (?,?)
      ON CONFLICT(key) DO UPDATE SET value=json_patch(value,excluded.value)
      RETURNING value`).bind(key, JSON.stringify(progress)).first();
    state.stats = JSON.parse(saved.value).stats;
  }
}
