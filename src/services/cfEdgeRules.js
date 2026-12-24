import { hostname, normalizeSecuritySettings, SECURITY_DEFAULTS } from '../shared/securitySettings.js';
import { normalizeReportSettings } from '../shared/agentReport.js';
import { parseVisitorOnlyHosts, VISITOR_ALLOWED_EXACT_PATHS, VISITOR_ALLOWED_PATH_PREFIXES } from '../shared/visitorHost.js';

const quote = JSON.stringify;
const set = values => '{' + values.map(value => quote(value)).join(' ') + '}';
const hosts = names => '(http.host in ' + set(names) + ')';
const path = 'http.request.uri.path';
const exact = values => path + ' in ' + set(values);
const prefix = value => 'starts_with(' + path + ', ' + quote(value) + ')';

export const VISITOR_WAF_RULE_REF = 'cfsmx_visitor_path_allowlist';

const VISITOR_EDGE_PREFIXES = [...VISITOR_ALLOWED_PATH_PREFIXES, '/cdn-cgi/'];

const inZone = (name, zone) => name === zone || name.endsWith('.' + zone);

// Accept only a positive host predicate AND a single balanced group. Quoted
// parentheses (e.g. in a UA) cannot terminate the group or introduce a root OR.
export function assertStrictlyHostScoped(rule, allowedHosts) {
  const expression = rule?.expression || '';
  const match = /^\(http\.host (?:in \{("[a-z0-9.-]+"(?: "[a-z0-9.-]+")*)\}|eq ("[a-z0-9.-]+"))\) and (\(.+\))$/.exec(expression);
  const allowed = new Set(allowedHosts);
  const reject = () => { throw new Error('规则缺少严格的顶层域名限制'); };
  if (!match || /[\r\n]/.test(expression)) reject();
  for (const item of (match[1] || match[2]).split(' ')) {
    const name = JSON.parse(item);
    if (hostname(name) !== name || !allowed.has(name)) reject();
  }
  let depth = 0;
  let quoted = false;
  const body = match[3];
  for (let i = 0; i < body.length; i++) {
    if (quoted && body[i] === '\\') i++;
    else if (body[i] === '"') quoted = !quoted;
    else if (!quoted && body[i] === '(') depth++;
    else if (!quoted && body[i] === ')' && --depth <= 0 && i < body.length - 1) reject();
  }
  if (quoted || depth) reject();
  return true;
}

function makeScopedRule(ref, scope, body) {
  const rule = { ref, description: ref, action: 'block', enabled: true, expression: hosts(scope) + ' and (' + body + ')' };
  assertStrictlyHostScoped(rule, scope);
  if (rule.expression.length > 4096 && ref.startsWith('cfsmx_static_')) throw new Error('规则过长，请减少域名数量');
  const side = ref.startsWith('cfsmx_static_') ? 'static' : ref.includes('visitor') ? 'visitor' :
    ref.includes('ingest') ? 'agent' : 'admin';
  return { ...rule, side, charCount: rule.expression.length, maxChars: 4096 };
}

function dangerousPathPredicates() {
  return [
    exact(['/__do/health', '/clearHistory', '/updateDatabase']),
    '(' + path + ' eq "/api/ws" and not any(lower(http.request.headers["upgrade"][*])[*] eq "websocket"))',
    ...['..', '.env', '.git', '.php', '.map'].map(part => 'lower(' + path + ') contains ' + quote(part))
  ];
}

function visitorAllowlistBody() {
  return 'not (' + [exact(VISITOR_ALLOWED_EXACT_PATHS), ...VISITOR_EDGE_PREFIXES.map(prefix)].join(' or ') + ')';
}

export function edgeHosts(settings, panel) {
  const panels = settings.cf_waf_panel_hosts
    ? [...new Set(settings.cf_waf_panel_hosts.split(',').map(hostname))] : [hostname(panel)];
  const ingests = settings.agent_host_mode === 'follow_admin' ? [] :
    (settings.agent_report_hosts || settings.agent_report_host || '').split(',').filter(Boolean).map(hostname);
  const ingest = ingests[0];
  const currentPanel = String(panel || '').trim().toLowerCase().replace(/\.$/, '');
  if (ingests.some(h => panels.includes(h) || h === currentPanel)) throw new Error('上报域不能与面板域相同');
  const visitors = settings.visitor_host_mode === 'follow_admin' ? [] : parseVisitorOnlyHosts(settings.visitor_only_hosts);
  if (visitors.some(v => panels.includes(v) || v === currentPanel || ingests.includes(v))) {
    throw new Error('游客专用域不能与面板域或上报域重合');
  }
  return { panels, ingest, ingests, visitors, allowed: [...panels, ...ingests] };
}

