import { NOTIFICATION_SECRET_MASK, validateNotificationChannel } from '../../shared/notificationChannels.js'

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
