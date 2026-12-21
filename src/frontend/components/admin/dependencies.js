export { checkChannelDraft, hasEnabledNotificationChannel } from '../../utils/notificationDraft.js'

export function hasExternalResource(form) {
  return ['custom_bg', 'custom_bg_mobile', 'favicon', 'custom_script'].some(key => /https:\/\//i.test(form[key]))
}

export function validThrottle(value) {
  return /^\d+$/.test(String(value).trim()) && Number(value) >= 1 && Number(value) <= 10000000
}

export function batchPatch(enabled, values) {
  const patch = {}
  for (const key of Object.keys(enabled)) {
    if (!enabled[key]) continue
    patch[key] = typeof values[key] === 'boolean' ? Number(values[key]) : values[key]
  }
  if (patch.traffic_overage_action === 'throttle') {
    if (!validThrottle(values.traffic_throttle_kbps)) throw new RangeError('traffic_throttle_kbps')
    patch.traffic_throttle_kbps = Number(values.traffic_throttle_kbps)
  } else if ('traffic_overage_action' in patch) {
    patch.traffic_throttle_kbps = null
  }
  return patch
}

export function setBatchFlag(enabled, values, key, choice) {
  enabled[key] = typeof choice === 'boolean'
  if (enabled[key]) values[key] = choice
}
