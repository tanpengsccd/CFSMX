import { edgeHosts, generateEdgeRules, generateVisitorEdgeRules, assertStrictlyHostScoped } from './cfEdgeRules.js';
import { hostname } from '../shared/securitySettings.js';
import { isSecretMaskSentinel } from '../shared/secretMask.js';
import { parseVisitorOnlyHosts } from '../shared/visitorHost.js';

const managed = rule => /^cfsmx_(?!static_)/.test(rule.ref || '');
// Strip only Cloudflare Rulesets GET read-only metadata before whole-list PUT;
// preserve id, ref, enabled, description, action_parameters, logging, ratelimit, etc.
const writableRule = ({ version, last_updated, categories, ...rest }) => rest;
const phases = { custom: 'http_request_firewall_custom', rate: 'http_ratelimit' };
const inZone = (name, zone) => name === zone || name.endsWith('.' + zone);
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
  return async (path, method = 'GET', body = null) => {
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
    if (response.status === 404 && method === 'GET' && path.endsWith('/entrypoint')) return { rules: [] };
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.success) {
      // Never reflect raw Cloudflare errors, headers or upstream payloads in the response/audit.
      const detail = JSON.stringify(json?.errors || []);
      if ([401, 403].includes(response.status) || /authentication|permission|not authorized|10000/.test(detail.toLowerCase())) {
        throw failure('permission_denied', '请检查 Token 权限和 Zone 范围');
      }
      if (/mitigation[_ ]timeout/i.test(detail)) throw failure('mitigation_timeout', '限流缓解时间不支持');
      if (/quota|maximum|too many|exceed|limit.*rules|rules.*limit/i.test(detail)) throw failure('slots', '规则槽位不足');
      throw failure('cloudflare_error', 'Cloudflare 操作失败，HTTP ' + response.status + '，请检查权限、配置及套餐');
    }
    if (json.result_info?.total_pages > 1) throw failure('partial_response', '存在多页记录，请手工核对');
    return json.result;
  };
}

async function resolveZoneByHostname(api, targetHost) {
  const labels = hostname(targetHost).split('.');
  while (labels.length >= 2) {
    const name = labels.join('.');
    const zones = await api('/zones?name=' + encodeURIComponent(name));
    const matches = (Array.isArray(zones) ? zones : []).filter(zone => zone.name === name && typeof zone.id === 'string');
    if (matches.length > 1) throw failure('ambiguous_zone', '请指定唯一 Zone ID');
    if (matches.length && /^[a-zA-Z0-9_-]{1,64}$/.test(matches[0].id)) return { id: matches[0].id, name };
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

async function provisionSingleHost(api, root, zoneName, host, script, { allowApex = false } = {}) {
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
    await api(dnsPath, 'POST', { type: 'AAAA', name: host, content: '100::', proxied: true, ttl: 1 })
      .catch(e => { throw Object.assign(e, { state }); });
    state.dns = 'created';
  }
  if (!exact.length) {
    state.permission = 'Workers Routes Edit';
    await api(routesPath, 'POST', { pattern, script })
      .catch(e => { throw Object.assign(e, { state }); });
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

async function synchronize(api, root, action, result, allowed) {
  const remove = action === 'cf_waf_remove';
  const plan = [];
  for (const [key, phase] of Object.entries(phases)) {
    const path = root + '/rulesets/phases/' + phase + '/entrypoint';
    const before = await readRules(api, path, phase);
    result.preflight[key] = true;
    const after = remove ? [] : result.rules[key];
    const preserved = before.filter(rule => !managed(rule) && !after.some(next => next.ref === rule.ref));
    const skip = key === 'rate' && preserved.length && !remove;
    result[key] = describe(before, skip ? before.filter(managed) : after);
    if (skip) {
      result.rateLimitSkipped = 'occupied_by_other_rule';
      result.warnings.push('已有其他限流规则，跳过整个限流阶段');
      continue;
    }
    if (after.length || before.some(managed)) plan.push({ key, phase, path, before, after, preserved });
  }
  if (!remove && plan.some(p => p.key === 'custom' && p.preserved.length + p.after.length > 5)) throw slotConflict(result, 'custom');
  if (action === 'cf_waf_preview') return;

  for (const { key, phase, path, before, after, preserved } of plan) {
    const write = async () => {
      // Recheck immediately before each whole-list PUT, including fallback.
      if (!same(before, await readRules(api, path, phase))) throw failure('changed', '规则已变化，请重新预览');
      for (const rule of after) assertStrictlyHostScoped(rule, allowed);
      try {
        await api(path, 'PUT', { rules: [...preserved.map(writableRule), ...after] });
      } catch (e) {
        if (e.error === 'slots') throw slotConflict(result, key);
        throw e;
      }
    };
    try {
      await write();
    } catch (e) {
      if (key !== 'rate' || e.error !== 'mitigation_timeout' || !after.length) throw e;
      after[0].ratelimit.mitigation_timeout = 60;
      await write();
    }
    result.written.push(key);
    if (key === 'rate' && after.length) result.mitigationTimeout = after[0].ratelimit.mitigation_timeout;
  }
}

async function synchronizeCrossZoneVisitors(api, settings, action, crossZoneVisitors) {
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
      const z = await resolveZoneByHostname(api, vHost);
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
      }
      await synchronize(api, '/zones/' + zone.id, action, subResult, hosts);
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
export async function runEdgeAction(settings, panel, { action, script = 'cf-server-monitor', host = '', hosts = null }, fetcher = fetch) {
  const normalizedAction = action === 'cf_waf_rollback' ? 'cf_waf_remove' : action === 'cf_waf_sync' ? 'cf_waf_apply' : action;
  const route = normalizedAction === 'cf_ingest_route_provision';
  const visitorRoute = normalizedAction === 'cf_visitor_route_provision';
  const token = resolveEdgeToken(settings);
  const api = client(token, fetcher);

  if (visitorRoute) {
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
    if (!['cf_waf_preview', 'cf_waf_apply', 'cf_waf_remove', 'cf_ingest_route_provision'].includes(normalizedAction)) {
      throw failure('unknown_action', '未知动作');
    }
    const { panels, ingest, visitors, allowed } = edgeHosts(settings, panel);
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
      await synchronize(api, root, normalizedAction, result, primaryAllowed);
      if (crossZoneVisitors.length > 0) {
        const visitorZones = await synchronizeCrossZoneVisitors(api, settings, normalizedAction, crossZoneVisitors);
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
