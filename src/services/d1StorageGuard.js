import { readState, writeState } from './latencyArchive.js';
import { sendNotificationDetailed } from './notification.js';
import { dayMs } from '../shared/latencyArchiveRollup.js';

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
    archive = await db
      .prepare(
        `SELECT COUNT(*) archiveRows, COALESCE(SUM(LENGTH(server_id)+LENGTH(day)+LENGTH(summary_json)+40),0) archiveBytes,
      MIN(day) earliestDay, MAX(day) latestDay FROM latency_daily_rollup`,
      )
      .first();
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
    ...archive,
    warningReason,
  };
}
export async function checkAndNotifyD1Storage(env, sys, now = new Date(), notify = sendNotificationDetailed) {
  const db = env.DB,
    key = 'd1_storage_alert_state';
  const state = await readState(db, key);
  const info = await inspectD1Storage(db);
  const { level, dbBytes, pct, archiveRows, archiveBytes } = info;
  if (level === 'normal') {
    if (state.level && dbBytes != null) await writeState(db, key, {});
  } else if (state.level !== level || +now - state.sentAt >= dayMs) {
    const result = await notify(
      sys,
      `D1 容量${level === 'critical' ? '高危' : '预警'}：${dbBytes == null ? '未知' : (dbBytes / MB).toFixed(1)} MB / 500 MB（${pct ?? '—'}%），长期延迟归档 ${archiveRows} 行，约 ${(archiveBytes / MB).toFixed(1)} MB。请在数据库与维护中清理短期历史或裁剪旧归档。`,
    );
    if (result.ok || result.succeeded) await writeState(db, key, { level, sentAt: +now });
  }
  return info;
}
