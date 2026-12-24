import {
  client, inZone, defaultWorkerService,
  readRules,
  resolveZoneByHostname,
  writableRule,
  provisionSingleHost,
} from './cfEdgeProtection.js';
import { backupRules, planCustom } from './wafBackup.js';
import { generateEdgeRules, generateVisitorEdgeRules, edgeHosts, staticRules, visitorRule, VISITOR_WAF_RULE_REF } from './cfEdgeRules.js';
import { bucketPath, r2Headers, upstreamError } from './staticPublisher.js';
import { validateVisitorHostPolicy } from '../shared/visitorHost.js';
import { STATIC_VISITOR_DEFAULTS, fail, validateStaticPatch, r2Disabled } from '../shared/staticVisitor.js';
import { saveSiteOptions } from '../utils/settings.js';
import { readStaticStatus } from './staticBinding.js';

// 压缩后的表达式无法按 ref 局部删除。按目标模式重新编译同区三侧，保留外部规则原序。
function recompileZone(sys, panel, zone, visitors) {
  if (!panel && !sys.cf_waf_panel_hosts) fail('zone_unavailable');
  const { allowed } = edgeHosts(sys, panel);
  const local = allowed.filter(host => inZone(host, zone.name));
  if (local.length && local.length !== allowed.length) fail('zone_mismatch');
  return local.length
    ? { allowed: [...local, ...visitors], rules: generateEdgeRules(sys, panel, zone.name, { visitorHosts: visitors }).custom }
    : { allowed: visitors, rules: generateVisitorEdgeRules(visitors, sys, zone.name).custom };
}

function parseHandoff(raw, warnings) {
  if (!raw) return [];
  try {
    const entries = JSON.parse(raw);
    if (Array.isArray(entries) && entries.every(d => d && ['hostname', 'service', 'environment', 'zone_id']
      .every(key => typeof d[key] === 'string' && d[key]))) return entries;
  } catch {}
  warnings.push('invalid_handoff_meta');
  return [];
}

