import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { adminPost } from '../../utils/adminApi.js'
import { safeStorage } from '../../utils/safeStorage.js'
import { isSecretMaskSentinel, maskSecretPreview } from '../../../shared/secretMask.js'
import { t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
import { permissionMatrix } from './cloudflare.js'

// D1 仅存权限报告，不存实时响应的流程标志。
export function restoreReport(cache) {
  if (!cache?.capabilities || cache.stale || cache.tokenInvalid || cache.success === false || cache.tokenConfigured === false) return null
  // 旧缓存合并了应用和组织探测，拒绝原因不明确，等待重新体检。
  if (cache.capabilities.access?.status === 'denied' && !cache.capabilities.accessOrg) {
    cache = {
      ...cache,
      capabilities: { ...cache.capabilities, access: { status: 'unchecked', ok: false } },
      missingKeys: (cache.missingKeys || []).filter(key => key !== 'access:edit')
    }
  }
  const discoveredAccounts = Array.isArray(cache.discoveredAccounts) ? cache.discoveredAccounts : []
  const accountId = cache.accountId || cache.resolvedAccountId || ''
  return {
    ...cache, discoveredAccounts, success: true, tokenConfigured: true,
    resolvedAccountId: accountId, accountIdConfigured: !!accountId,
    accountSelectionRequired: !!cache.accountSelectionRequired ||
      (discoveredAccounts.length > 1 && !discoveredAccounts.some(item => item.id === accountId))
  }
}

export function useCloudflarePermissions(form, security, apiIndex) {
  // 无效令牌不覆写 D1。本机仅记下已失效报告的时间，避免刷新后再次放行。
  const rejectedCheck = 'cfsmx:rejected-check:' + apiIndex
  const savedToken = ref('')
  const checking = ref(false)
  const failure = ref('')
  const cached = shallowRef(null)
  const wizard = ref(null)
  const manualId = ref('')
  const changed = computed(() => form.cloudflare_token !== savedToken.value)
  const hasCfToken = computed(() => !!form.cloudflare_token.trim())
  const report = computed(() => changed.value ? null : cached.value)
  const accounts = computed(() => report.value?.discoveredAccounts || [])
  const selection = computed(() => !!report.value?.accountSelectionRequired)
  const manual = computed(() => !!report.value && !accounts.value.length && !form.cloudflare_account_id)
  const locked = computed(() => !hasCfToken.value || !report.value || selection.value || checking.value)
  const reason = computed(() => t(checking.value ? 'checking' : selection.value ? 'selectAccount' :
    !hasCfToken.value ? 'cfLockNeedToken' : 'checkToUnlock'))
  let revision = 0
  function invalidate() {
    revision++
    failure.value = ''
    checking.value = false
    manualId.value = ''
  }
  watch(() => form.cloudflare_token, invalidate, { flush: 'sync' })
  onScopeDispose(invalidate)

  function hydrate(settings) {
    invalidate()
    savedToken.value = form.cloudflare_token = maskSecretPreview(settings.cloudflare_token)
    form.cloudflare_account_id = settings.cloudflare_account_id || ''
    const cache = settings.cf_token_check_cache
    const rejected = cache?.checkedAt && safeStorage.getItem(rejectedCheck) === String(cache.checkedAt)
    cached.value = savedToken.value && !rejected ? restoreReport(cache) : null
    wizard.value = null
  }

  async function checkToken(accountId) {
    if (checking.value) return
    const token = form.cloudflare_token.trim()
    if (!token || (changed.value && isSecretMaskSentinel(token))) {
      failure.value = t('cfPasteToken')
      return
    }
    if (accountId !== undefined && !/^[a-f0-9]{32}$/i.test(accountId)) {
      failure.value = t('accountFormat')
      return
    }
    const current = ++revision
    const payload = { action: 'cf_token_check', persist: true }
    if (!isSecretMaskSentinel(token)) payload.cloudflare_token = token
    if (accountId) payload.cloudflare_account_id = accountId
    checking.value = true
    failure.value = ''
    try {
      const res = await adminPost(payload, apiIndex, { timeoutMs: 60000 })
      if (current !== revision) return
      const data = res.data
      if (!data?.success || !data.persisted || data.tokenInvalid) {
        if (!changed.value && data?.tokenInvalid && cached.value?.checkedAt) {
          safeStorage.setItem(rejectedCheck, String(cached.value.checkedAt))
        }
        if (!changed.value) cached.value = null
        failure.value = data?.message || res.message || t('checkFailed')
        return
      }
      const cache = data.cf_token_check_cache || data
      safeStorage.removeItem(rejectedCheck)
      hydrate({
        cloudflare_token: data.cloudflare_token_masked || savedToken.value,
        cloudflare_account_id: data.resolvedAccountId || cache.accountId,
        cf_token_check_cache: { ...cache, accountSelectionRequired: data.accountSelectionRequired }
      })
      return data
    } finally {
      if (current === revision) checking.value = false
    }
  }

  const matrix = computed(() => permissionMatrix(report.value, {
    token: hasCfToken.value, accountId: form.cloudflare_account_id,
    host: security.agent_report_host.trim() || form.visitor_only_hosts
  }, t))
  const openStaticWizard = () => openWizard('static')
  const openWizard = async (target = 'upgrade') => {
    wizard.value = null
    await nextTick()
    wizard.value = target
    jumpToSetting('cf_wizard', 'cloudflare')
  }
  const focusCredential = () => jumpToSetting(selection.value ? 'cloudflare_account_id' :
    hasCfToken.value ? 'cf_token_check' : 'cloudflare_token', 'cloudflare')
  function gate(name) {
    if (locked.value) return { locked: false, depChips: [] }
    const { action, actionLabelKey, ready, ...props } = matrix.value.gates[name]
    const onLockAction = () => {
      if (action === 'upgrade') return openWizard(name)
      if (action === 'host') return jumpToSetting('agent_report_host', 'cloudflare')
      if (action === 'account') return jumpToSetting('manual_account', 'cloudflare')
      focusCredential()
    }
    return { ...props, onLockAction, lockActionLabel: t(actionLabelKey || ('resolve_' + action)) }
  }
  return { savedToken, report, checking, failure, wizard, openWizard, openStaticWizard, checkToken, matrix, gate,
    hydrate, locked, reason, accounts, selection, manual, manualId, focusCredential }
}
