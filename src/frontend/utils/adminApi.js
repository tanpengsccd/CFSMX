import { hasSplitCredentials, templateKeys } from '../components/admin/cloudflare.js'
import { adminTabs, legacySecurity, settingsSections } from '../components/admin/navigation.js'
import { getServerIpInfo } from './server.js'
import { buildAdminEntryUrl } from './config.js'
import { safeStorage } from './safeStorage.js'
import { STORAGE } from './constants.js'
import { http } from './http.js'

export const APPEARANCE_FIELDS = [
  'site_title',
  'custom_bg',
  'custom_bg_mobile',
  'favicon',
  'custom_head',
  'custom_script',
  'csp_static',
  'csp_api',
  'csp_frame_ancestors',
  'csp_admin_frame_ancestors',
  'display_mode',
  'preferred_theme',
  'default_language',
  'admin_theme',
  'theme_options'
]

export const BILLING_CYCLES = [
  { value: 'month', labelZh: '月付', labelEn: 'Monthly' },
  { value: 'quarter', labelZh: '季付', labelEn: 'Quarterly' },
  { value: 'half_year', labelZh: '半年付', labelEn: 'Half-Yearly' },
  { value: 'year', labelZh: '年付', labelEn: 'Yearly' },
  { value: 'two_years', labelZh: '两年付', labelEn: '2 Years' },
  { value: 'three_years', labelZh: '三年付', labelEn: '3 Years' },
  { value: 'four_years', labelZh: '四年付', labelEn: '4 Years' },
  { value: 'five_years', labelZh: '五年付', labelEn: '5 Years' }
]

const BILLING_CYCLE_ALIAS_MAP = new Map([
  ['month', 'month'],
  ['monthly', 'month'],
  ['1m', 'month'],
  ['m', 'month'],
  ['quarter', 'quarter'],
  ['quarterly', 'quarter'],
  ['3m', 'quarter'],
  ['q', 'quarter'],
  ['half_year', 'half_year'],
  ['semi_annual', 'half_year'],
  ['semiannual', 'half_year'],
  ['halfyear', 'half_year'],
  ['6m', 'half_year'],
  ['hy', 'half_year'],
  ['year', 'year'],
  ['yearly', 'year'],
  ['annual', 'year'],
  ['annually', 'year'],
  ['1y', 'year'],
  ['y', 'year'],
  ['two_years', 'two_years'],
  ['2y', 'two_years'],
  ['three_years', 'three_years'],
  ['3y', 'three_years'],
  ['four_years', 'four_years'],
  ['4y', 'four_years'],
  ['five_years', 'five_years'],
  ['5y', 'five_years']
])

/**
 * Normalizes backend/legacy billing_cycle values onto the canonical CFSMX schema
 * enum (`month` | `quarter` | `half_year` | `year` | `two_years`..`five_years`)
 * so EditServerModal & BatchEditModal never render a blank select or overwrite
 * production billing cycles on save.
 */
export const normalizeBillingCycle = (value) => {
  const key = String(value || '').trim().toLowerCase()
  if (!key) return 'month'
  return BILLING_CYCLE_ALIAS_MAP.get(key) || 'month'
}

export const CURRENCY_OPTIONS = [
  { symbol: '$', nameZh: '美元 (USD)', nameEn: 'USD' },
  { symbol: '¥', nameZh: '人民币 (CNY)', nameEn: 'CNY' },
  { symbol: '€', nameZh: '欧元 (EUR)', nameEn: 'EUR' },
  { symbol: '£', nameZh: '英镑 (GBP)', nameEn: 'GBP' },
  { symbol: 'HK$', nameZh: '港币 (HKD)', nameEn: 'HKD' },
  { symbol: 'NT$', nameZh: '新台币 (TWD)', nameEn: 'TWD' },
  { symbol: 'JPY¥', nameZh: '日元 (JPY)', nameEn: 'JPY' },
  { symbol: 'SGD$', nameZh: '新币 (SGD)', nameEn: 'SGD' }
]

export const PING_NODE_FIELDS = [
  'custom_ct',
  'custom_cu',
  'custom_cm',
  'custom_bd',
  'node_1',
  'node_2',
  'node_3',
  'node_4'
]

