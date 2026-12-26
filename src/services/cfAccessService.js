import { normalizeSecuritySettings } from '../shared/securitySettings.js';
import { saveSiteOptions } from '../utils/settings.js';
import { edgeHosts } from './cfEdgeRules.js';
import { client } from './cfEdgeProtection.js';
import { matchAgentBackfillRoute, matchAgentReportRoute } from '../shared/agentReport.js';
import { isVisitorOnlyHost } from '../shared/visitorHost.js';

const sessions = new WeakSet();
export const hasAccessSession = request => sessions.has(request);
const jwks = new Map();
const decode = part => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const json = part => JSON.parse(new TextDecoder().decode(decode(part)));

export async function verifyAccessJwt(token, cfg, fetcher = fetch) {
  try {
    const [head, body, signature, ...extra] = token.split('.');
    const { alg, kid } = json(head);
    const payload = json(body);
    const now = Date.now() / 1000;
    const domain = normalizeSecuritySettings({ cf_access_team_domain: cfg.cf_access_team_domain }).cf_access_team_domain;
    const issuer = 'https://' + domain;
    if (!domain || !cfg.cf_access_aud || extra.length || !signature || alg !== 'RS256' || !kid ||
        payload.iss !== issuer || ![payload.aud].flat().includes(cfg.cf_access_aud) ||
        !Number.isFinite(payload.exp) || payload.exp <= now ||
        (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || payload.nbf > now + 60)) ||
        !payload.email || !cfg.cf_access_emails.split(',').includes(payload.email.toLowerCase())) return false;
    let entry = jwks.get(domain);
    if (!entry || entry.until <= now || !entry.keys.some(k => k.kid === kid)) {
      const res = await fetcher(issuer + '/cdn-cgi/access/certs', { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      if ((res.status >= 300 && res.status < 400) || !res.ok) return false;
      const { keys } = await res.json();
      if (!Array.isArray(keys)) return false;
      entry = { keys, until: now + 3600 };
      jwks.set(domain, entry);
    }
    const key = entry.keys.find(k => k.kid === kid && k.kty === 'RSA');
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const publicKey = await crypto.subtle.importKey('jwk', key, algorithm, false, ['verify']);
    return await crypto.subtle.verify(algorithm, publicKey, decode(signature), new TextEncoder().encode(head + '.' + body));
  } catch { return false; }
}

export async function guardAccess(request, cfg, fetcher) {
  if (cfg.cf_access_enabled !== 'true' || !cfg.cf_access_aud || !cfg.cf_access_team_domain) return;
  const url = new URL(request.url);
  if (isVisitorOnlyHost(url.hostname, cfg) || matchAgentReportRoute(url, cfg) === true || matchAgentBackfillRoute(url, cfg) === true) return;
  const admin = url.pathname.startsWith('/admin');
  if (!admin && cfg.cf_access_scope !== 'whole_host') return;
  if (!await verifyAccessJwt(request.headers.get('Cf-Access-Jwt-Assertion'), cfg, fetcher))
    return Response.json({ success: false, code: 'cf_access_required' }, { status: 403 });
  if (cfg.cf_access_skip_password === 'true' && url.pathname === '/admin/api') sessions.add(request);
}

export function tokenCache(sys) {
  try {
    const value = JSON.parse(sys.cf_token_check_cache);
    return value.accountId === sys.cloudflare_account_id ? value : {};
  } catch { return {}; }
}

const failed = error => ({ success: false, error, status: 422 });

// 限定账户、托管名称及全部受保护路径，避免接管同名的其他面板。
async function findManagedApp(api, apps, target) {
  const expected = new Set(target.destinations.map(d => d.uri));
  let match = '', seen = 0;
  const perPage = 50;
  for (let page = 1; page <= 10; page++) {
    const { result, info } = await api(`${apps}?page=${page}&per_page=${perPage}`, 'GET', null, { withPageInfo: true });
    if (!Array.isArray(result) || (info.page != null && Number(info.page) !== page) ||
        [info.total_pages, info.total_count, info.per_page].some(n => n != null && (!Number.isSafeInteger(n) || n < 0)))
      throw { error: 'invalid_access_response' };
    for (const app of result) {
      if (app?.name !== target.name || (app.type && app.type !== target.type)) continue;
      const paths = app.destinations?.length ? app.destinations.map(d => d?.uri)
        : app.self_hosted_domains?.length ? app.self_hosted_domains : [app.domain];
      if (!Array.isArray(paths) || paths.some(uri => typeof uri !== 'string' || !uri))
        throw { error: 'invalid_access_response' };
      if (!paths.some(uri => expected.has(uri))) continue;
      if (paths.length !== expected.size || new Set(paths).size !== expected.size ||
          paths.some(uri => !expected.has(uri)) || !app.id || match)
        throw { error: 'access_app_conflict' };
      match = app.id;
    }
    seen += result.length;
    const more = info.total_pages != null ? page < info.total_pages
      : info.total_count != null ? seen < info.total_count : result.length >= (info.per_page || perPage);
    if (!more) {
      if (seen < info.total_count) throw { error: 'partial_response' };
      return match;
    }
    if (!result.length) break;
  }
  throw { error: 'partial_response' };
}

export async function accessAction(db, sys, panel, data, fetcher = fetch) {
  if (data.dryRun !== undefined && typeof data.dryRun !== 'boolean') return failed('invalid_dry_run');
  const id = sys.cf_access_app_id;
  const emails = (sys.cf_access_emails || '').split(',').filter(Boolean);
  const remove = data.action === 'cf_access_remove';
  if (data.action === 'cf_access_status') return {
    success: true, enabled: sys.cf_access_enabled === 'true', scope: sys.cf_access_scope, appId: id,
    aud: sys.cf_access_aud, teamDomain: sys.cf_access_team_domain, emailCount: emails.length,
    emails, skipPassword: sys.cf_access_skip_password === 'true', zeroTrustActivated: tokenCache(sys).zeroTrustActivated ?? (id ? true : null)
  };
  if (!remove && !emails.length) return failed('access_emails_required');
  if (!sys.cloudflare_token) return failed('missing_token');
  if (!sys.cloudflare_account_id) return failed('missing_account');
  const api = client(sys.cloudflare_token, fetcher);
  const root = '/accounts/' + encodeURIComponent(sys.cloudflare_account_id) + '/access/';
  const apps = root + 'apps' + (id ? '/' + encodeURIComponent(id) : '');
  let updates;
  try {
    if (remove) {
      if (id && !data.dryRun) await api(apps, 'DELETE').catch(e => { if (e.status !== 404) throw e; });
      updates = { cf_access_enabled: 'false', cf_access_app_id: '', cf_access_aud: '' };
    } else {
      const { panels } = edgeHosts(sys, panel);
      if (!panels.includes(panel)) return failed('admin_host_required');
      const org = await api(root + 'organizations').catch(e => {
        if (e.status === 404) throw { error: 'zero_trust_not_activated' };
        if (e.error === 'permission_denied') {
          if (sys.cf_access_team_domain) return {};
          throw { error: 'organization_read_denied' };
        }
        throw e;
      });
      const team = sys.cf_access_team_domain || org?.auth_domain;
      if (!team) throw { error: 'zero_trust_not_activated' };
      normalizeSecuritySettings({ cf_access_team_domain: team, cf_access_emails: sys.cf_access_emails });
      const whole = sys.cf_access_scope === 'whole_host';
      const paths = ['/update', sys.agent_report_path].filter(p => p && matchAgentReportRoute(new URL('https://' + panels[0] + p), sys));
      const destinations = panels.map(host => ({
        type: 'public', uri: whole ? host : host + '/admin',
        ...(whole && paths.length ? { overrides: paths.map(path_pattern => ({ path_pattern, behavior: 'public' })) } : {})
      }));
      const app = { type: 'self_hosted', name: 'CFSMX Managed Admin', domain: destinations[0].uri, destinations,
        policies: [{ name: 'CFSMX Managed Admin', decision: 'allow', precedence: 1,
          include: emails.map(email => ({ email: { email } })) }] };
      const appId = id || await findManagedApp(api, apps, app);
      if (data.dryRun === true) {
        if (id) await api(apps);
        return { success: true, destinations, emailCount: emails.length, teamDomain: team };
      }
      const path = appId ? root + 'apps/' + encodeURIComponent(appId) : apps;
      const saved = await api(path, appId ? 'PUT' : 'POST', app);
      if (!saved?.id || !saved.aud) return failed('invalid_access_response');
      updates = { cf_access_enabled: 'true', cf_access_app_id: saved.id, cf_access_aud: saved.aud, cf_access_team_domain: team };
    }
    if (!data.dryRun) await saveSiteOptions(db, updates);
    return { success: true, appId: updates.cf_access_app_id, aud: updates.cf_access_aud, teamDomain: updates.cf_access_team_domain };
  } catch (e) {
    if (!remove && updates?.cf_access_app_id) {
      const conflict = e.code === 'settings_conflict';
      return {
        success: false, partialSuccess: true, retryable: true,
        error: conflict ? e.code : 'access_persist_failed', status: conflict ? 409 : 422,
        appId: updates.cf_access_app_id, aud: updates.cf_access_aud,
        message: '云端应用已生效，本地配置未保存。请刷新并核对保护范围，保持相同配置重试同步即可复用应用。'
      };
    }
    if (e.code === 'settings_conflict') return { success: false, error: e.code, status: 409 };
    if (e.error === 'zero_trust_not_activated')
      return { ...failed('zero_trust_not_activated'), signupUrl: 'https://one.dash.cloudflare.com/', message: '请开通 Zero Trust，50 用户内免费' };
    if (e.error === 'organization_read_denied') return { ...failed('missing_permission'), missingPermissions: ['access_acct:read'] };
    if (e.error === 'permission_denied') return { ...failed('missing_permission'), missingPermissions: ['access:edit'] };
    return failed(e.error || 'access_sync_failed');
  }
}
