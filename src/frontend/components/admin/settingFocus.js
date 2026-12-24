import { nextTick, shallowRef, watch } from 'vue'
import { useAdminSession } from '../../composables/useAdminSession.js'

// 等待目标页和 get_settings 都就绪，避免固定延时在慢网下丢失定位。
let revision = 0
const pending = shallowRef(null)
const { navigateAdmin, activeAdminTab, activeSettingsSection, highlightSetting } = useAdminSession()

export const topologyGap = 8
export function topologyOffset(header) {
  return (header?.getBoundingClientRect().height ?? 0) + topologyGap
}

export async function jumpToSetting(id, section = activeSettingsSection.value, tab = 'settings') {
  if (section?.split('#')[0] === 'security') {
    id = section.split('#')[1] || id || 'sec_report'
    section = 'cloudflare'
  }
  const request = ++revision
  if (!await navigateAdmin(tab, section) || revision !== request) return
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
    if (!el) {
      const fallback = {cf_waf_rate_limit_enabled:'admin_waf_enabled',cf_access_scope:'cf_access_enabled',cf_access_emails:'cf_access_enabled',cf_access_team_domain:'cf_access_enabled',cf_access_skip_password:'cf_access_enabled',visitor_only_hosts:'visitor_host_mode',visitor_turnstile:'visitor_host_mode',visitor_waf_enabled:'visitor_host_mode',agent_report_host:'agent_host_mode',agent_report_hosts:'agent_host_mode',static_visitor_r2_bucket:'visitor_mode',cf_static:'visitor_mode',waf_manual:'sec_edge'}[target.id]
      if (fallback) el = document.querySelector(`[data-setting-id="${fallback}"]`)
      if (!el && fallback === 'visitor_mode') el = document.querySelector('[data-setting-id="visitor_host_mode"]')
    }
    const request = revision
    pending.value = null
    if (!el) return
    el.dispatchEvent(new Event('reveal-setting', { bubbles: true }))
    await nextTick()
    // 等父层高度展开后再计算定位，避免滚动到零高网格中的旧坐标。
    const animations = [...(document.querySelectorAll?.('.cf-collapse-grid[data-open="true"]') || [])]
      .filter(grid => grid.contains(el) || grid.parentElement === el).flatMap(grid => grid.getAnimations?.() || [])
    if (animations.length) await Promise.allSettled(animations.map(animation => animation.finished))
    if (!el.isConnected || revision !== request) return
    const group = el.closest?.('[data-integration-locked="true"]')
    if (group) el = group.querySelector('[data-unlock]') || group
    const hidden = el.closest?.('.cf-collapse-grid[inert]')
    if (hidden) el = hidden.closest('.setting-section') || el
    const field = 'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button[role=switch]:not(:disabled)'
    const focus = el.matches(field) ? el : el.querySelector(field) || el.querySelector('button:not(:disabled)') || el
    const guard = el.closest?.('fieldset:disabled')?.parentElement.querySelector('[data-lock-trigger]')
    const locked = el.closest?.('[data-locked="true"]')
    const anchor = locked?.querySelector('.section-trigger, [data-lock-trigger]') || guard ||
      (el.matches('section') ? el.querySelector('.section-trigger, button') : el.querySelector?.('[data-focus-anchor]') || focus)
    if (!anchor?.isConnected || anchor.closest?.('[inert]')) return
    anchor.focus({ preventScroll: true })
    const bar = document.querySelector('[data-topology]')
    if (bar) {
      // 深链可能早于 ResizeObserver，直接测量并计入吸顶间距。
      const header = document.querySelector('[data-app-header]')
      const offset = getComputedStyle(bar).position === 'sticky'
        ? topologyOffset(header) + bar.offsetHeight
        : header?.getBoundingClientRect().height ?? 0
      el.style.scrollMarginTop = (offset + 14) + 'px'
      flash(el,'cfsmx-flash-target')
    }
    const scrollTarget = bar ? el : anchor
    scrollTarget.scrollIntoView({ block: bar ? 'start' : 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    highlightSetting(locked?.dataset.settingId || target.id)
    anchor.classList.add('setting-highlight')
    setTimeout(() => anchor.classList.remove('setting-highlight'), 2600)
  }, { flush: 'post', immediate: true })
}

// 兼容旧版 action 的错误名和 REST 的错误码。
const errorTargets = {
  invalid_visitor_only_host: ['visitor_only_hosts', 'cloudflare'],
  visitor_host_self_lockout: ['visitor_only_hosts', 'cloudflare'],
  visitor_host_conflict: ['visitor_only_hosts', 'cloudflare'],
  visitor_host_requires_public: ['visitor_only_hosts', 'cloudflare'],
  passwordRequired: ['password', '', 'account'],
  invalidAppPassword: ['app_password', '', 'account'],
  invalidUserAgent: ['ua', 'cloudflare'],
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

const timers = new WeakMap()
export function flash(el, name) {
  clearTimeout(timers.get(el))
  el.classList.remove(name)
  el.getBoundingClientRect()
  el.classList.add(name)
  timers.set(el, setTimeout(() => el.classList.remove(name), 2150))
}
