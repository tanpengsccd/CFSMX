import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { adminPost } from '../../utils/adminApi.js'
import { t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
import { permissionMatrix } from './cloudflare.js'
import { tokenMask } from './securitySettings.js'

export function useCloudflarePermissions(form, security, hasKeys, active, loading, apiIndex) {
  const hasCfToken = computed(() => !!form.cloudflare_token.trim())
  const checking = ref(false)
  const stale = ref(false)
  const failure = ref('')
  const report = shallowRef(null)
  const manualKeys = ref(false)
  const wizard = ref(null)
  let version = 0
  function invalidate() {
    version++
    report.value = null
    checking.value = false
    failure.value = ''
    stale.value = !loading.value
  }
  const draft = computed(() => ({
    cloudflare_token: form.cloudflare_token.trim(),
    cloudflare_account_id: form.cloudflare_account_id.trim(),
    cf_dns_zone_id: form.cf_dns_zone_id.trim(),
    cf_waf_panel_hosts: security.cf_waf_panel_hosts
  }))
  watch(draft, invalidate, { flush: 'sync' })
  onScopeDispose(invalidate)
  async function checkToken() {
    if (!hasCfToken.value || checking.value || loading.value) return
    const current = ++version
    checking.value = true
    stale.value = false
    failure.value = ''
    const payload = { action: 'cf_token_check', ...draft.value }
    if (payload.cloudflare_token === tokenMask) delete payload.cloudflare_token
    try {
      const res = await adminPost(payload, apiIndex, { timeoutMs: 60000 })
      if (current !== version) return
      report.value = res.data?.success ? res.data : null
      // 兼容旧版后端可能返回的 turnstile:edit，统一归一化为实测生效的 challenge_widgets:edit。
      if (report.value?.missingKeys) {
        report.value.missingKeys = report.value.missingKeys.map(key => key === 'turnstile:edit' ? 'challenge_widgets:edit' : key)
      }
      if (!report.value) failure.value = res.data?.message || res.message || t('checkFailed')
    } catch {
      if (current === version) {
        report.value = null
        failure.value = t('checkFailed')
      }
    } finally {
      if (current === version) checking.value = false
    }
  }
  watch([active, loading], ([shown, busy]) => {
    wizard.value = null
    if (busy) {
      invalidate()
      manualKeys.value = false
    } else if (shown && !stale.value) checkToken()
  })
  const matrix = computed(() => permissionMatrix(report.value, {
    token: hasCfToken.value, accountId: form.cloudflare_account_id, host: security.agent_report_host.trim(),
    keys: hasKeys.value, manual: manualKeys.value
  }, t))
  const openWizard = async (target = 'upgrade') => {
    wizard.value = null
    await nextTick()
    wizard.value = target
    jumpToSetting('cf_wizard', 'cloudflare')
  }
  const gate = name => {
    const { action, actionLabelKey, ready, ...props } = matrix.value.gates[name]
    const onLockAction = () => {
      if (action === 'upgrade') return openWizard(name)
      if (action === 'host') return jumpToSetting('agent_report_host', 'security')
      const fields = { token: 'cloudflare_token', account: 'cloudflare_account_id', zone: 'cf_dns_zone_id', check: 'cf_token_check' }
      jumpToSetting(fields[action], 'cloudflare')
      if (action === 'check') checkToken()
    }
    return {
      ...props, onLockAction,
      lockActionLabel: t(actionLabelKey || ('resolve_' + action))
    }
  }
  const guard = name => {
    const { lockReason, onLockAction, lockActionLabel } = gate(name)
    return { locked: !!lockReason || checking.value, reason: checking.value ? t('checking') : lockReason,
      action: onLockAction, actionLabel: checking.value ? '' : lockActionLabel }
  }
  return { hasCfToken, report, checking, stale, failure, manualKeys, wizard, openWizard, checkToken, matrix, gate, guard }
}
