import { accessAction, hasAccessSession } from '../services/cfAccessService.js';
import { staticActions, staticAction, isStaticRead } from '../services/staticActions.js';
import { loadSiteSettings, saveSiteOptions } from '../utils/settings.js';
import { shieldAction } from '../services/surgeShield.js';
import { authenticateHarnessRequest } from '../middleware/apiToken.js';
import { recordAuditLog } from '../services/harnessStorage.js';
import { runEdgeAction, bindWorkerDomains } from '../services/cfEdgeProtection.js';
import { checkCloudflareToken, resolveEffectiveCheckToken } from '../services/cfTokenCheck.js';
import { computeSecretFingerprint, isSecretMaskSentinel, maskSecretPreview } from '../shared/secretMask.js';

export const securityPaths = Object.freeze({
  '/cloudflare/worker-domains': 'cf_worker_domain_bind',
  '/cloudflare/access/status': 'cf_access_status',
  '/cloudflare/access/sync': 'cf_access_sync',
  '/cloudflare/access/remove': 'cf_access_remove',
  '/cloudflare/waf/preview': 'cf_waf_preview',
  '/cloudflare/waf/apply': 'cf_waf_apply',
  '/cloudflare/waf/remove': 'cf_waf_remove',
  '/cloudflare/waf/backups': 'cf_waf_backup_list',
  '/cloudflare/waf/backups/download': 'cf_waf_backup_download',
  '/cloudflare/waf/restore': 'cf_waf_restore'
});
export const securityRead = action => ['cf_access_status','cf_waf_backup_list'].includes(action);
export const SECURITY_ACTIONS = new Set([
  ...Object.values(securityPaths),
  'surge_shield_status',
  'surge_shield_override',
  'cf_waf_preview',
  'cf_waf_apply',
  'cf_waf_sync',
  'cf_waf_remove',
  'cf_waf_rollback',
  'cf_ingest_route_provision',
  'cf_visitor_route_provision',
  'cf_token_check', ...staticActions
]);

// 管理免密复验与审计共用写操作分类，演练必须在对应执行器内保证零写入。
export function isSecurityWrite({ action, dryRun, persist }) {
  if (dryRun === true || securityRead(action) || isStaticRead(action)) return false;
  if (action === 'cf_token_check') return persist === true;
  return !['cf_waf_backup_download', 'cf_waf_preview', 'surge_shield_status'].includes(action);
}

const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));

