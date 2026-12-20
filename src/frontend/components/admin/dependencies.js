import { NOTIFICATION_SECRET_MASK, validateNotificationChannel } from '../../../shared/notificationChannels.js'

// 仅做草稿预检。掩码代表服务端保存的目标，实际发送和保存仍由后端按 ID 回填并复验。
export function checkChannelDraft(channel) {
  const { type, config } = channel
  if (['feishu', 'dingtalk', 'wecom'].includes(type) && config?.webhook_url === NOTIFICATION_SECRET_MASK ||
      type === 'serverchan' && config?.send_key === NOTIFICATION_SECRET_MASK ||
      type === 'wxpusher' && config?.spt === NOTIFICATION_SECRET_MASK) return { valid: true }
  if (['webhook', 'bark'].includes(type) && config?.url === NOTIFICATION_SECRET_MASK) {
    return validateNotificationChannel({ type, config: { ...config, url: 'https://example.com/saved' } })
  }
  return validateNotificationChannel(channel)
}

export function hasEnabledNotificationChannel(form) {
  return form.notification_channels?.some(ch => ch.enabled && checkChannelDraft(ch).valid) ?? false
}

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
