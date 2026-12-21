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
export const USER_TOKEN_MANUAL_VERIFY_FEATURES = Object.freeze(['turnstile', 'waf'])
export const requirements = {
  analytics: ['account', 'analytics'],
  dns: ['zones', 'dns'],
  turnstile: ['account', 'turnstile'],
  waf: ['zones', 'waf'],
  workers_routes: ['dns', 'workers_routes', 'host']
}

export function isAccountTokenTurnstileUnsupported(report) {
  if (!report || report.success === false || report.tokenConfigured === false) return false
  const cap = report.capabilities?.turnstile
  if (cap?.status === 'ok') return false
  return Boolean(cap?.unsupportedByAccountToken || report.tokenKind === 'account')
}

export function templateKeys({ features: selected, permissions: extra } = {}) {
  const wanted = new Set([permissions.zones])
  for (const name of selected ?? (extra ? [] : features)) {
    const key = ({ ddns: 'dns', routes: 'workers_routes', quota: 'analytics' })[name] || name
    if (key === 'workers_routes') wanted.add(permissions.dns)
    wanted.add(permissions[key])
  }
  for (const item of extra || []) {
    const raw = typeof item === 'string' ? item : item.key + ':' + item.type
    wanted.add(raw === 'challenge_widgets:edit' ? permissions.turnstile : raw)
  }
  return Object.values(permissions).filter(key => wanted.has(key))
}

export function upgradeFeatures(report, target) {
  const requested = requirements[target] || []
  const missingSet = new Set(
    (report?.missingKeys || []).map(k => (k === 'challenge_widgets:edit' ? permissions.turnstile : k))
  )
  return features.filter(key => {
    const cap = report?.capabilities?.[key]
    return key === 'zones' ||
      requested.includes(key) ||
      cap?.status === 'ok' ||
      missingSet.has(permissions[key]) ||
      cap?.status === 'denied' ||
      cap?.unsupportedByAccountToken === true ||
      (key === 'turnstile' && cap?.status === 'error' && cap?.httpStatus === 400)
  })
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
  const accountTurnstileUnsupported = Boolean(token && isAccountTokenTurnstileUnsupported(report))
  const turnstileHttp400 = Boolean(caps?.turnstile?.status === 'error' && caps?.turnstile?.httpStatus === 400)
  const chip = key => {
    if (key === 'turnstile' && accountTurnstileUnsupported) {
      return { label: t('dep_turnstile'), ok: false, tone: 'error' }
    }
    const state = status[key]
    return {
      label: t('dep_' + key), ok: state === 'ok',
      tone: ['denied', 'invalid_zone', 'error'].includes(state) ? 'error' : 'warning'
    }
  }
  const matrix = features.map(key => {
    if (key === 'turnstile' && accountTurnstileUnsupported) {
      return {
        ...chip(key),
        label: t('cap_turnstile') + ' · ' + t('status_account_token_unsupported')
      }
    }
    if (status[key] === 'error' && caps?.[key]?.message) {
      return {
        ...chip(key),
        label: t('cap_' + key) + ' · ' + caps[key].message
      }
    }
    return {
      ...chip(key), label: t('cap_' + key) + ' · ' + t('status_' + status[key])
    }
  })
  const gates = {}
  for (const [name, deps] of Object.entries(requirements)) {
    const missing = deps.filter(key => status[key] !== 'ok')
    const isTurnstileAccountBlocked = name === 'turnstile' && accountTurnstileUnsupported
    const isTurnstileHttp400 = name === 'turnstile' && turnstileHttp400
    const denied = isTurnstileAccountBlocked || isTurnstileHttp400 || missing.some(key => status[key] === 'denied' ||
      (status[key] === 'blocked_by_zone' && status.zones === 'denied'))
    const reason = missing.map(key => {
      if (key === 'turnstile' && isTurnstileAccountBlocked) {
        return t('turnstileAccountTokenUnsupported')
      }
      if (status[key] === 'error' && caps?.[key]?.message) {
        return t('dep_' + key) + ' · ' + caps[key].message
      }
      return t('dep_' + key) + ' · ' + t('status_' + status[key])
    }).join(' / ')
    const depChips = deps.map(chip)
    if (name === 'turnstile' && keys) depChips.push({ label: t('manualKeys'), ok: true })
    const bypass = name === 'turnstile' && (keys || manual)
    const invalidZone = status.zones === 'invalid_zone' && (deps.includes('zones') || deps.includes('dns'))
    const action = denied ? 'upgrade' : !token ? 'token'
      : missing.includes('account') ? 'account' : invalidZone ? 'zone'
        : missing.length === 1 && missing[0] === 'host' ? 'host' : 'check'
    const actionLabelKey = isTurnstileAccountBlocked ? 'resolve_switch_user_token' : ''
    gates[name] = {
      locked: !bypass && !!missing.length,
      lockReason: reason,
      depChips,
      action,
      ...(actionLabelKey ? { actionLabelKey } : {}),
      ready: !missing.length
    }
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
