import { staticActions, staticAction } from '../services/staticActions.js';
import { loadSiteSettings, saveSiteOptions } from '../utils/settings.js';
import { shieldAction } from '../services/surgeShield.js';
import { authenticateHarnessRequest } from '../middleware/apiToken.js';
import { recordAuditLog } from '../services/harnessStorage.js';
import { runEdgeAction } from '../services/cfEdgeProtection.js';
import { checkCloudflareToken, resolveEffectiveCheckToken } from '../services/cfTokenCheck.js';
import { computeSecretFingerprint, isSecretMaskSentinel, maskSecretPreview } from '../shared/secretMask.js';

export const SECURITY_ACTIONS = new Set([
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

const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));

export async function handleSecurityAction(request, env, sys, data, ctx) {
  const principal = await authenticateHarnessRequest(request, env, sys, ctx);
  if (!principal.authenticated || !principal.canMutate) {
    return Response.json({ error: 'full_scope_required' }, { status: principal.authenticated ? 403 : 401 });
  }
  if (staticActions.includes(data.action)) return Response.json(await staticAction(env, principal, data.action, data, new URL(request.url).hostname));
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
    const wantPersist = data.persist === true;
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
      staticR2Ready: result.staticR2Ready,
      staticR2MissingKeys: result.staticR2MissingKeys,
      r2NotEnabled: result.r2NotEnabled,
      missingKeys: result.missingKeys || [],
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
          result.allPassed ? 'all_ok' : `missing:${(result.missingKeys || []).join(',') || 'none'}`,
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
  let result;
  if (data.action.startsWith('surge_shield_')) {
    result = await shieldAction(env, sys, data);
  } else {
    // Another isolate may have changed the target Zone or revoked the token.
    // Never make an external write based on a stale settings fallback.
    try {
      const fresh = await loadSiteSettings(env.DB, { forceRefresh: true, requireFresh: true });
      result = await runEdgeAction(fresh, new URL(request.url).hostname, data);
    } catch {
      result = { success: false, error: 'settings_unavailable', message: '无法确认最新配置，未执行边缘操作' };
    }
  }
  if (data.action === 'surge_shield_status') return Response.json(result);
  await recordAuditLog(env.DB, {
    actorType: principal.kind, actorId: principal.id, actorName: principal.name, ip: principal.ip,
    action: data.action, targetType: 'security', targetId: 'global',
    summary: [result.success ? 'ok' : result.error, ...(result.written || []),
      data.action === 'surge_shield_override' && result.success && data.command, result.rateLimitSkipped, result.dns, result.route].filter(Boolean).join(' ')
  });
  return Response.json(result);
}