/**
 * 为独立 Zone 下的游客专用域生成严格收紧的边缘 WAF 规则（与管理面板域完全分离）：
 * - cfsmx_block_dangerous_and_invalid_ws：拦无效非 WS /api/ws 与探测路径
 * - cfsmx_visitor_path_allowlist：边缘仅放行访客只读路径，拦截 /admin*、/api/v1*、/mcp*、/oauth*、/install-agent*、/update*
 * - cfsmx_edge_rate_limit：仅对游客专用域限流，不影响同 Zone 其他无关域名
 */
export function generateVisitorEdgeRules(visitorHosts, settings, zoneName) {
  const cfg = { ...SECURITY_DEFAULTS, ...normalizeSecuritySettings(settings) };
  const scopedVisitors = [...new Set((Array.isArray(visitorHosts) ? visitorHosts : []).map(hostname))];
  if (settings.static_visitor_mode === 'static') return { custom: [visitorRule(scopedVisitors, settings)], rate: [] };
  if (cfg.visitor_waf_enabled === 'false' || scopedVisitors.length === 0) return { custom: [], rate: [] };

  const custom = [
    makeScopedRule('cfsmx_block_dangerous_and_invalid_ws', scopedVisitors, dangerousPathPredicates().join(' or ')),
    visitorRule(scopedVisitors, settings)
  ];

  const rate = [];
  if (cfg.cf_waf_rate_limit_enabled === 'true') {
    const rule = makeScopedRule('cfsmx_edge_rate_limit', scopedVisitors,
      'not (' + prefix('/cdn-cgi/') + ') and (cf.worker.upstream_zone eq "" or cf.worker.upstream_zone ne ' + quote(hostname(zoneName)) + ')');
    rule.ratelimit = {
      characteristics: ['cf.colo.id', 'ip.src'],
      period: 10,
      requests_per_period: +cfg.cf_waf_rate_limit_10s,
      mitigation_timeout: 10
    };
    rate.push(rule);
  }
  for (const rule of [...custom, ...rate]) rule.side = 'visitor';
  return { custom, rate };
}

