// 游客专用域（visitor_only_hosts）共享策略、三域互斥校验与路由白名单模块
// 零外部依赖，可供 Worker 路由层、settings 校验、Cloudflare Edge WAF 与前端共用。

export const VISITOR_ONLY_HOSTS_MAX = 10;

const FQDN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FQDN_TLD_RE = /\.[a-z][a-z0-9-]*$/;

export const VISITOR_ALLOWED_EXACT_PATHS = Object.freeze([
  '/',
  '/favicon.ico',
  '/manifest.json',
  '/api/config',
  '/theme',
  '/api/server',
  '/api/servers',
  '/api/ws',
  '/api/history/all', '/api/history/archive'
]);

const VISITOR_ALLOWED_EXACT_SET = new Set(VISITOR_ALLOWED_EXACT_PATHS);

export const VISITOR_STATIC_PREFIXES = Object.freeze(['/static/', '/flags/', '/os-icons/']);

export const VISITOR_ALLOWED_PATH_PREFIXES = Object.freeze([
  ...VISITOR_STATIC_PREFIXES,
  '/assets/'
]);

export function normalizeFqdnHost(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!value || value.length > 253) return '';
  if (value === 'localhost') return '';
  if (value.includes('://') || value.includes('/') || value.includes(':') || value.includes('*') || /\s/.test(value)) {
    return '';
  }
  if (!FQDN_TLD_RE.test(value)) return '';
  const labels = value.split('.');
  if (labels.length < 2) return '';
  if (labels.some(label => !FQDN_LABEL_RE.test(label))) return '';
  return value;
}

/**
 * 规范化游客专用域输入，返回结构化结果。
 * 接受逗号分隔字符串或字符串数组；空输入返回 value: ''。
 */
export function normalizeVisitorOnlyHosts(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: '', hosts: [] };
  }

  let rawItems;
  if (Array.isArray(raw)) {
    rawItems = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: '', hosts: [] };
    rawItems = trimmed.split(',');
  } else {
    return {
      ok: false,
      status: 422,
      code: 'invalid_visitor_only_host',
      message: '游客专用域须为逗号分隔的合法纯域名（FQDN）'
    };
  }

  const hosts = [];
  const seen = new Set();

  for (const item of rawItems) {
    if (typeof item !== 'string') {
      return {
        ok: false,
        status: 422,
        code: 'invalid_visitor_only_host',
        message: '游客专用域包含非法条目，请输入纯域名（不含协议、端口、路径或通配符）'
      };
    }
    const piece = item.trim();
    if (!piece) {
      return {
        ok: false,
        status: 422,
        code: 'invalid_visitor_only_host',
        message: '游客专用域包含空分段，请移除多余逗号'
      };
    }
    const clean = normalizeFqdnHost(piece);
    if (!clean) {
      return {
        ok: false,
        status: 422,
        code: 'invalid_visitor_only_host',
        message: `游客专用域 "${piece}" 无效，请输入合法 FQDN（不含协议、端口、路径、通配符、IP 或 localhost）`
      };
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      hosts.push(clean);
    }
  }

  if (hosts.length > VISITOR_ONLY_HOSTS_MAX) {
    return {
      ok: false,
      status: 422,
      code: 'invalid_visitor_only_host',
      message: `游客专用域最多支持 ${VISITOR_ONLY_HOSTS_MAX} 个域名`
    };
  }

  return {
    ok: true,
    value: hosts.join(','),
    hosts
  };
}

/**
 * 运行期安全解析（绝不抛异常），用于路由分发与 WAF 规则生成。
 */
export function parseVisitorOnlyHosts(raw) {
  const res = normalizeVisitorOnlyHosts(raw);
  return res.ok ? res.hosts : [];
}