export const GH_PROXY_OPTIONS = [
  { value: '', labelZh: '自动（直连 + 公共加速回退）', labelEn: 'Auto (Direct + Mirror Fallback)' },
  { value: 'https://gh-proxy.org/', labelZh: 'https://gh-proxy.org/', labelEn: 'https://gh-proxy.org/' },
  { value: 'https://hk.gh-proxy.org/', labelZh: 'https://hk.gh-proxy.org/', labelEn: 'https://hk.gh-proxy.org/' }
]

export const DDNS_TTL_OPTIONS = [
  { value: 1, label: 'Auto' },
  { value: 60, label: '1m' },
  { value: 300, label: '5m' },
  { value: 600, label: '10m' },
  { value: 3600, label: '1h' }
]

export const isValidFqdn = (raw) => {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/\.$/, '')
  if (!cleaned || cleaned.length > 253 || !cleaned.includes('.')) return false
  const labels = cleaned.split('.')
  return labels.every(l => l && l.length <= 63 && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))
}

export const parseDdnsDomains = (raw) => {
  if (Array.isArray(raw)) {
    const out = []
    const seen = new Set()
    for (const item of raw) {
      for (const d of parseDdnsDomains(item)) {
        if (!seen.has(d)) {
          seen.add(d)
          out.push(d)
        }
      }
    }
    return out
  }
  const text = String(raw || '').trim()
  if (!text) return []
  const out = []
  const seen = new Set()
  for (const part of text.split(/[,;，；\s]+/)) {
    const clean = part.trim().toLowerCase().replace(/\.$/, '')
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

export const ddnsRecordTypesToFlags = (recordTypes) => {
  const s = String(recordTypes || 'both').trim().toUpperCase()
  if (s === 'A') return { a: true, aaaa: false }
  if (s === 'AAAA') return { a: false, aaaa: true }
  return { a: true, aaaa: true }
}

export function adminSettingUrl(apiIndex, section, focus) {
  const base = buildAdminEntryUrl({ apiIndex })
  const params = new URLSearchParams({ tab: 'settings', section, focus })
  return base + (base.includes('?') ? '&' : '?') + params
}

export function ddnsIssue(settings) {
  if (String(settings?.cf_dns_enabled) !== 'true') return 'globalDdnsOff'
  if (!settings.cloudflare_token?.trim()) return 'globalTokenOff'
  return hasSplitCredentials({ cf_dns_token: settings.cf_dns_token, cf_dns_reuse_cf_token: settings.cf_dns_reuse_cf_token }) ? 'globalSplit' : ''
}

export function ddnsAddresses(server) {
  const info = getServerIpInfo(server)
  return {
    ipv4: server?.ddns?.current_ipv4 || info.ipv4,
    ipv6: server?.ddns?.current_ipv6 || info.ipv6
  }
}

export function matchesDdnsAddress(server, flags = ddnsRecordTypesToFlags(server?.ddns?.record_types)) {
  const ip = ddnsAddresses(server)
  return Boolean((flags.a && ip.ipv4) || (flags.aaaa && ip.ipv6))
}

export const ddnsFlagsToRecordTypes = ({ a = true, aaaa = true } = {}) => {
  if (a && aaaa) return 'both'
  if (a) return 'A'
  if (aaaa) return 'AAAA'
  return ''
}

const dashboard = 'https://dash.cloudflare.com'
export { dashboard as cloudflareDashboard }
export const buildCloudflareTokenTemplateUrl = ({ name = 'CFSMX', features, permissions } = {}) => {
  const groups = templateKeys({ features, permissions }).map(value => {
    const [key, type] = value.split(':')
    return { key, type }
  })
  const query = 'permissionGroupKeys=' + encodeURIComponent(JSON.stringify(groups))
  const label = '&name=' + encodeURIComponent(name || 'CFSMX')
  return `${dashboard}/profile/api-tokens?${query}&accountId=%2A&zoneId=all${label}`
}

export const buildCloudflareTurnstileDashboardUrl = (accountId = '') => {
  const cleanAcct = String(accountId || '').trim()
  if (/^[a-f0-9]{32}$/i.test(cleanAcct)) {
    return `${dashboard}/${cleanAcct}/turnstile`
  }
  return dashboard + '/?to=/:account/turnstile'
}

const VALID_ADMIN_TABS = new Set(Object.keys(adminTabs))
const VALID_SETTINGS_SECTIONS = new Set(Object.keys(settingsSections))

export const resolveAdminTab = (tab) => {
  if (tab === 'api_tokens') return 'apiMcp'
  return VALID_ADMIN_TABS.has(tab) ? tab : null
}

// 前进、后退时缺省参数与刷新一致。守卫和视图必须使用同一个目标实例。
export const resolveAdminRoute = ({ query, hash }) => {
  const legacy = legacySecurity(query.section, hash)
  const index = Number(query.apiIndex)
  return {
    legacy,
    tab: legacy ? 'settings' : query.edit ? 'servers' : resolveAdminTab(query.tab) || 'servers',
    section: legacy ? 'cloudflare' : VALID_SETTINGS_SECTIONS.has(query.section) ? query.section : 'display',
    apiIndex: Number.isInteger(index) && index >= 0 ? index : 0
  }
}

export const parseTokenPrefill = (query) => {
  if (resolveAdminTab(query.tab) !== 'apiMcp' || query.action !== 'create_token' || query.edit) return null
  const name = typeof query.name === 'string'
    ? query.name.replace(/[\p{Cc}\p{Cf}<>]/gu, '').trim()
    : ''
  return {
    name: Array.from(name).slice(0, 64).join('').trim() || 'uTools CFSMX',
    scope: query.scope === 'full' ? 'full' : 'read'
  }
}

export const buildTokenUrls = (origin) => ({
  root: origin,
  rest: `${origin}/api/v1/servers`,
  mcp: `${origin}/mcp`,
  openapi: `${origin}/api/v1/openapi.json`
})

export const buildAdminRouteQuery = (currentQuery = {}, { tab = 'servers', section = 'display', apiIndex = 0 } = {}) => {
  const next = {}
  for (const [key, value] of Object.entries(currentQuery || {})) {
    if (key === 'tab' || key === 'section' || key === 'apiIndex' || key === 'edit') continue
    if (value !== undefined && value !== null && value !== '') {
      next[key] = value
    }
  }

  const safeTab = resolveAdminTab(tab) || 'servers'
  next.tab = safeTab

  if (safeTab === 'settings') {
    next.section = section?.split?.('#')[0] === 'security' ? 'cloudflare' : VALID_SETTINGS_SECTIONS.has(section) ? section : 'display'
  } else if (safeTab === 'servers' && currentQuery?.edit) {
    next.edit = currentQuery.edit
  }

  const normalizedApiIndex = Number(apiIndex)
  if (Number.isInteger(normalizedApiIndex) && normalizedApiIndex > 0) {
    next.apiIndex = String(normalizedApiIndex)
  } else if (currentQuery?.apiIndex !== undefined && currentQuery.apiIndex !== '' && normalizedApiIndex === 0) {
    next.apiIndex = '0'
  }

  return next
}

export const buildConsumedTokenQuery = ({ action, name, scope, ...query }, apiIndex) =>
  buildAdminRouteQuery(query, { tab: 'apiMcp', apiIndex })

export const areAdminRouteQueriesEqual = (a = {}, b = {}) => {
  const keysA = Object.keys(a || {}).filter(k => a[k] !== undefined && a[k] !== null && a[k] !== '')
  const keysB = Object.keys(b || {}).filter(k => b[k] !== undefined && b[k] !== null && b[k] !== '')
  if (keysA.length !== keysB.length) return false
  return keysA.every(k => String(a[k]) === String(b[k]))
}

export const copyTextToClipboard = async (text) => {
  const str = String(text ?? '')
  if (!str) return false
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(str)
      return true
    }
  } catch {
    // fallback below
  }
  let el, parent
  try {
    el = document.createElement('textarea')
    el.value = str
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    parent = document.body
    el.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    parent?.removeChild(el)
  }
}