export function generateEdgeRules(settings, panel, zoneName, { visitorHosts = null } = {}) {
  const cfg = {
    ...SECURITY_DEFAULTS,
    ...normalizeSecuritySettings(settings),
    ...normalizeReportSettings(settings),
    visitor_only_hosts: settings?.visitor_only_hosts || ''
  };
  const { panels, ingest, ingests, visitors, allowed } = edgeHosts(settings, panel);
  const admin = cfg.admin_waf_enabled === 'true' ? panels : [];
  const agents = cfg.agent_waf_enabled === 'true' ? ingests : [];
  const normZone = zoneName ? hostname(zoneName) : '';
  const sameZoneVisitors = visitorHosts !== null
    ? [...new Set(visitorHosts.map(hostname))]
    : (normZone ? visitors.filter(v => inZone(v, normZone)) : visitors);

  const isStatic = settings.static_visitor_mode === 'static';
  const ssr = !isStatic && cfg.visitor_waf_enabled === 'true' ? sameZoneVisitors : [];
  const customScopeAll = [...admin, ...agents, ...ssr];
  const custom = [];
  if (customScopeAll.length) custom.push(makeScopedRule('cfsmx_block_dangerous_and_invalid_ws', customScopeAll, dangerousPathPredicates().join(' or ')));

  if (custom.length && !admin.length) custom[0].side = ssr.length ? 'visitor' : 'agent';
  const dynamic = cfg.agent_report_path;
  const allPaths = dynamic ? ['/update', dynamic] : ['/update'];
  const paths = dynamic && cfg.agent_allow_legacy_update === 'false' ? [dynamic] : allPaths;
  const sealed = ingest && cfg.agent_report_host_only === 'true';
  const ua = settings.ua ? ' and (http.user_agent eq ' + quote(settings.ua) + ')' : '';
  const valid = '(' + exact(paths) + ua + ')';
  const deny = ['(' + hosts(panels) + ' and ' + exact(allPaths) + (sealed ? '' : ' and not ' + valid) + ')'];
  // Dedicated ingress is always closed to web traffic at the edge, even during
  // a migration with the Worker-side block disabled (warn in preview).
  if (ingest) deny.push('(' + hosts(ingests) + ' and not ' + valid + ')');
  if (cfg.agent_waf_enabled === 'true') custom.push(makeScopedRule('cfsmx_ingest_guard', allowed, deny.join(' or ')));

  const routes = ['/', '/admin', '/admin/', '/favicon.ico', '/robots.txt', '/manifest.json', '/manifest.webmanifest',
    '/apple-touch-icon.png', '/sw.js', '/theme', '/admin/api', '/mcp', '/install-agent.sh', '/install-agent.ps1',
    '/install.sh', ...(sealed ? [] : paths)];
  const prefixes = ['/api/', '/assets/', '/admin/assets/', '/static/', '/flags/', '/os-icons/', '/images/',
    '/fonts/', '/oauth/', '/.well-known/oauth-', '/.well-known/openid-', '/mcp/', '/cdn-cgi/'];
  if (admin.length) custom.push(makeScopedRule('cfsmx_path_allowlist', panels, 'not (' + [exact(routes), ...prefixes.map(prefix)].join(' or ') + ')'));

  if (sameZoneVisitors.length && (isStatic || ssr.length)) {
    custom.push(visitorRule(sameZoneVisitors, settings));
  }

  const rateScope = [...admin, ...ssr];
  const rate = [];
  if (rateScope.length && cfg.cf_waf_rate_limit_enabled === 'true') {
    const rule = makeScopedRule('cfsmx_edge_rate_limit', rateScope,
      'not (' + exact(allPaths) + ' or ' + prefix('/cdn-cgi/') + ') and (cf.worker.upstream_zone eq "" or cf.worker.upstream_zone ne ' + quote(hostname(zoneName)) + ')');
    if (!admin.length) rule.side = 'visitor';
    rule.ratelimit = { characteristics: ['cf.colo.id', 'ip.src'], period: 10,
      requests_per_period: +cfg.cf_waf_rate_limit_10s, mitigation_timeout: 10 };
    rate.push(rule);
  }
  return { custom, rate };
}

const assetPrefixes = ['/static/', '/flags/', '/os-icons/', '/files/', '/mikus/'];
export function visitorRule(scope, settings) {
  if (settings.static_visitor_mode !== 'static')
    return makeScopedRule(VISITOR_WAF_RULE_REF, scope, visitorAllowlistBody());
  const allow = [
    exact(['/', '/index.html', '/favicon.ico', '/favicon.png', '/manifest.json']),
    ...['/snapshot/', ...assetPrefixes, '/cdn-cgi/'].map(prefix),
  ];
  return makeScopedRule('cfsmx_static_visitor_path_allowlist', scope, 'not (' + allow.join(' or ') + ')');
}
export function staticRules(scope, ttl) {
  const cache = (name, body, edge, browser) => ({
    ...makeScopedRule('cfsmx_static_cache_' + name, scope, body),
    action: 'set_cache_settings',
    action_parameters: {
      cache: true,
      edge_ttl: { mode: 'override_origin', default: edge },
      browser_ttl: { mode: 'override_origin', default: browser },
    },
  });
  return {
    http_request_transform: [
      {
        ...makeScopedRule('cfsmx_static_root_rewrite', scope, path + ' eq "/"'),
        action: 'rewrite',
        action_parameters: { uri: { path: { value: '/index.html' } } },
      },
    ],
    http_request_cache_settings: [
      cache('snapshots', prefix('/snapshot/'), ttl, Math.min(ttl, 15)),
      cache('index', path + ' eq "/" or ' + path + ' eq "/index.html"', 60, 30),
      cache('assets', assetPrefixes.map(prefix).join(' or '), 86400, 86400),
    ],
    http_request_firewall_custom: [visitorRule(scope, { static_visitor_mode: 'static' })],
  };
}
