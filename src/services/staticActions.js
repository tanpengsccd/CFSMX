import { readState, runDailyLatencyArchive, pruneArchive } from './latencyArchive.js';
import { inspectD1Storage } from './d1StorageGuard.js';
import { loadSiteSettings } from '../utils/settings.js';
import { recordAuditLog } from './harnessStorage.js';
import { fail, estimateStaticWrites } from '../shared/staticVisitor.js';
import {
  visitorManifest,
  readStaticStatus,
  pushStaticSnapshot,
  syncStaticVisitorAssets,
} from './staticSnapshot.js';
import { provisionStaticVisitorR2, rollbackStaticVisitorR2 } from './cfStaticProvision.js';

export const staticPaths = {
  '/maintenance/latency-archive/status': 'latency_archive_status',
  '/maintenance/latency-archive/run': 'latency_archive_run',
  '/maintenance/latency-archive/prune': 'latency_archive_prune',
  '/static-visitor/status': 'static_visitor_status',
  '/static-visitor/provision': 'static_visitor_provision',
  '/static-visitor/sync-assets': 'static_visitor_sync_assets',
  '/static-visitor/push': 'static_visitor_push_now',
  '/static-visitor/rollback': 'static_visitor_rollback',
};
export const staticActions = [...Object.values(staticPaths), 'static_visitor_push_snapshot'];
export const isStaticRead = action => ['static_visitor_status', 'latency_archive_status'].includes(action);
async function execute(env, sys, action, data, currentHost, actor) {
  const {
    offset,
    limit,
    force,
    buildHash,
    dryRun,
    bucket,
    jurisdiction,
    hosts,
    edgeTtlSec,
    restoreWorkerMode,
    includeHistory,
  } = data;
  if (
    [force, dryRun, restoreWorkerMode, includeHistory, data.includeArchive].some((v) => v !== undefined && typeof v !== 'boolean')
  )
    fail('invalid_option');
  if (action === 'static_visitor_push_snapshot') action = 'static_visitor_push_now';
  if (['static_visitor_sync_assets', 'static_visitor_push_now'].includes(action) && sys.static_visitor_mode !== 'static')
    fail('static_not_provisioned');
  if (dryRun && ['static_visitor_sync_assets', 'static_visitor_push_now'].includes(action)) {
    const status = await readStaticStatus(env.DB);
    if (!status.publishedHosts.length) fail('static_not_provisioned');
    return { dryRun, bindingVersion: status.bindingVersion };
  }
  switch (action) {
    case 'latency_archive_status':
      return { d1Storage: await inspectD1Storage(env.DB), archiveState: await readState(env.DB, 'latency_archive_state') };
    case 'latency_archive_run':
      if (dryRun) return { dryRun, d1Storage: await inspectD1Storage(env.DB) };
      return { archiveState: await runDailyLatencyArchive(env, sys, new Date(), true) };
    case 'latency_archive_prune':
      return pruneArchive(env.DB, data.retainYears, dryRun);
    case 'static_visitor_status': {
      const manifest = await visitorManifest(env);
      const status = await readStaticStatus(env.DB);
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM servers WHERE is_hidden = '0'").first();
      return {
        d1Storage: await inspectD1Storage(env.DB),
        enabled: sys.static_visitor_enabled === 'true',
        mode: sys.static_visitor_mode,
        bucket: sys.static_visitor_r2_bucket,
        hosts: sys.visitor_only_hosts,
        buildHash: manifest.buildHash,
        fileCount: manifest.files.length,
        status,
        monthlyWrites: estimateStaticWrites(sys, count.n),
        baseline50Writes: estimateStaticWrites(sys),
      };
    }
    case 'static_visitor_provision':
      return provisionStaticVisitorR2(env, sys, { dryRun, bucket, jurisdiction, hosts, edgeTtlSec, currentHost, actor });
    case 'static_visitor_rollback':
      return rollbackStaticVisitorR2(env, sys, { restoreWorkerMode, currentHost, actor, dryRun });
    case 'static_visitor_sync_assets':
      return syncStaticVisitorAssets(env, sys, { offset, limit, force, buildHash });
    case 'static_visitor_push_now':
      return pushStaticSnapshot(env, sys, { includeHistory, includeArchive: data.includeArchive, offset });
    default:
      fail('unknown_action');
  }
}
export async function staticAction(env, principal, action, data, currentHost) {
  const read = isStaticRead(action);
  if (!(read ? principal.canRead : principal.canMutate)) return { success: false, error: 'forbidden' };
  let result;
  const sys = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
  try {
    result = { success: true, ...(await execute(env, sys, action, data, currentHost, principal.name || principal.kind)) };
  } catch (e) {
    const error = e.error || e.code || 'static_action_failed';
    result = { success: false, error, message: e.error || e.code ? e.message : error };
    if (error === 'settings_conflict') result.status = 409;
    if (e.details) result.details = e.details;
    if (e.details?.recoveryIncomplete) {
      result.recoveryIncomplete = true;
      result.recoveryFailures = e.details.recoveryFailures;
    }
    if (error === 'r2_not_enabled')
      result.activationUrl = 'https://dash.cloudflare.com/' + sys.cloudflare_account_id + '/r2/overview';
  }
  if (!read && data.dryRun !== true)
    await recordAuditLog(env.DB, {
      actorType: principal.kind,
      actorId: principal.id,
      actorName: principal.name,
      ip: principal.ip,
      action,
      targetType: 'security',
      targetId: 'global',
      summary: (result.error || 'ok') + (action === 'latency_archive_prune' && result.success ? ' before ' + result.before + ' rows ' + result.removed : ''),
    });
  return result;
}