export const normalizeGithubTreeUrl = (value) => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return ''
    if (url.username || url.password || url.search || url.hash) return ''
    const parts = url.pathname.split('/').filter(Boolean)
    const ref = parts[3]
    if (
      parts.length < 4 ||
      parts[2] !== 'tree' ||
      !/^[A-Za-z0-9._-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9._-]+$/.test(parts[1]) ||
      !/^[A-Za-z0-9._-]+$/.test(ref) ||
      parts.some(p => p === '.' || p === '..' || /[%\\]/.test(p))
    ) {
      return ''
    }
    return `https://github.com/${parts.join('/')}`
  } catch {
    return ''
  }
}

let passwordPrompt
export function registerPasswordPrompt(handler) {
  passwordPrompt = handler
  return () => { if (passwordPrompt === handler) passwordPrompt = null }
}

export const needsAdminPassword = res =>
  res.status === 403 && res.error === 'password_verification_required'

export const adminPost = async (payload, apiIndex = 0, options = {}) => {
  const prompt = passwordPrompt
  const send = body => http.postByIndex('/admin/api', body, apiIndex, {
    includeAuth: true,
    includeTurnstileVerified: true,
    autoRedirect: false,
    ...options
  })
  // 锁定发起时的动作、参数和目标站点，复验期间不再读取可变表单。
  const body = JSON.parse(JSON.stringify(payload))
  const result = await send(body)
  if (!needsAdminPassword(result) || !passwordPrompt || (prompt && prompt !== passwordPrompt)) return result
  return passwordPrompt(apiIndex, password => send({ ...body, verify_admin_password: password }))
}

