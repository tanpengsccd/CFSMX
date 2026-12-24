import { backupRules, readBackup, restoreSnapshot, validateOverride, planCustom } from './wafBackup.js';
import { visitorRule, staticRules, edgeHosts, generateEdgeRules, generateVisitorEdgeRules, assertStrictlyHostScoped } from './cfEdgeRules.js';
import { hostname } from '../shared/securitySettings.js';
import { isSecretMaskSentinel } from '../shared/secretMask.js';
import { parseVisitorOnlyHosts } from '../shared/visitorHost.js';

const managed = rule => /^cfsmx_(?!static_)/.test(rule.ref || '');
// Strip only Cloudflare Rulesets GET read-only metadata before whole-list PUT;
// preserve id, ref, enabled, description, action_parameters, logging, ratelimit, etc.
const writableRule = ({ side, charCount, maxChars, version, last_updated, categories, ...rest }) => rest;
const phases = { custom: 'http_request_firewall_custom', rate: 'http_ratelimit' };
export const inZone = (name, zone) => name === zone || name.endsWith('.' + zone);
const failure = (error, message) => Object.assign(new Error(message), { error });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function resolveEdgeToken(settings) {
  const rawDedicated = String(settings?.cf_waf_token || '').trim();
  const dedicated = isSecretMaskSentinel(rawDedicated) ? '' : rawDedicated;
  if (dedicated) return dedicated;
  const reuseRaw = settings?.cf_waf_reuse_cf_token;
  const reuseDisabled = reuseRaw === false || String(reuseRaw ?? 'true').trim().toLowerCase() === 'false';
  if (reuseDisabled) return '';
  const rawMain = String(settings?.cloudflare_token || '').trim();
  return isSecretMaskSentinel(rawMain) ? '' : rawMain;
}

function client(token, fetcher) {
  return async (path, method = 'GET', body = null, { withPageInfo = false } = {}) => {
    if (!token) throw failure('missing_token', '请配置 WAF Token 或启用复用');
    let response;
    try {
      response = await fetcher('https://api.cloudflare.com/client/v4' + path, {
        method, redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw failure('network_error', 'Cloudflare 请求失败，请重新预览核实状态');
    }
    if (method === 'DELETE' && response.status === 204) return true;
    if (response.status === 404 && method === 'GET' && path.endsWith('/entrypoint')) return { rules: [] };
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.success) {
      // Never reflect raw Cloudflare errors, headers or upstream payloads in the response/audit.
      const detail = JSON.stringify(json?.errors || []);
      if ([401, 403].includes(response.status) || /authentication|permission|not authorized|10000/.test(detail.toLowerCase())) {
        throw failure('permission_denied', '请检查 Token 权限和 Zone 范围');
      }
      if (path.includes('/access/') && /not (?:enabled|activated|subscribed)|organization (?:does not exist|not found)|subscription required/i.test(detail))
        throw failure('zero_trust_not_activated', '请开通 Zero Trust');
      if (/mitigation[_ ]timeout/i.test(detail)) throw failure('mitigation_timeout', '限流缓解时间不支持');
      if (/quota|maximum|too many|exceed|limit.*rules|rules.*limit/i.test(detail)) throw failure('slots', '规则槽位不足');
      throw Object.assign(failure('cloudflare_error', 'Cloudflare 操作失败，HTTP ' + response.status + '，请检查权限、配置及套餐'), { status: response.status });
    }
    if (withPageInfo) return { result: json.result, info: json.result_info || {} };
    if (json.result_info?.total_pages > 1) throw failure('partial_response', '存在多页记录，请手工核对');
    return json.result;
  };
}

async function resolveZoneByHostname(api, targetHost, accountId = '') {
  const labels = hostname(targetHost).split('.');
  while (labels.length >= 2) {
    const name = labels.join('.');
    const zones = await api('/zones?name=' + encodeURIComponent(name));
    const candidates = (Array.isArray(zones) ? zones : []).filter(zone => zone.name === name && typeof zone.id === 'string');
    const matches = accountId ? candidates.filter(z => z.account?.id === accountId) : candidates;
    if (candidates.length && !matches.length) throw failure('zone_account_mismatch', '目标 Zone 不属于当前账户或无法验证归属');
    if (matches.length > 1) throw failure('ambiguous_zone', '请指定唯一 Zone ID');
    if (matches.length && /^[a-zA-Z0-9_-]{1,64}$/.test(matches[0].id)) return { id: matches[0].id, name, accountId: matches[0].account?.id || '' };
    labels.shift();
  }
  throw failure('zone_unavailable', '找不到 Zone，请检查域名所属 Zone 及 Zone Read 权限');
}

async function resolveZone(api, cfg, panel) {
  const id = String(cfg.cf_waf_zone_id || cfg.cf_dns_zone_id || '').trim();
  if (id) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw failure('invalid_zone', 'Zone ID 无效');
    const zone = await api('/zones/' + id);
    return { id, name: hostname(zone?.name) };
  }
  return resolveZoneByHostname(api, panel);
}

