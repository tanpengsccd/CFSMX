import { ADMIN_SECRET_FIELDS, LEGACY_SECRET_MASK, isSecretMaskSentinel } from '../../../shared/secretMask.js'
import { REPORT_DEFAULTS, normalizeReportSettings } from '../../../shared/agentReport.js'
import { SECURITY_DEFAULTS, SECURITY_RANGES, hostname, normalizeSecuritySettings } from '../../../shared/securitySettings.js'

export { generateReportPath } from '../../../shared/agentReport.js'
const secretFields = new Set([...ADMIN_SECRET_FIELDS, 'jwt_secret', 'password'])
export const tokenMask = LEGACY_SECRET_MASK
export const ranges = SECURITY_RANGES
export const securityDefaults = Object.fromEntries(
  Object.entries({ ...REPORT_DEFAULTS, ...SECURITY_DEFAULTS }).map(([key, value]) =>
    [key, ['true', 'false'].includes(value) ? value === 'true' : value])
)

export function securityForm(settings) {
  settings = {...settings,
    visitor_host_mode: settings.visitor_host_mode || (settings.visitor_only_hosts ? 'dedicated':'follow_admin'),
    agent_host_mode: settings.agent_host_mode || (settings.agent_report_hosts || settings.agent_report_host ? 'dedicated':'follow_admin'),
    agent_report_hosts: settings.agent_report_hosts || settings.agent_report_host || ''}
  return Object.fromEntries(Object.entries(securityDefaults).map(([key, fallback]) => {
    const value = settings[key] ?? fallback
    if (key === 'cf_waf_token' && value) return [key, tokenMask]
    return [key, typeof fallback === 'boolean' ? String(value) === 'true' : String(value)]
  }))
}

export function isPanelHost(value) {
  try {
    return Boolean(hostname(value))
  } catch {
    return false
  }
}

export function reportLock(key, form) {
  if (['agent_report_host_only', 'agent_report_host_block_web'].includes(key) && !form.agent_report_host.trim()) return 'agent_report_host'
  if (key === 'agent_allow_legacy_update' && !form.agent_report_path.trim()) return 'agent_report_path'
  return ''
}

function normalize(key, raw, panel) {
  if (!Object.hasOwn(securityDefaults, key)) return raw
  const value = String(raw).trim()
  try {
    if (Object.hasOwn(REPORT_DEFAULTS, key)) return normalizeReportSettings({ [key]: value }, panel)[key]
    return normalizeSecuritySettings({ [key]: value })[key]
  } catch {
    if (ranges[key]) throw new Error(`${key} · ${ranges[key].join('–')}`)
    if (key === 'agent_report_host') {
      const host = normalizeReportSettingsSafe(value)
      throw new Error(host ? 'sameHost' : 'invalidHost')
    }
    const messages = { agent_report_path: 'invalidPath', cf_waf_panel_hosts: 'invalidHost', cf_waf_zone_id: 'invalidZone', cf_waf_token: 'invalidToken' }
    throw new Error(messages[key] || key)
  }
}

function normalizeReportSettingsSafe(value) {
  try { return normalizeReportSettings({ agent_report_host: value }).agent_report_host } catch { return '' }
}

// Compare against the hydrated form (including UI defaults), never against
// missing server keys. An intentional empty string is a change.
export function changedSettings(before, after, panel) {
  const patch = {}
  for (const [key, raw] of Object.entries(after)) {
    if (raw === undefined || (isSecretMaskSentinel(raw) && (raw.trim() === tokenMask || secretFields.has(key)))) continue
    if (JSON.stringify(before[key]) === JSON.stringify(raw)) continue
    let value
    try {
      value = normalize(key, raw, panel)
    } catch (error) {
      error.field = key
      throw error
    }
    if (typeof value === 'string' && String(before[key]) === value) continue
    patch[key] = value
  }
  if ('agent_report_host' in patch || 'cf_waf_panel_hosts' in patch) {
    const host = patch.agent_report_host ?? before.agent_report_host
    const hosts = patch.cf_waf_panel_hosts ?? before.cf_waf_panel_hosts
    if (host && hosts?.split(',').includes(host)) {
      throw Object.assign(new Error('sameHost'), { field: 'agent_report_host' in patch ? 'agent_report_host' : 'cf_waf_panel_hosts' })
    }
  }
  if ((patch.agent_report_host ?? before.agent_report_host) &&
      Object.keys(patch).some(key => key.startsWith('agent_report_'))) {
    patch.agent_report_host_block_web = 'true'
  }
  return patch
}

export function diffRules(diff) {
  const before = new Map((diff?.before || []).map(rule => [rule.ref, rule]))
  const after = new Map((diff?.after || []).map(rule => [rule.ref, rule]))
  return [...new Set([...before.keys(), ...after.keys()])].map(ref => ({
    ref, before: before.get(ref), after: after.get(ref)
  }))
}

export function createSessionSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export const shieldPresets = {
  sensitive: ['60', '15', '12', '600', '60'],
  standard: ['surge_shield_req_10s', 'surge_shield_ws_concurrent', 'surge_shield_ws_connect_10s',
    'surge_shield_cooldown_sec', 'surge_shield_snapshot_ttl_sec'].map(key => SECURITY_DEFAULTS[key]),
  relaxed: ['240', '60', '50', '150', '30']
}