export const saveChangedSettings = (settings, apiIndex) => {
  // The legacy action demands both Turnstile keys in the enable request.
  // The partial API can reuse stored keys without retransmitting them.
  const enabling = settings.turnstile_enabled === 'true' || settings.turnstile_login_enabled === 'true'
  if (enabling && (!settings.turnstile_site_key || !settings.turnstile_secret_key)) {
    return http.patchByIndex('/api/v1/settings', { settings }, apiIndex, { autoRedirect: false })
  }
  return adminPost({ action: 'save_settings', settings }, apiIndex)
}

export const loginErrorKey = ({ error, code, status, needsTurnstile }, passkey = false) => {
  for (const value of [error, code]) {
    if (['invalidCredentials', 'verificationFailed', 'missingCredentials'].includes(value)) return value
  }
  if (status === 403 || needsTurnstile) return 'verificationFailed'
  if (status === 401 && !passkey && (!error || error === 'Unauthorized')) return 'invalidCredentials'
  return passkey ? 'adminPasskeyFailed' : 'adminLoginFailed'
}

export const adminLogin = async ({ username, password, turnstile_token = '' }, apiIndex = 0, current = () => true) => {
  const res = await http.postByIndex('/admin/api', {
    action: 'login',
    username,
    password
  }, apiIndex, {
    includeAuth: false,
    includeTurnstileVerified: true,
    autoRedirect: false,
    triggerTurnstileHandler: false,
    extraHeaders: turnstile_token ? { 'X-Turnstile-Token': turnstile_token } : null
  })
  if (current() && !res.error && res.data?.token) {
    try {
      safeStorage.setItem(STORAGE.JWT_TOKEN, res.data.token)
    } catch {}
  }
  return res
}

export const adminLogout = async (apiIndex = 0) => {
  try {
    await adminPost({ action: 'logout' }, apiIndex)
  } catch {
    // ignore
  }
  try {
    safeStorage.removeItem(STORAGE.JWT_TOKEN)
  } catch {}
}

export const adminDbAction = async (path, apiIndex = 0, body = {}) => {
  return http.postByIndex(path, body, apiIndex, {
    includeAuth: true,
    includeTurnstileVerified: true,
    autoRedirect: false
  })
}

export const fetchThemeStoreCatalog = async (apiIndex = 0) => {
  const res = await http.getByIndex('/theme', apiIndex, {
    includeAuth: true,
    autoRedirect: false
  })
  if (!res.error && res.data) {
    return Array.isArray(res.data.themes) ? res.data.themes : []
  }
  const fallback = await fetch('https://raw.githubusercontent.com/huilang-me/CFSM-Theme-Store/refs/heads/main/themes.json', {
    cache: 'no-cache'
  })
  if (!fallback.ok) throw new Error(`HTTP ${fallback.status}`)
  const json = await fallback.json()
  return Array.isArray(json?.themes) ? json.themes : []
}

