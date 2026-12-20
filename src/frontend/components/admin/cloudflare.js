// 顺序和键名与 cf_token_check 契约一致。一个功能可依赖多项权限。
export const permissions = {
  zones: 'zone:read',
  analytics: 'account_analytics:read',
  dns: 'dns:edit',
  turnstile: 'turnstile:edit',
  waf: 'zone_waf:edit',
  workers_routes: 'workers_routes:edit'
}
export const consoleGroups = {
  zones: ['Zone', 'Zone', 'Read'],
  analytics: ['Account', 'Account Analytics', 'Read'],
  dns: ['Zone', 'DNS', 'Edit'],
  turnstile: ['Account', 'Turnstile', 'Edit'],
  waf: ['Zone', 'Zone WAF', 'Edit'],
  workers_routes: ['Zone', 'Workers Routes', 'Edit']
}
export const features = Object.keys(permissions)
export const requirements = {
  analytics: ['account', 'analytics'],
  dns: ['zones', 'dns'],
  turnstile: ['account', 'turnstile'],
  waf: ['zones', 'waf'],
  workers_routes: ['dns', 'workers_routes', 'host']
}

export function templateKeys({ features: selected, permissions: extra } = {}) {
  const wanted = new Set([permissions.zones])
  for (const name of selected ?? (extra ? [] : features)) {
    const key = ({ ddns: 'dns', routes: 'workers_routes', quota: 'analytics' })[name] || name
    if (key === 'workers_routes') wanted.add(permissions.dns)
    wanted.add(permissions[key])
  }
  for (const item of extra || []) wanted.add(typeof item === 'string' ? item : item.key + ':' + item.type)
  return Object.values(permissions).filter(key => wanted.has(key))
}

export function upgradeFeatures(report, target) {
  const requested = requirements[target] || []
  return features.filter(key => key === 'zones' || requested.includes(key) ||
    report?.capabilities?.[key]?.status === 'ok' || report?.missingKeys?.includes(permissions[key]) || report?.capabilities?.[key]?.status === 'denied')
}

export function permissionMatrix(report, { token, accountId, host, keys, manual }, t) {
  const account = /^[a-f0-9]{32}$/i.test(accountId) && report?.accountIdConfigured !== false
  const status = { account: account ? 'ok' : 'missing_account_id', host: host ? 'ok' : 'missing_host' }
  const caps = report?.success && report.tokenConfigured !== false ? report.capabilities : null
  for (const key of features) {
    status[key] = !token || report?.tokenConfigured === false ? 'missing_token'
      : !account && ['analytics', 'turnstile'].includes(key) ? 'missing_account_id'
        : caps?.[key]?.status || 'unchecked'
  }
  const chip = key => {
    const state = status[key]
    return {
      label: t('dep_' + key), ok: state === 'ok',
      tone: ['denied', 'invalid_zone', 'error'].includes(state) ? 'error' : 'warning'
    }
  }
  const matrix = features.map(key => ({
    ...chip(key), label: t('cap_' + key) + ' · ' + t('status_' + status[key])
  }))
  const gates = {}
  for (const [name, deps] of Object.entries(requirements)) {
    const missing = deps.filter(key => status[key] !== 'ok')
    const denied = missing.some(key => status[key] === 'denied' ||
      (status[key] === 'blocked_by_zone' && status.zones === 'denied'))
    const reason = missing.map(key => t('dep_' + key) + ' · ' + t('status_' + status[key])).join(' / ')
    const depChips = deps.map(chip)
    if (name === 'turnstile' && keys) depChips.push({ label: t('manualKeys'), ok: true })
    const bypass = name === 'turnstile' && (keys || manual)
    const invalidZone = status.zones === 'invalid_zone' && (deps.includes('zones') || deps.includes('dns'))
    const action = denied ? 'upgrade' : !token ? 'token'
      : missing.includes('account') ? 'account' : invalidZone ? 'zone'
        : missing.length === 1 && missing[0] === 'host' ? 'host' : 'check'
    gates[name] = { locked: !bypass && !!missing.length, lockReason: reason, depChips, action, ready: !missing.length }
  }
  return { gates, matrix }
}

export function hasSplitCredentials(saved) {
  return Boolean(saved.cf_dns_token || saved.cf_waf_token || saved.cf_waf_zone_id ||
    [saved.cf_dns_reuse_cf_token, saved.cf_waf_reuse_cf_token].some(value => String(value) === 'false'))
}

// 只在凭据变更、显式迁移或启用 DDNS 时对齐，普通局部保存保留原值。
export function unifyCredentials(patch, { legacy, cleanup, hasToken }) {
  const changed = ['cloudflare_account_id', 'cf_dns_zone_id', 'cf_waf_panel_hosts',
    'cf_waf_rate_limit_enabled', 'cf_waf_rate_limit_10s'].some(key => key in patch)
  if ('cloudflare_token' in patch || hasToken && (cleanup || patch.cf_dns_enabled === 'true' || legacy && changed)) {
    Object.assign(patch, {
      cf_dns_reuse_cf_token: 'true', cf_dns_token: '',
      cf_waf_reuse_cf_token: 'true', cf_waf_token: '', cf_waf_zone_id: ''
    })
  }
  return patch
}
