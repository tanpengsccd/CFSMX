import {
  client, inZone, defaultWorkerService,
  readRules,
  resolveZoneByHostname,
  writableRule,
  provisionSingleHost,
} from './cfEdgeProtection.js';
import { backupRules, planCustom } from './wafBackup.js';
import { staticRules, visitorRule, VISITOR_WAF_RULE_REF } from './cfEdgeRules.js';
import { bucketPath, r2Headers, upstreamError } from './staticPublisher.js';
import { validateVisitorHostPolicy } from '../shared/visitorHost.js';
import { STATIC_VISITOR_DEFAULTS, fail, validateStaticPatch, r2Disabled } from '../shared/staticVisitor.js';
import { saveSiteOptions } from '../utils/settings.js';
import { readStaticStatus, staticStatusStatement } from './staticSnapshot.js';

async function orchestrate(env, settings, options, rollback, fetcher) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  if (!rollback && sys.visitor_host_mode === 'follow_admin') fail('dedicated_visitor_required');
  const previous = await readStaticStatus(env.DB);
  const patch = {
    static_visitor_r2_bucket: rollback && previous.bucket ? previous.bucket : options.bucket ?? sys.static_visitor_r2_bucket,
    static_visitor_edge_ttl_sec: options.edgeTtlSec ?? sys.static_visitor_edge_ttl_sec,
    static_visitor_enabled: rollback ? 'false' : 'true',
    static_visitor_mode: rollback ? 'worker' : 'static',
  };
  const policy = validateVisitorHostPolicy({
    visitorHostsRaw: rollback && previous.publishedHosts.length ? previous.publishedHosts : options.hosts ?? sys.visitor_only_hosts,
    currentHost: options.currentHost,
    agentReportHost: sys.agent_report_hosts || sys.agent_report_host,
    wafPanelHostsRaw: sys.cf_waf_panel_hosts,
    isPublic: sys.is_public,
  });
  if (!policy.ok) fail(policy.code, policy.message);
  if (!policy.hosts.length) fail('no_visitor_hosts');
  if (
    previous.publishedHosts?.length &&
    (previous.bucket !== patch.static_visitor_r2_bucket ||
      previous.publishedHosts.some((h) => !policy.hosts.includes(h)))
  )
    fail('rollback_required');
  patch.visitor_only_hosts = policy.value;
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
  let cache, handoff = [];
  try { cache = JSON.parse(sys.cf_token_check_cache); } catch {}
  if (sys.static_visitor_handoff_meta) handoff = JSON.parse(sys.static_visitor_handoff_meta);
  const service = panels.map(h => workers.find(d => d.hostname === h)?.service).find(Boolean)
    || (cache?.accountId === account && cache.discoveredWorkerService) || defaultWorkerService;
  const zones = new Map(),
    steps = [],
    plans = [];
  for (const host of policy.hosts) {
    let zone = [...zones.values()].find((z) => inZone(host, z.name));
    if (!zone) {
      const resolved = await resolveZoneByHostname(api, host, account);
      zone = zones.get(resolved.id) || { ...resolved, hosts: [], path: '/zones/' + resolved.id };
      zones.set(zone.id, zone);
    }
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
      staticRules(zone.hosts, +patch.static_visitor_edge_ttl_sec),
    )) {
      const path = zone.path + '/rulesets/phases/' + phase + '/entrypoint';
      const before = await readRules(api, path, phase);
      // 旧游客白名单会拦截快照，仅迁移本项目的游客规则。
      const kept = before.filter(
        (r) =>
          !r.ref?.startsWith('cfsmx_static_') &&
          !((!rollback || options.restoreWorkerMode) && r.ref === VISITOR_WAF_RULE_REF),
      );
      let add = rollback
        ? options.restoreWorkerMode && phase === 'http_request_firewall_custom'
          ? [visitorRule(zone.hosts, sys)]
          : []
        : rules;
      if (!add.length && kept.length === before.length) continue;
      if (phase === 'http_request_firewall_custom') {
        const summary = { zoneName: zone.name };
        add = planCustom(summary, kept, add, zone.hosts, false);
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
    hosts: policy.hosts,
    bucket: patch.static_visitor_r2_bucket,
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
  try {
    if (rollback) {
      for (const zone of zones.values()) {
        for (const host of zone.hosts) {
          const removed = await r2(domains + '/' + host, 'DELETE');
          if (removed !== null)
            undo.push(() => r2(domains, 'POST', { domain: host, zoneId: zone.id, enabled: true, minTLS: '1.2' }));
        }
      }
    }
    for (const { zone, host, worker, bound, dns, matching } of steps) {
      if (worker) {
        const original = { hostname: host, service, environment: worker.environment || 'production', zone_id: zone.id };
        await api(workerPath + '/' + encodeURIComponent(worker.id), 'DELETE');
        undo.push(() => api(workerPath, 'PUT', original));
        handoff = [...handoff.filter(d => d.hostname !== host), original];
      }
      for (const { id, pattern, script } of matching) {
        await api(zone.path + '/workers/routes/' + encodeURIComponent(id), 'DELETE');
        undo.push(() => api(zone.path + '/workers/routes', 'POST', { pattern, script }));
      }
      for (const { id, type, content, proxied, ttl } of dns) {
        await api(zone.path + '/dns_records/' + encodeURIComponent(id), 'DELETE');
        undo.push(() => api(zone.path + '/dns_records', 'POST', { type, name: host, content, proxied, ttl }));
      }
      if (!bound) {
        await r2(domains, 'POST', { domain: host, zoneId: zone.id, enabled: true, minTLS: '1.2' });
        undo.push(() => r2(domains + '/' + host, 'DELETE'));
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
      await api(path, 'PUT', { rules });
      undo.push(async () => {
        const current = await readRules(api, path, phase);
        if (JSON.stringify(current.map(writableRule)) === JSON.stringify(rules))
          await api(path, 'PUT', { rules: before.map(writableRule) });
      });
    }
    if (rollback && options.restoreWorkerMode) {
      for (const zone of zones.values()) {
        for (const host of zone.hosts) {
          const original = handoff.find(d => d.hostname === host && d.zone_id === zone.id)
            || { hostname: host, service, environment: 'production', zone_id: zone.id };
          if (workerDomainsReadable) {
            try { await api(workerPath, 'PUT', original); continue; }
            catch (e) { if (e.error !== 'permission_denied') throw e; }
          }
          await provisionSingleHost(api, zone.path, zone.name, host, original.service, { allowApex: true });
        }
      }
    }
    patch.static_visitor_handoff_meta = rollback ? '' : JSON.stringify(handoff);
    await saveSiteOptions(env.DB, patch, [staticStatusStatement(env.DB, {
      ...previous,
      bucket: result.bucket,
      publishedHosts: rollback ? [] : policy.hosts,
    })]);
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { await restore(); }
      catch { error.details = { ...error.details, recoveryIncomplete: true }; }
    }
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
  { currentHost, actor, restoreWorkerMode = false } = {},
  fetcher = fetch,
) {
  return orchestrate(env, sys, { currentHost, actor, restoreWorkerMode }, true, fetcher);
}