/**
 * Validates that a user-configured external link uses strictly http:// or https://.
 * Returns normalized URL string or empty string for unsafe/invalid URLs.
 */
export const toSafeHttpUrl = (raw) => {
  const value = String(raw || '').trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return url.href
  } catch {
    return ''
  }
}

/**
 * Builds a copy-ready single-line SSH command from private CMDB asset_meta fields.
 */
export const buildAssetSshCommand = (meta) => {
  if (!meta || typeof meta !== 'object') return ''
  const sanitizeToken = (v) => String(v || '').trim().replace(/[\r\n\t]/g, '')
  const host = sanitizeToken(meta.ssh_host)
  const user = sanitizeToken(meta.ssh_user)
  const alias = sanitizeToken(meta.ssh_alias)
  const portNum = Number(meta.ssh_port)
  const validPort = Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : 22

  if (host) {
    const target = user ? `${user}@${host}` : host
    return validPort !== 22 ? `ssh ${target} -p ${validPort}` : `ssh ${target}`
  }
  if (alias) {
    return `ssh ${alias}`
  }
  return ''
}

/**
 * Merges an authoritative admin server record onto a live public server object.
 * Guarantees private/admin-only fields (asset_meta, ddns, custom ping targets,
 * traffic overage policy, hidden/auto-update flags, protocol diagnostics, etc.)
 * are never clobbered by public telemetry payloads before opening EditServerModal
 * or rendering the admin detail panel.
 */
