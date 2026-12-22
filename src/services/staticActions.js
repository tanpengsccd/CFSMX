import { loadSiteSettings } from '../utils/settings.js';
import { recordAuditLog } from './harnessStorage.js';
import { fail } from '../shared/staticVisitor.js';
import { createStaticPublisher } from './staticPublisher.js';
import {
  visitorManifest,
  readStaticStatus,
  pushStaticSnapshot,
  syncStaticVisitorAssets,
} from './staticSnapshot.js';
import { provisionStaticVisitorR2, rollbackStaticVisitorR2 } from './cfStaticProvision.js';

export const staticPaths = {
  '/static-visitor/status': 'static_visitor_status',
  '/static-visitor/provision': 'static_visitor_provision',
  '/static-visitor/sync-assets': 'static_visitor_sync_assets',
  '/static-visitor/push': 'static_visitor_push_now',
  '/static-visitor/rollback': 'static_visitor_rollback',
};
export const staticActions = [...Object.values(staticPaths), 'static_visitor_test_put'];
async function execute(env, sys, action, data, currentHost) {
  const {
    offset,
    limit,
    force,
    buildHash,
    dryRun,
    bucket,
    hosts,
    edgeTtlSec,
    restoreWorkerMode,
    includeHistory,
    historyBatchSize,
  } = data;
  if (
    [force, dryRun, restoreWorkerMode, includeHistory].some((v) => v !== undefined && typeof v !== 'boolean')
  )
    fail('invalid_option');
  switch (action) {
    case 'static_visitor_status': {
      const manifest = await visitorManifest(env);
      const status = await readStaticStatus(env.DB);
      const history =
        sys.static_visitor_history_enabled === 'true'
          ? Math.min(+sys.static_visitor_history_batch_size, status.lastPushAt ? status.serversCount : 8)
          : 0;
      return {
        enabled: sys.static_visitor_enabled === 'true',
        mode: sys.static_visitor_mode,
        provider: sys.static_visitor_provider,
        bucket: sys.static_visitor_r2_bucket,
        hosts: sys.visitor_only_hosts,
        buildHash: manifest.buildHash,
        fileCount: manifest.files.length,
        status,
        monthlyWrites: 43200 * (1 + history),
      };
    }
    case 'static_visitor_provision':
      return provisionStaticVisitorR2(env, sys, { dryRun, bucket, hosts, edgeTtlSec, currentHost });
    case 'static_visitor_rollback':
      return rollbackStaticVisitorR2(env, sys, { restoreWorkerMode, currentHost });
    case 'static_visitor_sync_assets':
      return syncStaticVisitorAssets(env, sys, { offset, limit, force, buildHash });
    case 'static_visitor_push_now':
      return pushStaticSnapshot(env, sys, { includeHistory, historyBatchSize });
    case 'static_visitor_test_put': {
      if (sys.static_visitor_provider !== 'http_put') fail('http_put_required');
      const pub = createStaticPublisher(sys),
        key = 'snapshot/.cfsmx-health.json',
        nonce = crypto.randomUUID();
      await pub.putObject(key, JSON.stringify({ nonce }));
      if ((await pub.getObject(key))?.nonce !== nonce) fail('health_mismatch');
      return { verified: true };
    }
    default:
      fail('unknown_action');
  }
}
export async function staticAction(env, principal, action, data, currentHost) {
  const read = action === 'static_visitor_status';
  if (!(read ? principal.canRead : principal.canMutate)) return { success: false, error: 'forbidden' };
  let result;
  const sys = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
  try {
    result = { success: true, ...(await execute(env, sys, action, data, currentHost)) };
  } catch (e) {
    const error = e.error || e.code || 'static_action_failed';
    result = { success: false, error, message: e.error || e.code ? e.message : error };
    if (error === 'r2_not_enabled')
      result.activationUrl = 'https://dash.cloudflare.com/' + sys.cloudflare_account_id + '/r2/overview';
  }
  if (!read)
    await recordAuditLog(env.DB, {
      actorType: principal.kind,
      actorId: principal.id,
      actorName: principal.name,
      ip: principal.ip,
      action,
      targetType: 'security',
      targetId: 'global',
      summary: (data.dryRun ? 'preview ' : '') + (result.error || 'ok'),
    });
  return result;
}
