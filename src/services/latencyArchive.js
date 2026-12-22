import { getHistoryIdRange } from '../database/indexOptimization.js';
import { aggregateArchive, archiveStart, dayMs, utcDay } from '../shared/latencyArchiveRollup.js';
import { createStaticPublisher } from './staticPublisher.js';

const ready = new WeakSet();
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
const columns = probes.flatMap((k) => ['ping_' + k, 'loss_' + k]).join(',');
const valid = (k) =>
  `(ping_${k}>0 AND ping_${k}!='false' OR ping_${k} IS NULL AND loss_${k}>=100 AND loss_${k}!='false')`;
const aggregates = probes
  .map(
    (k) => `AVG(CASE WHEN ping_${k}>0 AND ping_${k}!='false' THEN ping_${k} END) a_${k},
  MAX(CASE WHEN ping_${k}>0 AND ping_${k}!='false' THEN ping_${k} END) m_${k},
  AVG(CASE WHEN ${valid(k)} AND loss_${k}>=0 AND loss_${k}!='false' THEN MIN(100,loss_${k}) END) l_${k}`,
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
  const start = Date.parse(day);
  if (utcDay(start) !== day) throw new Error('invalid_day');
  await ensureLatencyArchiveTable(db);
  tables ??= await historyTables(db);
  if (!tables.length) return 0;
  const active = servers.filter((s) => s.history_partition_id > 0);
  let count = 0;
  for (let i = 0; i < active.length; i += 50) {
    const batch = active.slice(i, i + 50);
    const ranges = batch.map((s) => {
      const { startId, endId } = getHistoryIdRange(s.history_partition_id, start, start + dayMs - 1);
      return `(?,${startId},${endId})`;
    });
    const sources = tables.map(
      (table) => `SELECT server_id,${columns} FROM bounds CROSS JOIN ${table}
      WHERE id BETWEEN lo AND hi AND server_id=sid AND timestamp>=${start} AND timestamp<${start + dayMs}`,
    );
    const sql = `WITH bounds(sid,lo,hi) AS (VALUES ${ranges}) SELECT server_id, COUNT(*) samples,${aggregates}
      FROM (${sources.join(' UNION ALL ')}) WHERE ${probes.map(valid).join(' OR ')} GROUP BY server_id`;
    const { results } = await db
      .prepare(sql)
      .bind(...batch.map((s) => s.id))
      .all();
    const values = results.map((row) => {
      const summary = {};
      for (const k of probes) {
        const avg = row['a_' + k],
          loss = row['l_' + k];
        if (avg == null && loss == null) continue;
        const ms = (v) => (v == null ? -1 : Math.max(1, Math.round(v)));
        summary[k] = [ms(avg), ms(row['m_' + k]), Math.round((loss || 0) * 10)];
      }
      return [row.server_id, row.samples, JSON.stringify(summary)];
    });
    if (!values.length) continue;
    await db
      .prepare(
        `INSERT INTO latency_daily_rollup(server_id,day,samples,summary_json,updated_at)
      SELECT value->>0,?,value->>1,value->>2,? FROM json_each(?) WHERE true
      ON CONFLICT(server_id,day) DO UPDATE SET samples=excluded.samples,summary_json=excluded.summary_json,updated_at=excluded.updated_at`,
      )
      .bind(day, Date.now(), JSON.stringify(values))
      .run();
    count += values.length;
  }
  caches.delete(db);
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

export async function pushArchive(db, publisher, rows, now, limit = 20, offset = 0) {
  const shardCount = Math.ceil(rows.length / 10);
  for (let shard = offset; shard < Math.min(shardCount, offset + limit); shard++) {
    const servers = Object.create(null);
    const ids = rows.slice(shard * 10, shard * 10 + 10).map((s) => s.id);
    for (const id of ids) servers[id] = '[]';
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
    // 每台一行，直接拼接 SQLite 生成的 JSON，避免逐日解析后再序列化。
    const header = JSON.stringify({ shard, shardCount, shardSize: 10, generatedAt: new Date(now).toISOString() });
    const body = ids.map((id) => JSON.stringify(id) + ':' + servers[id]).join(',');
    await publisher.putObject(
      'snapshot/archive/s' + shard + '.json',
      header.slice(0, -1) + ',"servers":{' + body + '}}',
    );
  }
}

export async function pruneArchive(db, years, dryRun = false, now = new Date()) {
  if (![1, 3, 5, 10].includes(years))
    throw Object.assign(new Error('invalid_retention'), { code: 'invalid_retention' });
  if (!dryRun) await ensureLatencyArchiveTable(db);
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  const before = utcDay(cutoff);
  const sql = (dryRun ? 'SELECT COUNT(*) AS n FROM' : 'DELETE FROM') + ' latency_daily_rollup WHERE day<?';
  const statement = db.prepare(sql).bind(before);
  let removed;
  try {
    removed = dryRun ? (await statement.first()).n : (await statement.run()).meta.changes;
  } catch (e) {
    if (!dryRun || !/no such table: latency_daily_rollup/.test(e.message)) throw e;
    removed = 0;
  }
  caches.delete(db);
  return { before, removed };
}

export async function runDailyLatencyArchive(env, sys, date = new Date(), manual = false) {
  const db = env.DB,
    now = +date,
    today = utcDay(now),
    yesterday = utcDay(now - dayMs);
  const key = 'latency_archive_state';
  const state = {
    backfilled: false,
    lastArchivedDay: '',
    lastArchivePushDay: '',
    ...(await readState(db, key)),
    lastRunAt: now,
    lastError: '',
  };
  try {
    await ensureLatencyArchiveTable(db);
    const tables = await historyTables(db);
    const { results: servers } = await db
      .prepare('SELECT id,history_partition_id,is_hidden FROM servers ORDER BY id ASC')
      .all();
    const due = state.lastArchivedDay < yesterday;
    let days = [];
    if ((!state.backfilled || state.lastArchivedDay < utcDay(now - 2 * dayMs)) && tables.length) {
      const start = Date.parse(today) - 14 * dayMs;
      const sql = tables
        .map(
          (table) =>
            `SELECT DISTINCT date(timestamp/1000,'unixepoch') day FROM ${table} WHERE timestamp>=${start} AND timestamp<${Date.parse(today)}`,
        )
        .join(' UNION ');
      days = (await db.prepare(sql + ' ORDER BY day').all()).results
        .map((r) => r.day)
        .filter((day) => day > state.lastArchivedDay);
    } else if (due) days = [yesterday];
    for (const day of days.slice(0, 7)) {
      await rollupLatencyDay(db, day, servers, tables);
      state.lastArchivedDay = day;
    }
    // 满七天时留到下一整点归档今天，之后才允许轮换和发布。
    state.backfilled = days.length < 7;
    if (state.backfilled) state.lastArchivedDay = yesterday;
    if (days.length < 7) await rollupLatencyDay(db, today, servers, tables);
    if (
      (manual || state.backfilled) &&
      sys.is_public === 'true' &&
      sys.static_visitor_enabled === 'true' &&
      sys.static_visitor_mode === 'static' &&
      sys.static_visitor_history_enabled !== 'false' &&
      (manual || due || state.lastArchivePushDay !== today)
    ) {
      const visible = servers.filter((s) => String(s.is_hidden) === '0');
      try {
        const publisher = createStaticPublisher(sys);
        await pushArchive(db, publisher, visible, now, 20, state.pushOffset || 0);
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
    await writeState(db, key, state);
  }
}
