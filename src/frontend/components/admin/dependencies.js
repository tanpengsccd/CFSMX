// 与后端通知分发顺序一致。OneBot 同样需要目标 ID。
export function requiresChatId(value) {
  const token = String(value || '').trim()
  if (/^smtp:/i.test(token)) return false
  if (token.startsWith('onebot:')) return true
  if (/^(?:bark:|server:|scx-|sctp|SCT[^\s/:]+$)/.test(token)) return false
  if (/open\.feishu\.cn|o?api\.dingtalk\.com|https:\/\/(?:api\.day\.app\/|qyapi\.weixin\.qq\.com)|\/message\?token=/.test(token)) return false
  if (/^https?:\/\//i.test(token)) {
    try {
      const { hostname, pathname } = new URL(token)
      if (/^sctapi\.ftqq\.com$|(?:^|\.)(?:push|max)\.ft07\.com$/.test(hostname)) return false
      if (/^wxpusher\.zjiecode\.com$/.test(hostname) && /^\/api\/send\/message\/SPT_/.test(pathname)) return false
    } catch {
      return true
    }
  }
  return true
}

export function channelReady(form, builtinEnabled) {
  if (form.notification_webhook_enabled) return Boolean(form.notification_webhook_url.trim())
  return Boolean(builtinEnabled && form.tg_bot_token.trim() && (!requiresChatId(form.tg_bot_token) || form.tg_chat_id.trim()))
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
