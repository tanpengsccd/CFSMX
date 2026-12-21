import { isSecretMaskSentinel } from '../../shared/secretMask.js'
import { validateNotificationChannel } from '../../shared/notificationChannels.js'

// 仅做草稿预检。掩码代表服务端保存的目标，实际发送和保存仍由后端按 ID 回填并复验。
export function checkChannelDraft(channel) {
  const { type, config } = channel
  if (['feishu', 'dingtalk', 'wecom'].includes(type) && isSecretMaskSentinel(config?.webhook_url) ||
      type === 'serverchan' && isSecretMaskSentinel(config?.send_key) ||
      type === 'wxpusher' && isSecretMaskSentinel(config?.spt)) return { valid: true }
  if (['webhook', 'bark'].includes(type)) {
    const draft = { ...config }
    if (isSecretMaskSentinel(draft.url)) draft.url = 'https://example.com/saved'
    if (isSecretMaskSentinel(draft.headers)) draft.headers = ''
    return validateNotificationChannel({ type, config: draft })
  }
  return validateNotificationChannel(channel)
}

export function hasEnabledNotificationChannel(form) {
  return form.notification_channels?.some(ch => ch.enabled && checkChannelDraft(ch).valid) ?? false
}