function parseHostListLoose(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const clean = normalizeFqdnHost(String(item || ''));
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * 游客专用域全量安全与三域互斥校验（HTTP 422 拦截）：
 * 1. 格式校验 -> invalid_visitor_only_host
 * 2. Tier 0 防自锁死（不可包含当前管理员请求 Host）-> visitor_host_self_lockout
 * 3. 三域互斥（不可与 agent_report_host 或 cf_waf_panel_hosts 重合）-> visitor_host_conflict
 * 4. 公开访问前置冲突（非空时禁止 is_public === 'false'）-> visitor_host_requires_public
 */
export function validateVisitorHostPolicy({
  visitorHostsRaw = '',
  currentHost = '',
  agentReportHost = '',
  wafPanelHostsRaw = '',
  isPublic = 'true'
} = {}) {
  const parsed = normalizeVisitorOnlyHosts(visitorHostsRaw);
  if (!parsed.ok) return parsed;

  const { value, hosts } = parsed;
  if (hosts.length === 0) {
    return { ok: true, value: '', hosts: [] };
  }

  const normalizedCurrent = String(currentHost || '').trim().toLowerCase().replace(/\.$/, '');
  if (normalizedCurrent && hosts.includes(normalizedCurrent)) {
    return {
      ok: false,
      status: 422,
      code: 'visitor_host_self_lockout',
      message: `游客专用域不能包含当前管理面板域名（${normalizedCurrent}），否则会导致管理员无法访问后台`
    };
  }

  const normalizedReport = parseHostListLoose(agentReportHost).find(h => hosts.includes(h));
  if (normalizedReport && hosts.includes(normalizedReport)) {
    return {
      ok: false,
      status: 422,
      code: 'visitor_host_conflict',
      message: `游客专用域不能与独立探针上报域（${normalizedReport}）重合`
    };
  }

  const wafPanels = parseHostListLoose(wafPanelHostsRaw);
  const conflictedPanel = hosts.find(h => wafPanels.includes(h));
  if (conflictedPanel) {
    return {
      ok: false,
      status: 422,
      code: 'visitor_host_conflict',
      message: `游客专用域不能与 Edge WAF 面板域名（${conflictedPanel}）重合`
    };
  }

  const publicEnabled = isPublic === true || String(isPublic ?? 'true').trim().toLowerCase() === 'true';
  if (!publicEnabled) {
    return {
      ok: false,
      status: 422,
      code: 'visitor_host_requires_public',
      message: '游客专用域禁止登录，关闭公开访问将导致游客域完全不可用；请先清空游客专用域或保持开启公开访问'
    };
  }

  return { ok: true, value, hosts };
}

/**
 * 检查请求主机名是否命中已配置的游客专用域。
 */
export function isVisitorOnlyHost(reqHostname, policy) {
  const host = String(reqHostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host || policy?.visitor_host_mode === 'follow_admin') return false;
  const list = Array.isArray(policy)
    ? policy
    : parseVisitorOnlyHosts(policy?.visitor_only_hosts ?? policy);
  return list.includes(host);
}

/**
 * 判断请求是否属于游客专用域严格放行白名单。
 * 仅允许 GET（及静态资源/首页的 HEAD）访问指定公开只读路径；
 * 严禁放行 /admin*、/admin/assets/*、/api/v1*、/mcp*、/oauth*、/.well-known/*、
 * /__do/health、/install-agent*、/api/theme_options、/updateDatabase、/clearHistory、/update 及隐藏上报路径。
 */
export function isVisitorAllowedRequest(method, pathname) {
  const upper = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');
  if (upper !== 'GET' && upper !== 'HEAD') {
    return false;
  }
  // 仅静态资源与首页允许 HEAD，动态 API 严格仅 GET
  if (upper === 'HEAD') {
    if (path === '/' || path === '/favicon.ico' || path === '/manifest.json') return true;
    return VISITOR_ALLOWED_PATH_PREFIXES.some(prefix => path.startsWith(prefix));
  }
  if (VISITOR_ALLOWED_EXACT_SET.has(path)) return true;
  if (path.startsWith('/admin/')) return false;
  return VISITOR_ALLOWED_PATH_PREFIXES.some(prefix => path.startsWith(prefix));
}