export async function handleSecurityAction(request, env, sys, data, ctx, authenticated) {
  const principal = authenticated || (hasAccessSession(request)
    ? { authenticated: true, canRead: true, canMutate: true, kind: 'access', id: 'admin', name: 'Access' }
    : await authenticateHarnessRequest(request, env, sys, ctx));
  if (!principal.authenticated || !principal.canMutate) {
    return Response.json({ error: 'full_scope_required' }, { status: principal.authenticated ? 403 : 401 });
  }
  if (staticActions.includes(data.action)) {
    const result = await staticAction(env, principal, data.action, data, new URL(request.url).hostname);
    return Response.json(result, { status: result.error === 'settings_conflict' ? 409 : result.error === 'dedicated_visitor_required' ? 422 : 200 });
  }
  if (data.action === 'cf_token_check') {
    let saved = sys || {};
    if (env?.DB) {
      try {
        saved = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
      } catch {
        saved = sys || {};
      }
    }
    let panelHost = '';
    try {
      panelHost = new URL(request.url).hostname;
    } catch {
      panelHost = '';
    }
    const result = await checkCloudflareToken(saved, data, { panelHost });
    const wantPersist = isSecurityWrite(data);
    if (!wantPersist || !result.success) {
      return Response.json(result);
    }

    if (!result.tokenConfigured || result.tokenInvalid) {
      return Response.json({
        ...result,
        persisted: false
      });
    }

    const effectiveToken = resolveEffectiveCheckToken(saved, data);
    const updates = {};
    const hasPlaintextTokenDraft = hasOwn(data, 'cloudflare_token') &&
      typeof data.cloudflare_token === 'string' &&
      data.cloudflare_token.trim().length > 0 &&
      !isSecretMaskSentinel(data.cloudflare_token);

    if (hasPlaintextTokenDraft) {
      updates.cloudflare_token = effectiveToken;
      // 单主 Token 收敛：保存新主令牌时自动清理历史拆分令牌
      updates.cf_dns_token = '';
      updates.cf_waf_token = '';
      updates.cf_dns_reuse_cf_token = 'true';
      updates.cf_waf_reuse_cf_token = 'true';
    }
    if (result.resolvedAccountId) {
      updates.cloudflare_account_id = result.resolvedAccountId;
    } else if (result.accountSelectionRequired) {
      // 原账户已不在候选列表中，保持待选择状态与缓存一致。
      updates.cloudflare_account_id = '';
    }

    const tokenFingerprint = await computeSecretFingerprint(effectiveToken);
    const cacheObj = {
      checkedAt: new Date(result.checkedAt).toISOString(),
      tokenFingerprint,
      accountId: result.resolvedAccountId || '',
      tokenKind: result.tokenKind,
      discoveredAccounts: result.discoveredAccounts || [],
      zones: (result.zones || []).slice(0, 50),
      capabilities: result.capabilities,
      discoveredWorkerService: result.discoveredWorkerService,
      attachedWorkerDomains: result.attachedWorkerDomains,
      zeroTrustActivated: result.zeroTrustActivated,
      accessTeamDomain: result.accessTeamDomain,
      missingVisitorZones: result.missingVisitorZones,
      staticR2Ready: result.staticR2Ready,
      staticR2MissingKeys: result.staticR2MissingKeys,
      r2NotEnabled: result.r2NotEnabled,
      missingKeys: result.missingKeys || [],
      allSixPassed: result.allSixPassed,
      allNinePassed: result.allNinePassed,
      allTwelvePassed: result.allTwelvePassed,
      allElevenPassed: result.allElevenPassed,
      allPassed: Boolean(result.allPassed)
    };
    updates.cf_token_check_cache = JSON.stringify(cacheObj);

    if (env?.DB) {
      await saveSiteOptions(env.DB, updates);
      if (sys && typeof sys === 'object') {
        Object.assign(sys, updates);
      }
      await recordAuditLog(env.DB, {
        actorType: principal.kind,
        actorId: principal.id,
        actorName: principal.name,
        ip: principal.ip,
        action: 'cf_token_check',
        targetType: 'security',
        targetId: 'global',
        summary: [
          'persisted',
          result.allTwelvePassed ? 'all_ok' : `missing:${(result.missingKeys || []).join(',') || 'none'}`,
          result.resolvedAccountId ? 'account_resolved' : 'no_account'
        ].join(' ')
      });
    }

    return Response.json({
      ...result,
      persisted: true,
      resolvedAccountId: result.resolvedAccountId || '',
      cloudflare_token_masked: maskSecretPreview(effectiveToken),
      cf_token_check_cache: {
        ...cacheObj,
        stale: false
      }
    });
  }
  if (data.dryRun === true && data.action === 'surge_shield_override')
    return Response.json({ success: false, error: 'dry_run_unsupported' }, { status: 422 });
  const audit = isSecurityWrite(data) && ['cf_access_sync','cf_access_remove','cf_worker_domain_bind',
    'cf_waf_apply','cf_waf_sync','cf_waf_remove','cf_waf_rollback','cf_waf_restore'].includes(data.action);
  if (audit) {
    try { await appendSecurityEvent(env.DB, principal, data.action, 'started'); }
    catch { return Response.json({ success: false, error: 'audit_unavailable' }, { status: 503 }); }
  }
  let result;
  if (data.action.startsWith('surge_shield_')) {
    result = await shieldAction(env, sys, data);
  } else {
    // Another isolate may have changed the target Zone or revoked the token.
    // Never make an external write based on a stale settings fallback.
    try {
      const fresh = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
      const panel = new URL(request.url).hostname;
      if (data.action.startsWith('cf_access_')) result = await accessAction(env.DB, fresh, panel, data);
      else if (data.action === 'cf_worker_domain_bind') result = await bindWorkerDomains(fresh, data, panel);
      else result = await runEdgeAction(fresh, panel, data, fetch, env.DB, principal.id || principal.kind);
    } catch {
      result = { success: false, error: 'settings_unavailable', message: '无法确认最新配置，未执行边缘操作' };
    }
  }
  if (audit) {
    try { await appendSecurityEvent(env.DB, principal, data.action, result.success ? 'ok' : result.error || 'failed'); }
    catch { result.auditWarning = 'audit_incomplete'; }
  }
  if (!isSecurityWrite(data)) return Response.json(result, { status: result.status || 200 });
  await recordAuditLog(env.DB, {
    actorType: principal.kind, actorId: principal.id, actorName: principal.name, ip: principal.ip,
    action: data.action, targetType: 'security', targetId: 'global',
    summary: [result.success ? 'ok' : result.error, ...(result.written || []),
      data.action === 'surge_shield_override' && result.success && data.command, result.rateLimitSkipped, result.dns, result.route].filter(Boolean).join(' ')
  });
  return Response.json(result, { status: result.status || 200 });
}

// 高危动作额外保留不可改写的执行记录，不包含域名、规则、邮箱或凭据。
async function appendSecurityEvent(db, principal, action, outcome) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS cf_security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL)'),
    db.prepare("CREATE TRIGGER IF NOT EXISTS cf_security_no_update BEFORE UPDATE ON cf_security_events BEGIN SELECT RAISE(ABORT,'immutable'); END"),
    db.prepare("CREATE TRIGGER IF NOT EXISTS cf_security_no_delete BEFORE DELETE ON cf_security_events BEGIN SELECT RAISE(ABORT,'immutable'); END"),
    db.prepare('INSERT INTO cf_security_events(created_at,actor,action,outcome) VALUES(?,?,?,?)')
      .bind(Date.now(), String(principal.id || principal.kind), action, outcome)
  ]);
}
