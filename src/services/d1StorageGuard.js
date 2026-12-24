import { archiveStats, readState, writeState } from './latencyArchive.js';
import { sendNotificationDetailed } from './notification.js';
import { dayMs, utcDay } from '../shared/latencyArchiveRollup.js';

const MB = 1048576;
const limitBytes = 500 * MB;
export async function inspectD1Storage(db) {
  let dbBytes;
  try {
    dbBytes = (
      await db
        .prepare(
          'SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS db_bytes',
        )
        .first()
    ).db_bytes;
  } catch {}
  if (!dbBytes) dbBytes = (await db.prepare('SELECT 1').all()).meta?.size_after ?? null;
  let archive = { archiveRows: 0, archiveBytes: 0, earliestDay: null, latestDay: null };
  try {
    archive = (await readState(db, 'latency_archive_state')).stats ?? await archiveStats(db);
  } catch (e) {
    if (!/no such table: latency_daily_rollup/.test(e.message)) throw e;
  }
  const warningReason =
    dbBytes >= 350 * MB
      ? 'database'
      : archive.archiveBytes >= 80 * MB
        ? 'archive_bytes'
        : archive.archiveRows >= 300000
          ? 'archive_rows'
          : '';
  const level = dbBytes >= 425 * MB ? 'critical' : warningReason ? 'warning' : 'normal';
  return {
    dbBytes,
    limitBytes,
    pct: dbBytes == null ? null : Math.round((dbBytes * 1000) / limitBytes) / 10,
    level,
    archiveRows: archive.archiveRows, archiveBytes: archive.archiveBytes,
    earliestDay: archive.earliestDay, latestDay: archive.latestDay,
    warningReason,
  };
}
export function checkDailyD1Storage(env, sys, now, notify = sendNotificationDetailed) {
  return checkAndNotifyD1Storage(env, sys, now, notify, { daily: true });
}

export async function checkAndNotifyD1Storage(env, sys, now = new Date(), notify = sendNotificationDetailed, { daily = false } = {}) {
  const db = env.DB,
    key = 'd1_storage_alert_state';
  const state = await readState(db, key);
  if (daily && state.lastCheckedAt && utcDay(state.lastCheckedAt) === utcDay(now)) return;
  const info = await inspectD1Storage(db);
  const { level, dbBytes, pct, archiveRows, archiveBytes } = info;
  if (!Number.isFinite(dbBytes) || dbBytes <= 0) throw new Error('storage_unavailable');
  if (level === 'normal') {
    delete state.level;
    delete state.sentAt;
  } else if (state.level !== level || +now - state.sentAt >= dayMs) {
    const result = await notify(
      sys,
      `D1 容量${level === 'critical' ? '高危' : '预警'}：${dbBytes == null ? '未知' : (dbBytes / MB).toFixed(1)} MB / 500 MB（${pct ?? '—'}%），长期延迟归档 ${archiveRows} 行，约 ${(archiveBytes / MB).toFixed(1)} MB。请在数据库与维护中清理短期历史或裁剪旧归档。`,
    );
    if (!result.ok && !result.succeeded) throw new Error('storage_notification_failed');
    Object.assign(state, { level, sentAt: +now });
  }
  await writeState(db, key, { ...state, lastCheckedAt: +now });
  return info;
}