async function provisionSingleHost(api, root, zoneName, host, script, { allowApex = false, onCreated } = {}) {
  const depthDiff = host.split('.').length - zoneName.split('.').length;
  if (allowApex ? (depthDiff !== 0 && depthDiff !== 1) : (depthDiff !== 1)) {
    throw failure('wildcard_mismatch', allowApex ? '通配证书只覆盖根域或 Zone 下一级子域' : '通配证书只覆盖 Zone 下一级子域');
  }
  const dnsPath = root + '/dns_records';
  const routesPath = root + '/workers/routes';
  const pattern = host + '/*';
  const state = { dns: 'pending', route: 'pending', permission: 'Zone DNS Edit' };

  const records = await api(dnsPath + '?name=' + encodeURIComponent(host)).catch(e => { throw Object.assign(e, { state }); });
  if (!Array.isArray(records)) throw Object.assign(failure('invalid_response', '无法核对现有 DNS'), { state });
  if (records.some(r => r.type !== 'AAAA' || r.content !== '100::' || !r.proxied)) {
    state.dns = 'skipped';
    throw Object.assign(failure('dns_conflict', '已有其他 DNS 记录，未修改 DNS 或接管流量'), { state });
  }
  state.dns = records.length ? 'existing' : 'pending';

  state.permission = 'Workers Routes Edit';
  const routes = await api(routesPath).catch(e => { throw Object.assign(e, { state }); });
  if (!Array.isArray(routes) || routes.some(item => typeof item?.pattern !== 'string')) {
    throw Object.assign(failure('invalid_response', '无法核对现有路由'), { state });
  }
  const exact = routes.filter(r => {
    const norm = r.pattern?.toLowerCase().replace(/^https?:\/\//, '');
    return norm === host || norm.startsWith(host + '/') || norm.startsWith(host + '*');
  });
  if (exact.some(r => r.pattern !== pattern || r.script !== script)) {
    state.route = 'skipped';
    throw Object.assign(failure('route_conflict', '该域已有其他路由，请手工核对'), { state });
  }
  state.route = exact.length ? 'existing' : 'pending';

  if (!records.length) {
    state.permission = 'Zone DNS Edit';
    const record = await api(dnsPath, 'POST', { type: 'AAAA', name: host, content: '100::', proxied: true, ttl: 1 })
      .catch(e => { throw Object.assign(e, { state }); });
    onCreated?.('dns', dnsPath, record);
    state.dns = 'created';
  }
  if (!exact.length) {
    state.permission = 'Workers Routes Edit';
    const route = await api(routesPath, 'POST', { pattern, script })
      .catch(e => { throw Object.assign(e, { state }); });
    onCreated?.('route', routesPath, route);
    state.route = 'created';
  }
  delete state.permission;
  return state;
}

async function provision(api, root, host, script, result) {
  try {
    const state = await provisionSingleHost(api, root, result.zoneName, host, script, { allowApex: false });
    result.dns = state.dns;
    result.route = state.route;
    delete result.permission;
  } catch (e) {
    if (e?.state) {
      result.dns = e.state.dns;
      result.route = e.state.route;
      if (e.state.permission) result.permission = e.state.permission;
    }
    throw e;
  }
}

async function provisionVisitorHosts(api, settings, { host = '', hosts = null, script = 'cf-server-monitor' } = {}) {
  if (typeof script !== 'string' || !/^[a-zA-Z0-9_-]{1,63}$/.test(script)) {
    return {
      success: false,
      error: 'invalid_route',
      message: '请提供有效的 Worker 脚本名称',
      results: [],
      warnings: [],
      written: []
    };
  }
  const savedVisitors = parseVisitorOnlyHosts(settings?.visitor_only_hosts);
  if (savedVisitors.length === 0) {
    return {
      success: false,
      error: 'no_visitor_hosts',
      message: '请先保存至少一个游客专用域',
      results: [],
      warnings: [],
      written: []
    };
  }

  let targets = savedVisitors;
  if (typeof host === 'string' && host.trim()) {
    let cleanTarget;
    try {
      cleanTarget = hostname(host);
    } catch {
      return {
        success: false,
        error: 'invalid_visitor_only_host',
        message: '指定游客域名格式无效',
        results: [],
        warnings: [],
        written: []
      };
    }
    if (!savedVisitors.includes(cleanTarget)) {
      return {
        success: false,
        error: 'visitor_host_not_configured',
        message: '指定域名不在已保存的游客专用域列表中',
        results: [],
        warnings: [],
        written: []
      };
    }
    targets = [cleanTarget];
  } else if (Array.isArray(hosts) && hosts.length > 0) {
    const cleanSet = [];
    for (const item of hosts) {
      let cleanItem;
      try {
        cleanItem = hostname(String(item || ''));
      } catch {
        return {
          success: false,
          error: 'invalid_visitor_only_host',
          message: '指定游客域名格式无效',
          results: [],
          warnings: [],
          written: []
        };
      }
      if (!savedVisitors.includes(cleanItem)) {
        return {
          success: false,
          error: 'visitor_host_not_configured',
          message: `域名 ${cleanItem} 不在已保存的游客专用域列表中`,
          results: [],
          warnings: [],
          written: []
        };
      }
      if (!cleanSet.includes(cleanItem)) cleanSet.push(cleanItem);
    }
    targets = cleanSet;
  }

  const results = [];
  const written = [];
  const warnings = [];
  const zoneCache = new Map();

  for (const targetHost of targets) {
    const item = {
      host: targetHost,
      zoneId: '',
      zoneName: '',
      dnsAction: 'skipped',
      routeAction: 'skipped',
      ok: false,
      error: ''
    };
    try {
      let zone = null;
      for (const cached of zoneCache.values()) {
        if (inZone(targetHost, cached.name)) {
          zone = cached;
          break;
        }
      }
      if (!zone) {
        zone = await resolveZoneByHostname(api, targetHost);
        zoneCache.set(zone.id, zone);
      }
      item.zoneId = zone.id;
      item.zoneName = zone.name;

      const state = await provisionSingleHost(api, '/zones/' + zone.id, zone.name, targetHost, script, { allowApex: true });
      item.dnsAction = state.dns;
      item.routeAction = state.route;
      item.ok = true;
      if (state.dns === 'created' || state.route === 'created') {
        written.push(targetHost);
      }
    } catch (e) {
      if (e?.state) {
        item.dnsAction = e.state.dns || 'skipped';
        item.routeAction = e.state.route || 'skipped';
      }
      item.ok = false;
      item.error = e?.error || 'provision_failed';
      item.message = e?.message || '游客域建路失败';
      warnings.push(`${targetHost}: ${item.message}`);
    }
    results.push(item);
  }

  const allOk = results.length > 0 && results.every(r => r.ok);
  return {
    success: allOk,
    ...(allOk ? {} : { error: results.find(r => !r.ok)?.error || 'provision_partial_failed', message: warnings.join('; ') }),
    results,
    warnings,
    written
  };
}

async function readRules(api, path, phase) {
  const value = await api(path);
  // Existing entrypoints emptied by PUT { rules: [] } may omit `rules` in Cloudflare GET responses.
  const rules = value?.rules === undefined && typeof value?.id === 'string' && value?.phase === phase
    ? []
    : value?.rules;
  if (!Array.isArray(rules) || rules.some(rule => !rule || typeof rule !== 'object' || Array.isArray(rule))) {
    throw failure('invalid_response', '无法确认现有规则，已停止同步');
  }
  return rules;
}

function describe(before, after) {
  const preserved = before.filter(rule => !managed(rule));
  const previous = before.filter(managed);
  return {
    count: preserved.length,
    summary: preserved.map(({ ref, description, action }) => ({ ref, description, action })),
    message: '将保留 ' + preserved.length + ' 条其他域名规则',
    diff: { before: previous, after }
  };
}

function slotConflict(result, phase) {
  const used = result[phase].count;
  result.conflict = { phase, used, remaining: Math.max(0, (phase === 'custom' ? 5 : 1) - used),
    required: result.rules[phase].length };
  return failure('slots', '规则槽位不足，请压缩合并或手工调整其他规则');
}

async function synchronize(api, root, action, result, allowed, context) {
  const { db, actor, restore, override } = context;
  const remove = action === 'cf_waf_remove';
  const plan = [], snapshot = {};
  for (const [key, phase] of Object.entries(phases)) {
    const path = root + '/rulesets/phases/' + phase + '/entrypoint';
    const before = snapshot[key] = await readRules(api, path, phase);
    result.preflight[key] = true;
    const full = Boolean(restore || (key === 'custom' && override));
    let after = restore ? restore[key] : full ? override : remove ? [] : result.rules[key];
    // 压缩规则可能包含静态站的路径白名单。撤销常规 WAF 时恢复独立白名单。
    if (remove && key === 'custom' && context.staticHosts?.length &&
        before.some(r => r.ref === 'cfsmx_merged_block_guard') &&
        !before.some(r => r.ref === 'cfsmx_static_visitor_path_allowlist'))
      after = [visitorRule(context.staticHosts, { static_visitor_mode: 'static' })];
    const preserved = full ? [] : before.filter(rule => !managed(rule) && !after.some(next => next.ref === rule.ref));
    if (key === 'rate' && after.some(r => r.expression.length > 4096)) throw failure('invalid_rate', '限流规则超过 4096 字符');
    if (key === 'custom') after = planCustom(result, preserved, after, allowed, full, Boolean(restore));
    const skip = key === 'rate' && preserved.length && !remove && after.length;
    result[key] = full ? { count: 0, diff: { before, after } } : describe(before, skip ? before.filter(managed) : after);
    if (full) result.fullZoneOverride = true;
    if (key === 'rate' && override) result[key].diff = { before, after: skip ? before : [...preserved, ...after] };
    if (skip) {
      result.rateLimitSkipped = 'occupied_by_other_rule';
      result.warnings.push('已有其他限流规则，跳过整个限流阶段');
      continue;
    }
    if (after.length || before.some(managed) || (full && before.length))
      plan.push({ key, phase, path, before, after, preserved, full });
  }
  if (action === 'cf_waf_preview' || context.dryRun) return;
  if (!remove && result.slotStatus.overflow) throw slotConflict(result, 'custom');
  if (!plan.length) return;
  try { result.backup = await backupRules(db, actor, action, result, snapshot); }
  catch { throw failure('backup_failed', 'D1 备份失败，已停止写入'); }

  for (const { key, phase, path, before, after, preserved, full } of plan) {
    const write = async () => {
      // Recheck immediately before each whole-list PUT, including fallback.
      if (!same(before, await readRules(api, path, phase))) throw failure('changed', '规则已变化，请重新预览');
      if (!full) for (const rule of after) assertStrictlyHostScoped(rule, allowed);
      try {
        await api(path, 'PUT', { rules: [...preserved.map(writableRule), ...after.map(writableRule)] });
      } catch (e) {
        if (e.error === 'slots') throw slotConflict(result, key);
        throw e;
      }
    };
    try {
      await write();
    } catch (e) {
      if (full || key !== 'rate' || e.error !== 'mitigation_timeout' || !after.length) throw e;
      after[0].ratelimit.mitigation_timeout = 60;
      await write();
    }
    result.written.push(key);
    if (key === 'rate' && after.length) result.mitigationTimeout = after[0].ratelimit.mitigation_timeout;
  }
}

async function synchronizeCrossZoneVisitors(api, settings, action, crossZoneVisitors, context) {
  if (!crossZoneVisitors.length) return [];
  const grouped = new Map();
  const unresolved = [];

  for (const vHost of crossZoneVisitors) {
    let matchedGroup = null;
    for (const group of grouped.values()) {
      if (inZone(vHost, group.zone.name)) {
        matchedGroup = group;
        break;
      }
    }
    if (matchedGroup) {
      matchedGroup.hosts.push(vHost);
      continue;
    }
    try {
      const z = await resolveZoneByHostname(api, vHost, settings.cloudflare_account_id);
      if (!grouped.has(z.id)) {
        grouped.set(z.id, { zone: z, hosts: [vHost] });
      } else {
        grouped.get(z.id).hosts.push(vHost);
      }
    } catch (e) {
      unresolved.push({
        zoneId: '',
        zoneName: '',
        hosts: [vHost],
        success: false,
        error: e?.error || 'zone_unavailable',
        message: e?.message || `无法识别游客域 ${vHost} 所属 Zone`,
        warnings: [],
        written: [],
        preflight: { zone: false, custom: false, rate: false, write: 'unverified' }
      });
    }
  }

  const zoneResults = [...unresolved];
  for (const { zone, hosts } of grouped.values()) {
    const subResult = {
      zoneId: zone.id,
      zoneName: zone.name,
      hosts,
      success: false,
      warnings: [],
      written: [],
      preflight: { zone: true, custom: false, rate: false, write: 'unverified' }
    };
    try {
      if (action !== 'cf_waf_remove') {
        subResult.rules = generateVisitorEdgeRules(hosts, settings, zone.name);
        if (settings.static_visitor_mode === 'static') {
          const phases = staticRules(hosts, Number(settings.static_visitor_edge_ttl_sec || 60));
          subResult.staticRules = [...phases.http_request_transform, ...phases.http_request_cache_settings];
        }
      }
      await synchronize(api, '/zones/' + zone.id, action, subResult, hosts, {
        ...context, staticHosts: settings.static_visitor_mode === 'static' ? hosts : []
      });
      subResult.success = true;
    } catch (e) {
      subResult.error = e?.error || 'cloudflare_error';
      subResult.message = e?.message || `游客域 Zone (${zone.name}) 同步失败`;
    }
    zoneResults.push(subResult);
  }
  return zoneResults;
}

// Tier 3B 严格冻结：Workers Route 默认脚本名回退值保持 'cf-server-monitor'，与 wrangler.toml 的 Worker 名称对齐，防止破坏现网路由。
export async function runEdgeAction(settings, panel, data, fetcher = fetch, db, actor = 'admin') {
  const { action, script = 'cf-server-monitor', host = '', hosts = null } = data;
  if (data.dryRun !== undefined && typeof data.dryRun !== 'boolean')
    return { success: false, status: 422, error: 'invalid_dry_run' };
  const context = { db, actor, dryRun: data.dryRun === true };
  const normalizedAction = action === 'cf_waf_rollback' ? 'cf_waf_remove' : action === 'cf_waf_sync' ? 'cf_waf_apply' : action;
  const route = normalizedAction === 'cf_ingest_route_provision';
  const visitorRoute = normalizedAction === 'cf_visitor_route_provision';
  const token = resolveEdgeToken(settings);
  const api = client(token, fetcher);

  if ((route || visitorRoute) && context.dryRun) return { success: false, error: 'dry_run_unsupported', status: 422 };
  if (visitorRoute) {
    if (settings.visitor_host_mode === 'follow_admin') return { success: false, error: 'dedicated_visitor_required', status: 422 };
    if (settings.static_visitor_mode === 'static') return { success: false, error: 'static_mode_active' };
    if (!token) {
      return {
        success: false,
        error: 'missing_token',
        message: '请配置 WAF Token 或启用复用',
        results: [],
        warnings: [],
        written: []
      };
    }
    return provisionVisitorHosts(api, settings, { host, hosts, script });
  }

  const result = { success: false, warnings: [], written: [], preflight: { zone: false, custom: false, rate: false, write: 'unverified' } };
  try {
    if (action === 'cf_waf_backup_list' || action === 'cf_waf_backup_download') return await readBackup(db, data);
    if (action === 'cf_waf_restore') context.restore = await restoreSnapshot(db, data);
    if (data.customRulesOverride !== undefined) {
      context.override = validateOverride(data.customRulesOverride);
      if (normalizedAction !== 'cf_waf_preview' && (normalizedAction !== 'cf_waf_apply' || data.confirmFullOverride !== true))
        return { ...result, error: 'confirm_full_override_required', status: 422 };
    }
    if (!['cf_waf_restore', 'cf_waf_preview', 'cf_waf_apply', 'cf_waf_remove', 'cf_ingest_route_provision'].includes(normalizedAction)) {
      throw failure('unknown_action', '未知动作');
    }
    const { panels, ingest, visitors, allowed } = edgeHosts(settings, panel);
    if (context.restore) {
      const { zoneId, zoneName } = context.restore;
      const zone = await resolveZone(api, { cf_waf_zone_id: zoneId }, panels[0]);
      if (zone.name !== zoneName || ![...allowed, ...visitors].some(h => inZone(h, zoneName)))
        return { ...result, error: 'zone_mismatch', status: 422 };
      Object.assign(result, { zoneId, zoneName, rules: { custom: context.restore.custom, rate: context.restore.rate } });
      result.preflight.zone = true;
      await synchronize(api, '/zones/' + zoneId, action, result, allowed, context);
      return { ...result, success: true };
    }
    if (route) {
      if (!ingest || typeof script !== 'string' || !/^[a-zA-Z0-9_-]{1,63}$/.test(script)) throw failure('invalid_route', '请先配置独立上报域和有效脚本名');
      result.permission = 'Zone Read';
      result.manual = ['在 DNS 添加代理 AAAA ' + ingest + ' → 100::', '在 Workers Routes 添加 ' + ingest + '/* → ' + script];
    }
    const previewRules = (zone, sameZoneVisitors = []) => {
      if (route || normalizedAction === 'cf_waf_remove') return;
      result.rules = generateEdgeRules(settings, panel, zone, { visitorHosts: sameZoneVisitors });
      if (ingest && settings.agent_report_host_block_web === 'false') result.warnings.push('边缘仍将阻止独立上报域的网页和静态资源');
    };
    let zone;
    try {
      zone = await resolveZone(api, settings, panels[0]);
    } catch (e) {
      const fallbackZone = panels[0].split('.').slice(-2).join('.');
      const fallbackSameZoneVisitors = visitors.filter(v => inZone(v, fallbackZone));
      previewRules(fallbackZone, fallbackSameZoneVisitors);
      if (result.rules) result.warnings.push('Zone 未确认，复制限流表达式前请核对 upstream_zone 根域名');
      throw e;
    }
    result.zoneName = zone.name;
    result.zoneId = zone.id;
    result.preflight.zone = true;
    if (!allowed.every(name => inZone(name, zone.name))) throw failure('zone_mismatch', '面板或上报域不属于目标 Zone');
    const sameZoneVisitors = visitors.filter(v => inZone(v, zone.name));
    const crossZoneVisitors = visitors.filter(v => !inZone(v, zone.name));
    const root = '/zones/' + zone.id;
    if (route) {
      await provision(api, root, ingest, script, result);
    } else {
      previewRules(zone.name, sameZoneVisitors);
      const primaryAllowed = sameZoneVisitors.length ? [...allowed, ...sameZoneVisitors] : allowed;
      if (settings.static_visitor_mode === 'static' && sameZoneVisitors.length) {
        context.staticHosts = sameZoneVisitors;
        const phases = staticRules(sameZoneVisitors, Number(settings.static_visitor_edge_ttl_sec || 60));
        result.staticRules = [...phases.http_request_transform, ...phases.http_request_cache_settings];
      }
      await synchronize(api, root, normalizedAction, result, primaryAllowed, context);
      if (crossZoneVisitors.length > 0 && !context.override) {
        const visitorZones = await synchronizeCrossZoneVisitors(api, settings, normalizedAction, crossZoneVisitors, { ...context, override: null });
        result.visitorZones = visitorZones;
        for (const vz of visitorZones) {
          if (!vz.success) {
            result.warnings.push(`跨 Zone 游客域 (${vz.hosts.join(', ')}) ${normalizedAction === 'cf_waf_preview' ? '预览' : '同步'}失败: ${vz.message || vz.error}`);
          }
        }
      }
    }
    result.success = true;
  } catch (e) {
    if (e.status === 422) Object.assign(result, { status: 422, details: e.details });
    result.error = e.error || 'invalid_configuration';
    result.message = (e.error || e.message?.startsWith('请')) ? e.message : '请检查域名及安全设置';
    if (route && !['missing_token', 'permission_denied'].includes(result.error)) {
      delete result.manual;
      delete result.permission;
    }
    if (result.error === 'permission_denied' && !route) result.permission = result.preflight.zone ? 'Zone WAF Read / Edit' : 'Zone Read';
  }
  return result;
}

export { client, readRules, resolveZoneByHostname, writableRule, provisionSingleHost };

export const defaultWorkerService = 'cf-server-monitor';
export async function bindWorkerDomains(sys, data, panel, fetcher = fetch) {
  const account = sys.cloudflare_account_id;
  let saved;
  try { saved = JSON.parse(sys.cf_token_check_cache); } catch {}
  const service = data.script || (saved?.accountId === account && saved?.discoveredWorkerService) || defaultWorkerService;
  const dashboardUrl = 'https://dash.cloudflare.com/' + (account
    ? encodeURIComponent(account) + '/workers/services/view/' + encodeURIComponent(service) + '/production/settings'
    : '?to=/:account/workers-and-pages');
  const results = [];
  const fail = error => ({ success: false, error, dashboardUrl, results,
    missingPermissions: error === 'missing_permission' ? ['workers_scripts:edit'] : [] });
  if (!sys.cloudflare_token) return fail('missing_token');
  if (!account) return fail('missing_account');
  if ((data.dryRun !== undefined && typeof data.dryRun !== 'boolean') || !['admin','agent','visitor'].includes(data.side) || !Array.isArray(data.hosts) || !data.hosts.length ||
    !/^[a-zA-Z0-9_-]{1,63}$/.test(service)) return fail('invalid_domain_request');
  const api = client(sys.cloudflare_token, fetcher);
  const path = '/accounts/' + encodeURIComponent(account) + '/workers/domains';
  try {
    const targets = [...new Set(data.hosts.map(hostname))];
    const { panels, visitors, ingests } = edgeHosts(sys, panel);
    const reserved = { admin: [...panels, panel], visitor: visitors, agent: ingests };
    if (targets.some(h => Object.entries(reserved).some(([side, list]) => data.side !== side && list.includes(h)))) return fail('domain_conflict');
    const domains = await api(path);
    if (!Array.isArray(domains)) return fail('invalid_response');
    for (const host of targets) {
      const found = domains.find(d => d.hostname === host);
      if (found && (found.service !== service || (found.environment && found.environment !== 'production'))) {
        results.push({ host, error: 'domain_conflict' });
        return fail('domain_conflict');
      }
      if (found) { results.push({ host, status: 'existing' }); continue; }
      const zone = await resolveZoneByHostname(api, host);
      if (!data.dryRun) await api(path, 'PUT', { hostname: host, zone_id: zone.id, service, environment: 'production' });
      results.push({ host, zoneId: zone.id, status: data.dryRun ? 'planned' : 'bound' });
    }
    return { success: true, results, service, dashboardUrl };
  } catch (e) {
    return fail(e.error === 'permission_denied' ? 'missing_permission' :
      [400,409].includes(e.status) ? 'domain_conflict' : e.error || 'invalid_domain');
  }
}
