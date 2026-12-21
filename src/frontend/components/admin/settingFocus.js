import { nextTick, shallowRef, watch } from 'vue'
import { useAdminSession } from '../../composables/useAdminSession.js'

// 等待目标页和 get_settings 都就绪，避免固定延时在慢网下丢失定位。
const pending = shallowRef(null)
const { navigateAdmin, activeAdminTab, activeSettingsSection, highlightSetting } = useAdminSession()

export function jumpToSetting(id, section = activeSettingsSection.value, tab = 'settings') {
  navigateAdmin(tab, section)
  pending.value = { id, tab, section }
}

export function useSettingFocus(loading) {
  watch([pending, loading, activeAdminTab, activeSettingsSection], async ([target, busy, tab, section]) => {
    if (!target || busy) return
    if (target.tab !== tab || (tab === 'settings' && target.section !== section)) {
      pending.value = null
      return
    }
    await nextTick()
    if (pending.value !== target) return
    let el = document.querySelector(`[data-setting-id="${CSS.escape(target.id)}"]`)
    if (!el && target.id === 'manual_account') {
      el = document.querySelector('[data-setting-id="cloudflare_account_id"]') || document.querySelector('[data-setting-id="cf_token_template"]')
    }
    const group = el?.closest?.('[data-integration-locked="true"]')
    if (group) el = group.querySelector('[data-unlock]') || group
    if (target.id === 'cf_dns_notify' && el?.closest?.('[inert]')) {
      el = document.querySelector('[data-setting-id="cf_dns_enabled"]')
    }
    pending.value = null
    if (!el) return
    el.dispatchEvent(new Event('reveal-setting', { bubbles: true }))
    await nextTick()
    const field = 'input:not(:disabled), textarea:not(:disabled), select:not(:disabled)'
    const focus = el.matches(field) ? el : el.querySelector(field) || el.querySelector('button:not(:disabled)') || el
    const guard = el.closest?.('fieldset:disabled')?.parentElement.querySelector('[data-lock-trigger]')
    const locked = el.closest?.('[data-locked="true"]')
    const anchor = locked?.querySelector('.section-trigger, [data-lock-trigger]') || guard || el.querySelector?.('[data-focus-anchor]') || (el.matches('section') ? el.querySelector('button') : focus)
    if (!anchor?.isConnected) return
    // 等父层高度展开后再计算定位，避免滚动到零高网格中的旧坐标。
    const animations = [...(document.querySelectorAll?.('.cf-collapse-grid[data-open="true"]') || [])]
      .filter(grid => grid.contains(anchor)).flatMap(grid => grid.getAnimations?.() || [])
    if (animations.length) await Promise.allSettled(animations.map(animation => animation.finished))
    if (!anchor.isConnected || pending.value) return
    anchor.focus({ preventScroll: true })
    anchor.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    highlightSetting(locked?.dataset.settingId || target.id)
    anchor.classList.add('setting-highlight')
    setTimeout(() => anchor.classList.remove('setting-highlight'), 2600)
  }, { flush: 'post', immediate: true })
}

// 兼容旧版 action 的错误名和 REST 的错误码。
const errorTargets = {
  invalid_visitor_only_host: ['visitor_only_hosts', 'security'],
  visitor_host_self_lockout: ['visitor_only_hosts', 'security'],
  visitor_host_conflict: ['visitor_only_hosts', 'security'],
  visitor_host_requires_public: ['visitor_only_hosts', 'security'],
  passwordRequired: ['password', '', 'account'],
  invalidAppPassword: ['app_password', '', 'account'],
  invalidUserAgent: ['ua', 'security'],
  invalidPingNodeFormat: ['ping_nodes', 'ping'],
  invalidThemeOptionsFormat: ['theme_options', 'display'],
  tgBotTokenRequired: ['notif_channels', 'notifications'],
  notificationWebhookUrlRequired: ['notif_channels', 'notifications'],
  notificationChannelRequired: ['notif_channels', 'notifications'],
  turnstileSiteKeyRequired: ['sec_turnstile', 'cloudflare'],
  turnstileSecretKeyRequired: ['sec_turnstile', 'cloudflare'],
  invalid_cf_dns_zone_id: ['cf_token_check', 'cloudflare']
}
const restErrors = {
  invalid_app_password: 'invalidAppPassword',
  invalid_user_agent: 'invalidUserAgent',
  invalid_ping_node: 'invalidPingNodeFormat',
  tg_bot_token_required: 'tgBotTokenRequired',
  notification_channel_required: 'notificationChannelRequired',
  webhook_url_required: 'notificationWebhookUrlRequired',
  turnstile_site_key_required: 'turnstileSiteKeyRequired',
  turnstile_secret_key_required: 'turnstileSecretKeyRequired'
}

export function settingErrorTarget({ code, error }) {
  const key = restErrors[code] || (Object.hasOwn(errorTargets, code) ? code : error)
  return Object.hasOwn(errorTargets, key) ? errorTargets[key] : null
}