async function orchestrate(env, settings, options, rollback, fetcher) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  if (!rollback && sys.visitor_host_mode === 'follow_admin') fail('dedicated_visitor_required');
  const previous = await readStaticStatus(env.DB);
  if (rollback && !previous.publishedHosts.length) fail('static_not_provisioned');
  const publishedJurisdiction = previous.jurisdiction ?? sys.static_visitor_r2_jurisdiction;
  const patch = {
    static_visitor_r2_bucket: rollback && previous.bucket ? previous.bucket : options.bucket ?? sys.static_visitor_r2_bucket,
    static_visitor_r2_jurisdiction: rollback ? publishedJurisdiction : options.jurisdiction ?? sys.static_visitor_r2_jurisdiction,
    static_visitor_enabled: rollback ? 'false' : 'true',
    static_visitor_mode: rollback ? 'worker' : 'static',
  };
  const policy = validateVisitorHostPolicy({
    visitorHostsRaw: rollback ? previous.publishedHosts : options.hosts ?? sys.visitor_only_hosts,
    currentHost: options.currentHost,
    agentReportHost: sys.agent_report_hosts || sys.agent_report_host,
    wafPanelHostsRaw: sys.cf_waf_panel_hosts,
    isPublic: sys.is_public,
  });
  if (!policy.ok) fail(policy.code, policy.message);
  if (!policy.hosts.length) fail('no_visitor_hosts');
  if (
    previous.publishedHosts?.length &&
    ((previous.bucket && previous.bucket !== patch.static_visitor_r2_bucket) ||
      publishedJurisdiction !== patch.static_visitor_r2_jurisdiction ||
      previous.publishedHosts.some((h) => !policy.hosts.includes(h)))
  )
    fail('rollback_required');
  // 回退只操作已发布域。域名草稿和缓存时长由 saveSiteOptions 从最新 D1 行合并。
  if (!rollback) {
    patch.visitor_only_hosts = policy.value;
    patch.static_visitor_edge_ttl_sec = options.edgeTtlSec ?? sys.static_visitor_edge_ttl_sec;
  }
  validateStaticPatch(patch, sys);
  Object.assign(sys, patch);
  const root = bucketPath(sys),
    domains = root + '/domains/custom';
  const api = client(sys.cloudflare_token, fetcher);
  async function r2(path, method = 'GET', body) {
    let res;
    try {
      res = await fetcher('https://api.cloudflare.com/client/v4' + path, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
        headers: { ...r2Headers(sys), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      fail('network_error');
    }
    if (res.status === 404 && ['GET', 'DELETE'].includes(method)) {
      const detail = await res
        .clone()
        .json()
        .catch(() => null);
      if (!r2Disabled(detail?.errors)) return null;
    }
    if (!res.ok) await upstreamError(res);
    if (res.status === 204) return true;
    const json = await res
      .clone()
      .json()
      .catch(() => null);
    if (!json?.success) await upstreamError(res);
    return json.result;
  }
  const exists = rollback || (await r2(root));
  const account = sys.cloudflare_account_id;
  const workerPath = '/accounts/' + account + '/workers/domains';
  let workerDomainsReadable = true;
  const workers = await api(workerPath).catch(e => {
    if (e.error !== 'permission_denied') throw e;
    workerDomainsReadable = false;
    return [];
  });
  if (!Array.isArray(workers)) fail('invalid_response');
  const panels = [options.currentHost, options.panelHost, ...(sys.cf_waf_panel_hosts || '').split(/[,\s]+/)].filter(Boolean);
  const warnings = [];
  let cache, handoff = parseHandoff(sys.static_visitor_handoff_meta, warnings);
  try { cache = JSON.parse(sys.cf_token_check_cache); } catch {}
  const service = panels.map(h => workers.find(d => d.hostname === h)?.service).find(Boolean)
    || (cache?.accountId === account && cache.discoveredWorkerService) || defaultWorkerService;
  const zoneLookups = new Map();
  const lookupZone = path => {
    if (!zoneLookups.has(path)) zoneLookups.set(path, api(path));
    return zoneLookups.get(path);
  };
  const zones = new Map(),
    steps = [],
    plans = [];
  // 逐主机从最长域名查起，仅缓存精确查询。固定编排次序，保留用户的配置顺序。
  const plannedHosts = rollback ? policy.hosts : [...policy.hosts].sort();
  for (const host of plannedHosts) {
    const resolved = await resolveZoneByHostname(lookupZone, host, account);
    const zone = zones.get(resolved.id) || { ...resolved, hosts: [], path: '/zones/' + resolved.id };
    zones.set(zone.id, zone);
    zone.hosts.push(host);
    if (rollback) {
      const occupied = workers.find(d => d.hostname === host);
      const original = handoff.find(d => d.hostname === host && d.zone_id === zone.id);
      if (options.restoreWorkerMode && occupied && occupied.service !== (original?.service || service))
        throw Object.assign(new Error('域名已被 Worker 占用'), {
          code: 'worker_domain_conflict', details: { service: occupied.service },
        });
      continue;
    }
    const bound = exists && (await r2(domains + '/' + host));
    if (bound?.enabled === false) fail('domain_disabled');
    const worker = workers.find(d => d.hostname === host);
    if (worker && (worker.service !== service || !worker.id || (worker.zone_id && worker.zone_id !== zone.id) || bound))
      throw Object.assign(new Error('域名已被 Worker 占用'), { code: 'worker_domain_conflict', details: { service: worker.service } });
    const routes = (zone.routes ??= await api(zone.path + '/workers/routes'));
    if (!Array.isArray(routes)) fail('invalid_response');
    const matching = routes.filter((r) => {
      const pattern = r.pattern.toLowerCase().replace(/^https?:\/\//, '');
      const name = pattern.split('/')[0];
      return name === host || (name.startsWith('*') && host.endsWith(name.slice(1)));
    });
    if (matching.some((r) => r.pattern !== host + '/*' || r.script !== service || !r.id))
      fail('route_conflict');
    const records = bound ? [] : await api(zone.path + '/dns_records?name=' + host);
    if (!Array.isArray(records)) fail('invalid_response');
    const managed = r => r.meta?.origin_worker_id || r.meta?.read_only;
    if (!worker && records.some(managed))
      fail(workerDomainsReadable ? 'dns_conflict' : 'worker_domain_permission_required');
    const dns = records.filter((r) => !managed(r) && ['A', 'AAAA', 'CNAME'].includes(r.type));
    if (
      dns.some(
        (r) => !r.id || (r.name && r.name !== host) || r.type !== 'AAAA' || !/^0?100::$/.test(r.content),
      )
    )
      fail('dns_conflict');
    steps.push({ zone, host, worker, bound: !!bound, dns, matching });
  }
  for (const zone of zones.values()) {
    for (const [phase, rules] of Object.entries(
      staticRules(zone.hosts, +sys.static_visitor_edge_ttl_sec),
    )) {
      const path = zone.path + '/rulesets/phases/' + phase + '/entrypoint';
      const before = await readRules(api, path, phase);
      // 旧游客白名单会拦截快照，仅迁移本项目的游客规则。
      let kept = before.filter(
        (r) =>
          !r.ref?.startsWith('cfsmx_static_') &&
          !((!rollback || options.restoreWorkerMode) && r.ref === VISITOR_WAF_RULE_REF),
      );
      let add = rollback
        ? options.restoreWorkerMode && phase === 'http_request_firewall_custom'
          ? [visitorRule(zone.hosts, sys)]
          : []
        : rules;
      let allowed = zone.hosts;
      if (phase === 'http_request_firewall_custom' && before.some(r => r.ref === 'cfsmx_merged_block_guard')) {
        const compiled = recompileZone(sys, panels[0], zone, rollback && !options.restoreWorkerMode ? [] : zone.hosts);
        kept = before.filter(r => !r.ref?.startsWith('cfsmx_'));
        add = compiled.rules;
        allowed = compiled.allowed;
      }
      if (!add.length && kept.length === before.length) continue;
      if (phase === 'http_request_firewall_custom') {
        const summary = { zoneName: zone.name };
        add = planCustom(summary, kept, add, allowed, false);
        if (summary.slotStatus.overflow)
          throw Object.assign(new Error('目标 Zone 的 WAF 规则槽位不足'), {
            code: 'slots', details: { zoneName: zone.name, ...summary.slotStatus },
          });
        const rate = await readRules(api, zone.path + '/rulesets/phases/http_ratelimit/entrypoint', 'http_ratelimit');
        zone.snapshot = { custom: before, rate };
      }
      plans.push({ path, phase, before, rules: [...kept.map(writableRule), ...add.map(writableRule)] });
    }
  }
  const result = {
    hosts: plannedHosts,
    bucket: patch.static_visitor_r2_bucket,
    jurisdiction: patch.static_visitor_r2_jurisdiction,
    warnings,
    createBucket: !exists,
    zones: [...zones.values()].map((z) => ({ name: z.name, hosts: z.hosts })),
    workerDomainsReadable,
    wafBackups: [],
    changes: steps.map(({ host, bound, dns, matching, worker }) => ({
      action: worker ? 'detach_worker_domain' : bound ? 'keep' : 'bind_r2',
      host,
      bound,
      deleteDns: dns.length,
      deleteRoutes: matching.length,
    })),
  };
  if (options.dryRun === true) return { ...result, dryRun: true };
  if (!exists) {
    try { await r2(root.slice(0, root.lastIndexOf('/')), 'POST', { name: result.bucket }); }
    catch (e) { if (e.details?.status !== 409 || !(await r2(root))) throw e; }
  }
  const undo = [];
  const remember = (resource, target, restore) => undo.push({ resource, target, restore });
  // 只撤销本轮创建、且能按 ID 定位的资源。缺少 ID 时禁止按名称盲删。
  const trackCreated = host => (resource, path, created) => {
    remember(resource, host, async () => {
      if (!created?.id) fail('missing_resource_id');
      await api(path + '/' + encodeURIComponent(created.id), 'DELETE');
    });
  };
  try {
    if (rollback) {
      for (const zone of zones.values()) {
        for (const host of zone.hosts) {
          const removed = await r2(domains + '/' + host, 'DELETE');
          if (removed !== null)
            remember('r2', host, () => r2(domains, 'POST', { domain: host, zoneId: zone.id, enabled: true, minTLS: '1.2' }));
        }
      }
    }
    for (const { zone, host, worker, bound, dns, matching } of steps) {
      if (worker) {
        const original = { hostname: host, service, environment: worker.environment || 'production', zone_id: zone.id };
        await api(workerPath + '/' + encodeURIComponent(worker.id), 'DELETE');
        remember('worker', host, () => api(workerPath, 'PUT', original));
        handoff = [...handoff.filter(d => d.hostname !== host), original];
      }
      for (const { id, pattern, script } of matching) {
        await api(zone.path + '/workers/routes/' + encodeURIComponent(id), 'DELETE');
        remember('route', host, () => api(zone.path + '/workers/routes', 'POST', { pattern, script }));
      }
      for (const { id, type, content, proxied, ttl } of dns) {
        await api(zone.path + '/dns_records/' + encodeURIComponent(id), 'DELETE');
        remember('dns', host, () => api(zone.path + '/dns_records', 'POST', { type, name: host, content, proxied, ttl }));
      }
      if (!bound) {
        await r2(domains, 'POST', { domain: host, zoneId: zone.id, enabled: true, minTLS: '1.2' });
        remember('r2', host, () => r2(domains + '/' + host, 'DELETE'));
      }
    }
    for (const zone of zones.values()) {
      if (!zone.snapshot) continue;
      result.wafBackups.push(await backupRules(env.DB, options.actor || 'admin',
        rollback ? 'static_visitor_rollback' : 'static_visitor_provision',
        { zoneId: zone.id, zoneName: zone.name }, zone.snapshot));
    }
    for (const { path, phase, before, rules } of plans) {
      if (JSON.stringify(before) !== JSON.stringify(await readRules(api, path, phase))) fail('changed');
      // 超时也可能已经生效，先登记核对动作，再发送整表更新。
      remember('rules', path, async () => {
        const read = async () => JSON.stringify((await readRules(api, path, phase)).map(writableRule));
        const current = await read();
        const prior = before.map(writableRule);
        if (current === JSON.stringify(prior)) return;
        if (current !== JSON.stringify(rules)) fail('changed');
        await api(path, 'PUT', { rules: prior });
        if (await read() !== JSON.stringify(prior)) fail('restore_unverified');
      });
      await api(path, 'PUT', { rules });
    }
    if (rollback && options.restoreWorkerMode) {
      for (const zone of zones.values()) {
        for (const host of zone.hosts) {
          const original = handoff.find(d => d.hostname === host && d.zone_id === zone.id)
            || { hostname: host, service, environment: 'production', zone_id: zone.id };
          if (workers.some(d => d.hostname === host)) continue;
          if (workerDomainsReadable) {
            try {
              const created = await api(workerPath, 'PUT', original);
              trackCreated(host)('worker', workerPath, created);
              continue;
            }
            catch (e) { if (e.error !== 'permission_denied') throw e; }
          }
          await provisionSingleHost(api, zone.path, zone.name, host, original.service, { allowApex: true, onCreated: trackCreated(host) });
        }
      }
    }
    patch.static_visitor_handoff_meta = rollback ? '' : JSON.stringify(handoff);
    await saveSiteOptions(env.DB, patch, { currentHost: options.currentHost, binding: {
      ...previous,
      bucket: result.bucket,
      jurisdiction: result.jurisdiction,
      publishedHosts: rollback ? [] : policy.hosts,
    } });
  } catch (error) {
    const recoveryFailures = [];
    for (const { resource, target, restore } of undo.reverse()) {
      try { await restore(); }
      catch (e) { recoveryFailures.push({ resource, target, error: e.code || e.error || 'restore_failed' }); }
    }
    error.details = { ...error.details, warnings, wafBackups: result.wafBackups,
      recoveryIncomplete: recoveryFailures.length > 0, recoveryFailures };
    throw error;
  }
  return result;
}
export function provisionStaticVisitorR2(env, sys, options = {}, fetcher = fetch) {
  return orchestrate(env, sys, options, false, fetcher);
}
export function rollbackStaticVisitorR2(
  env,
  sys,
  { currentHost, actor, restoreWorkerMode = false, dryRun = false } = {},
  fetcher = fetch,
) {
  return orchestrate(env, sys, { currentHost, actor, restoreWorkerMode, dryRun }, true, fetcher);
}
