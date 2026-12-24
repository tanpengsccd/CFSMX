import { detectLegacyEmeraldThemeFields } from '../../shared/themeFallback.js'

// 仅清理响应明确标记且实际仍指向旧主题的字段。
export function legacyThemePatch(response) {
  const { legacy_emerald_theme_detected, legacy_emerald_theme_fields, settings } = response || {}
  if (legacy_emerald_theme_detected !== true || !Array.isArray(legacy_emerald_theme_fields)) return {}
  const patch = {}
  for (const key of detectLegacyEmeraldThemeFields(settings)) {
    if (legacy_emerald_theme_fields.includes(key)) patch[key] = key === 'theme_url' ? '' : 'builtin'
  }
  return patch
}

export const isAdminThemeBypassRequested = (loc = typeof window !== 'undefined' ? window.location : null) => {
  if (!loc) return false
  try {
    const searchParams = new URLSearchParams(loc.search || '')
    if (searchParams.get('adminTheme') === 'builtin') return true
    const hash = String(loc.hash || '')
    const queryIdx = hash.indexOf('?')
    if (queryIdx >= 0) {
      const hashParams = new URLSearchParams(hash.slice(queryIdx + 1))
      if (hashParams.get('adminTheme') === 'builtin') return true
    }
  } catch (_) {}
  return false
}

export function themeCacheLabel(value, lang = 'zh') {
  const zh = lang === 'zh'
  if (!value || value === 'builtin') return zh ? '内置主题 · 无外部缓存' : 'Built-in theme · No external cache'
  if (value === 'follow') return zh ? '跟随访客主题' : 'Follow visitor theme'
  const ref = String(value).split('/tree/')[1]?.split('/')[0]
  return /^[0-9a-f]{40}$/i.test(ref)
    ? zh ? '固定提交 · Worker 缓存 24 小时' : 'Pinned commit · Worker cache 24 hours'
    : zh ? '可变分支或标签 · HTML 缓存 60 秒，资源缓存 1 小时' : 'Branch or tag · HTML cached for 60 seconds, assets for 1 hour'
}
