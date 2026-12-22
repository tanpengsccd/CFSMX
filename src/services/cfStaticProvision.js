import {
  client,
  readRules,
  resolveZoneByHostname,
  writableRule,
  provisionSingleHost,
} from './cfEdgeProtection.js';
import { staticRules, visitorRule, VISITOR_WAF_RULE_REF } from './cfEdgeRules.js';
import { bucketPath, r2Headers, upstreamError } from './staticPublisher.js';
import { validateVisitorHostPolicy } from '../shared/visitorHost.js';
import { STATIC_VISITOR_DEFAULTS, fail, validateStaticPatch, r2Disabled } from '../shared/staticVisitor.js';
import { saveSiteOptions } from '../utils/settings.js';
import { readStaticStatus, saveStaticStatus } from './staticSnapshot.js';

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
  const zones = new Map(),
    steps = [],
    plans = [];
  for (const host of policy.hosts) {
    let zone = [...zones.values()].find((z) => z.name === host);
    if (!zone) {
      const resolved = await resolveZoneByHostname(api, host);
      zone = zones.get(resolved.id) || { ...resolved, hosts: [], path: '/zones/' + resolved.id };
      zones.set(zone.id, zone);
    }
    zone.hosts.push(host);
    if (rollback) continue;
    const bound = exists && (await r2(domains + '/' + host));
    if (bound?.enabled === false) fail('domain_disabled');
    const routes = (zone.routes ??= await api(zone.path + '/workers/routes'));
    if (!Array.isArray(routes)) fail('invalid_response');
    const matching = routes.filter((r) => {
      const pattern = r.pattern.toLowerCase().replace(/^https?:\/\//, '');
      const name = pattern.split('/')[0];
      return name === host || (name.startsWith('*') && host.endsWith(name.slice(1)));
    });
    if (matching.some((r) => r.pattern !== host + '/*' || r.script !== 'cf-server-monitor' || !r.id))
      fail('route_conflict');
    const records = bound ? [] : await api(zone.path + '/dns_records?name=' + host);
    if (!Array.isArray(records)) fail('invalid_response');
    const dns = records.filter((r) => ['A', 'AAAA', 'CNAME'].includes(r.type));
    if (
      dns.some(
        (r) => !r.id || (r.name && r.name !== host) || r.type !== 'AAAA' || !/^0?100::$/.test(r.content),
      )
    )
      fail('dns_conflict');
    steps.push({ zone, host, bound: !!bound, dns, matching });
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
      const add = rollback
        ? options.restoreWorkerMode && phase === 'http_request_firewall_custom'
          ? [visitorRule(zone.hosts, sys)]
          : []
        : rules;
      if (add.length || kept.length !== before.length)
        plans.push({ path, phase, before, rules: [...kept.map(writableRule), ...add.map(writableRule)] });
    }
  }
  const result = {
    hosts: policy.hosts,
    bucket: patch.static_visitor_r2_bucket,
    createBucket: !exists,
    zones: [...zones.values()].map((z) => ({ name: z.name, hosts: z.hosts })),
    changes: steps.map(({ host, bound, dns, matching }) => ({
      host,
      bound,
      deleteDns: dns.length,
      deleteRoutes: matching.length,
    })),
  };
  if (options.dryRun === true) return { ...result, dryRun: true };
  if (!exists) await r2(root.slice(0, root.lastIndexOf('/')), 'POST', { name: result.bucket });
  if (rollback) for (const host of policy.hosts) await r2(domains + '/' + host, 'DELETE');
  for (const { path, phase, before, rules } of plans) {
    if (JSON.stringify(before) !== JSON.stringify(await readRules(api, path, phase))) fail('changed');
    await api(path, 'PUT', { rules });
  }
  for (const { zone, host, bound, dns, matching } of steps) {
    for (const route of matching)
      await api(zone.path + '/workers/routes/' + encodeURIComponent(route.id), 'DELETE');
    for (const row of dns) await api(zone.path + '/dns_records/' + encodeURIComponent(row.id), 'DELETE');
    if (!bound) await r2(domains, 'POST', { domain: host, zoneId: zone.id, enabled: true, minTLS: '1.2' });
  }
  if (rollback && options.restoreWorkerMode)
    for (const zone of zones.values())
      for (const host of zone.hosts)
        await provisionSingleHost(api, zone.path, zone.name, host, 'cf-server-monitor', { allowApex: true });
  await saveSiteOptions(env.DB, patch);
  await saveStaticStatus(env.DB, {
    ...previous,
    bucket: result.bucket,
    publishedHosts: rollback ? [] : policy.hosts,
  });
  return result;
}
export function provisionStaticVisitorR2(env, sys, options = {}, fetcher = fetch) {
  return orchestrate(env, sys, options, false, fetcher);
}
export function rollbackStaticVisitorR2(
  env,
  sys,
  { currentHost, restoreWorkerMode = false } = {},
  fetcher = fetch,
) {
  return orchestrate(env, sys, { currentHost, restoreWorkerMode }, true, fetcher);
}