export function mergeAdminServerFields(live, adminSrv, { apiIndex = 0, key = '', fallbackSortOrder = 0 } = {}) {
  if (!adminSrv || typeof adminSrv !== 'object') {
    return live || null
  }
  const resolvedKey = key || live?._key || `${apiIndex}:${adminSrv.id}`
  const adminProto = adminSrv.protocol_status && typeof adminSrv.protocol_status === 'object'
    ? adminSrv.protocol_status
    : null
  const configuredMode = adminSrv.configured_mode ?? adminProto?.configured_mode
  const effectiveMode = adminSrv.effective_mode ?? adminProto?.effective_mode
  const observedProtocol = adminSrv.observed_protocol ?? adminProto?.observed_protocol
  const lastFallbackReason = adminSrv.last_fallback_reason ?? adminProto?.last_fallback_reason

  if (!live) {
    return {
      ...adminSrv,
      configured_mode: configuredMode ?? adminSrv.connection_mode,
      effective_mode: effectiveMode,
      observed_protocol: observedProtocol,
      last_fallback_reason: lastFallbackReason,
      _key: resolvedKey,
      apiIndex,
      sort_order: adminSrv.sort_order ?? fallbackSortOrder,
      ddns: adminSrv.ddns || null,
      asset_meta: adminSrv.asset_meta || null,
      _adminHydrated: true
    }
  }
  return {
    ...adminSrv,
    ...live,
    // Authoritative admin-managed fields always override public payload
    name: adminSrv.name ?? live.name,
    server_group: adminSrv.server_group ?? live.server_group,
    region: adminSrv.region || live.region || '',
    region_override: adminSrv.region_override ?? live.region_override,
    tags: adminSrv.tags ?? live.tags,
    note: adminSrv.note ?? live.note,
    price: adminSrv.price ?? live.price,
    currency: adminSrv.currency ?? live.currency,
    billing_cycle: adminSrv.billing_cycle ?? live.billing_cycle,
    auto_renewal: adminSrv.auto_renewal ?? live.auto_renewal,
    expire_date: adminSrv.expire_date ?? live.expire_date,
    traffic_limit: adminSrv.traffic_limit ?? live.traffic_limit,
    traffic_calc_type: adminSrv.traffic_calc_type ?? live.traffic_calc_type,
    traffic_alert_percent: adminSrv.traffic_alert_percent ?? live.traffic_alert_percent,
    traffic_overage_action: adminSrv.traffic_overage_action ?? live.traffic_overage_action,
    traffic_throttle_kbps: adminSrv.traffic_throttle_kbps ?? live.traffic_throttle_kbps,
    reset_day: adminSrv.reset_day ?? live.reset_day,
    collect_interval: adminSrv.collect_interval ?? live.collect_interval,
    report_interval: adminSrv.report_interval ?? live.report_interval,
    wss_report_interval: adminSrv.wss_report_interval ?? live.wss_report_interval,
    connection_mode: adminSrv.connection_mode ?? live.connection_mode,
    protocol_status: adminSrv.protocol_status ?? live.protocol_status,
    configured_mode: configuredMode ?? live.configured_mode,
    effective_mode: effectiveMode ?? live.effective_mode,
    observed_protocol: observedProtocol ?? live.observed_protocol,
    last_fallback_reason: lastFallbackReason ?? live.last_fallback_reason,
    ping_mode: adminSrv.ping_mode ?? live.ping_mode,
    interface: adminSrv.interface ?? live.interface,
    auto_update: adminSrv.auto_update ?? live.auto_update,
    offline_notify_disabled: adminSrv.offline_notify_disabled ?? live.offline_notify_disabled,
    is_hidden: adminSrv.is_hidden ?? 0,
    sort_order: adminSrv.sort_order ?? fallbackSortOrder,
    ip_v4_address: live.ip_v4_address || adminSrv.ip_v4_address || '',
    ip_v6_address: live.ip_v6_address || adminSrv.ip_v6_address || '',
    asset_meta: adminSrv.asset_meta || null,
    ddns: adminSrv.ddns || null,
    custom_ct: adminSrv.custom_ct ?? live.custom_ct,
    custom_cu: adminSrv.custom_cu ?? live.custom_cu,
    custom_cm: adminSrv.custom_cm ?? live.custom_cm,
    custom_bd: adminSrv.custom_bd ?? live.custom_bd,
    node_1: adminSrv.node_1 ?? live.node_1,
    node_2: adminSrv.node_2 ?? live.node_2,
    node_3: adminSrv.node_3 ?? live.node_3,
    node_4: adminSrv.node_4 ?? live.node_4,
    rx_correction: adminSrv.rx_correction ?? live.rx_correction,
    tx_correction: adminSrv.tx_correction ?? live.tx_correction,
    _key: resolvedKey,
    apiIndex,
    _adminHydrated: true
  }
}

/**
 * Fetches authoritative admin server record + global settings on demand for
 * contexts where the page only loaded public telemetry (e.g. Visitor Preview or
 * standalone ServerDetail route).
 */
export async function hydrateAdminServerForEdit(server, apiIndex = 0) {
  if (!server?.id) {
    return {
      error: 'Missing server id',
      server: null,
      settings: null,
      globalDdnsEnabled: false
    }
  }
  const [listRes, cfgRes] = await Promise.all([
    adminPost({ action: 'list' }, apiIndex),
    adminPost({ action: 'get_settings' }, apiIndex)
  ])
  const settings = (!cfgRes.error && cfgRes.data?.settings) ? cfgRes.data.settings : null
  const globalDdnsEnabled = Boolean(
    !cfgRes.error &&
    (cfgRes.data?.settings?.cf_dns_enabled === true || cfgRes.data?.settings?.cf_dns_enabled === 'true')
  )
  if (listRes.error || !settings) {
    return {
      error: listRes.error || cfgRes.error || 'Settings unavailable',
      server: null,
      settings,
      globalDdnsEnabled
    }
  }
  const rows = Array.isArray(listRes.data?.servers) ? listRes.data.servers : []
  const adminSrv = rows.find(item => String(item.id) === String(server.id))
  if (!adminSrv) {
    return {
      error: 'Server not found in admin list',
      server: null,
      settings,
      globalDdnsEnabled
    }
  }
  return {
    error: '',
    server: mergeAdminServerFields(server, adminSrv, { apiIndex }),
    settings,
    ddnsLock: ddnsIssue(settings),
    globalDdnsEnabled
  }
}
