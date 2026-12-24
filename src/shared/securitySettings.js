import { isSecretMaskSentinel } from './secretMask.js';

export const SECURITY_DEFAULTS = Object.freeze({
  admin_waf_enabled: 'true', visitor_waf_enabled: 'true', agent_waf_enabled: 'true',
  visitor_host_mode: 'follow_admin', agent_host_mode: 'follow_admin', agent_report_hosts: '',
  cf_access_enabled: 'false', cf_access_skip_password: 'false', cf_access_scope: 'admin_path',
  cf_access_team_domain: '', cf_access_emails: '', cf_access_app_id: '', cf_access_aud: '',
  cf_waf_token: '',
  cf_waf_reuse_cf_token: 'true',
  cf_waf_zone_id: '',
  cf_waf_panel_hosts: '',
  cf_waf_rate_limit_enabled: 'true',
  cf_waf_rate_limit_10s: '60',
  surge_shield_mode: 'auto',
  surge_shield_req_10s: '120',
  surge_shield_ws_concurrent: '30',
  surge_shield_ws_connect_10s: '25',
  surge_shield_cooldown_sec: '300',
  surge_shield_snapshot_ttl_sec: '45'
});
export const SECURITY_FIELDS = Object.freeze(Object.keys(SECURITY_DEFAULTS));
export const SECURITY_RANGES = Object.freeze({
  cf_waf_rate_limit_10s: [10, 300],
  surge_shield_req_10s: [20, 5000],
  surge_shield_ws_concurrent: [5, 500],
  surge_shield_ws_connect_10s: [5, 500],
  surge_shield_cooldown_sec: [30, 3600],
  surge_shield_snapshot_ttl_sec: [10, 300]
});

export function hostname(value) {
  const host = String(value).trim().toLowerCase().replace(/\.$/, '');
  if (host.length > 253 || !/\.[a-z][a-z0-9-]*$/.test(host) ||
      host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('请输入纯域名，不能包含通配符、端口或路径');
  }
  return host;
}

export function normalizeSecuritySettings(input) {
  const result = {};
  for (const key of SECURITY_FIELDS) {
    const raw = input[key];
    if (raw === undefined) continue;
    const invalid = () => { throw new Error('设置值无效 ' + key); };
    if (SECURITY_RANGES[key]) {
      const [min, max] = SECURITY_RANGES[key];
      if (!['string', 'number'].includes(typeof raw) || !/^\d+$/.test(raw) || +raw < min || +raw > max) {
        throw new Error(key + ' 须为 ' + min + '–' + max + ' 的整数');
      }
      result[key] = String(+raw);
    } else if (key.endsWith('_enabled') || key === 'cf_access_skip_password' || key === 'cf_waf_reuse_cf_token') {
      if (![true, false, 'true', 'false'].includes(raw)) invalid();
      result[key] = String(raw);
    } else {
      if (typeof raw !== 'string') invalid();
      let value = raw.trim();
      if (key.endsWith('_host_mode') && !['follow_admin', 'dedicated'].includes(value)) invalid();
      if (key === 'cf_access_scope' && !['admin_path', 'whole_host'].includes(value)) invalid();
      if (key === 'cf_access_team_domain' && value) {
        value = hostname(value);
        if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(value)) invalid();
      }
      if (key === 'cf_access_emails' && value) {
        const emails = [...new Set(value.toLowerCase().split(',').map(v => v.trim()))];
        if (emails.length > 20) invalid();
        for (const email of emails) {
          const [local, domain] = email.split('@');
          if (email.length > 254 || !/^[a-z0-9_+%.'-]{1,64}@[a-z0-9.-]+$/.test(email) ||
            /^\.|\.$|\.\./.test(local) || hostname(domain) !== domain) invalid();
        }
        value = emails.join(',');
      }
      if (key === 'agent_report_hosts' && value) value = [...new Set(value.split(',').map(hostname))].join(',');
      if (key === 'cf_waf_panel_hosts' && value) value = [...new Set(value.split(',').map(hostname))].join(',');
      if (key === 'cf_waf_zone_id' && !/^[a-zA-Z0-9_-]{0,64}$/.test(value)) invalid();
      if (key === 'cf_waf_token' && !isSecretMaskSentinel(value) && !/^[!-~]{0,256}$/.test(value)) invalid();
      if (key === 'surge_shield_mode' && !['auto', 'always_static', 'off'].includes(value)) invalid();
      result[key] = value;
    }
  }
  return result;
}

// 两个设置入口共用。老客户端只提交单域时仍可切换，回显首项不丢备用域。
export function alignRoutingPatch(patch, sys, report, panel) {
  delete patch.cf_token_check_cache;
  delete patch.cf_access_app_id;
  delete patch.cf_access_aud;
  if (report.agent_report_host !== undefined && patch.agent_report_hosts === undefined) {
    patch.agent_report_hosts = report.agent_report_host && report.agent_report_host === sys.agent_report_host
      ? sys.agent_report_hosts || report.agent_report_host : report.agent_report_host;
  }
  if (patch.agent_report_hosts !== undefined) {
    report.agent_report_host = patch.agent_report_hosts.split(',')[0];
    patch.agent_host_mode ??= patch.agent_report_hosts ? 'dedicated' : 'follow_admin';
  }
  if (patch.visitor_only_hosts !== undefined)
    patch.visitor_host_mode ??= patch.visitor_only_hosts ? 'dedicated' : 'follow_admin';
  if (patch.visitor_host_mode === 'follow_admin') patch.visitor_only_hosts = '';
  if (patch.agent_host_mode === 'follow_admin') patch.agent_report_hosts = report.agent_report_host = '';
  const cfg = { ...sys, ...patch, ...report };
  if (cfg.visitor_host_mode === 'follow_admin' && cfg.static_visitor_mode === 'static') return 'dedicated_visitor_required';
  const panels = [panel, ...(cfg.cf_waf_panel_hosts || '').split(',')];
  if ((cfg.agent_report_hosts || cfg.agent_report_host || '').split(',').some(h => h && panels.includes(h))) return 'agent_host_conflict';
  if (cfg.cf_access_enabled === 'true' && cfg.cf_access_aud && (!cfg.cf_access_emails || !cfg.cf_access_team_domain))
    return 'access_lockout';
}
