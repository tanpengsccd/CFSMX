import { computed, onScopeDispose, ref } from 'vue'
import { adminPost, saveChangedSettings } from '../../utils/adminApi.js'
import { showAdminToast, useAdminSession } from '../../composables/useAdminSession.js'
import { parseVisitorOnlyHosts } from '../../../shared/visitorHost.js'
import { isSecretMaskSentinel } from '../../../shared/secretMask.js'
import { t } from './i18n.js'

export function useCloudflareActions({ form, baseline, apiIndex, saving, locked, matrix, confirmDialog }) {
  const { adminGlobalDdnsEnabled } = useAdminSession()
  const visitorHosts = computed(() => parseVisitorOnlyHosts(baseline.value?.visitor_only_hosts))
  const includeVisitorHosts = ref(true)
  const scope = ref('login')
  const turnstileOn = computed(() => form.turnstile_enabled || form.turnstile_login_enabled)
  const setupError = ref('')
  const needsPermission = ref(false)
  let disposed = false
  onScopeDispose(() => { disposed = true })
  function resetActions() {
    includeVisitorHosts.value = true
    scope.value = form.turnstile_enabled ? 'global' : 'login'
    setupError.value = ''
    needsPermission.value = false
  }
  async function run(feature, work) {
    if (disposed || saving.value || locked.value || !matrix.value.gates[feature].ready) return
    saving.value = true
    try {
      await work()
    } finally {
      saving.value = false
    }
  }
  function setDns(key, enabled) {
    return run('dns', async () => {
      const res = await saveChangedSettings({ [key]: String(enabled) }, apiIndex)
      if (disposed) return
      if (!res.data?.success) return showAdminToast(res.message || res.error || t('loadError'), 'error')
      form[key] = enabled
      if (key === 'cf_dns_enabled') adminGlobalDdnsEnabled.value = enabled
      showAdminToast(t('settingsSavedToast'), 'success')
    })
  }
  function changeScope(next) {
    if (scope.value === next) return
    if (!turnstileOn.value) scope.value = next
    else return setup(next)
  }
  function setup(next = scope.value) {
    return run('turnstile', async () => {
      setupError.value = ''
      needsPermission.value = false
      const res = await adminPost({
        action: 'turnstile_auto_setup', mode: 'managed', persist: true, scope: next,
        includeVisitorHosts: baseline.value?.static_visitor_mode !== 'static' && visitorHosts.value.length > 0 && includeVisitorHosts.value
      }, apiIndex, { timeoutMs: 60000 })
      if (disposed) return
      const data = res.data
      if (!data?.success || !data.persisted || !data.sitekey || !isSecretMaskSentinel(data.secretMasked)) {
        needsPermission.value = (res.code || data?.code) === 'turnstile_permission_denied'
        setupError.value = res.message || data?.message || t('cfTurnstileSetupFailed')
        return
      }
      form.turnstile_site_key = data.sitekey
      form.turnstile_secret_key = data.secretMasked
      form.turnstile_managed_widget = data.managedWidget || { domains: data.domains }
      form.turnstile_login_enabled = true
      scope.value = data.scope || next
      form.turnstile_enabled = scope.value === 'global'
      showAdminToast(t('settingsSavedToast'), 'success')
    })
  }
  function toggleTurnstile(enabled) {
    if (enabled) return setup()
    return run('turnstile', async () => {
      const res = await adminPost({ action: 'turnstile_inspect_widget' }, apiIndex)
      if (disposed) return
      const info = res.data
      if (!info?.success || info.sitekey !== form.turnstile_site_key) {
        return showAdminToast(res.message || t('inspectFailed'), 'error')
      }
      const target = [info.sitekey, ...(info.domains || [])].join('\n')
      const warning = [
        info.otherDomains?.length && t('sharedWidget') + ' ' + info.otherDomains.join(', '),
        !info.remoteChecked && t('remoteUnknown')
      ].filter(Boolean).join('\n')
      if (!await confirmDialog.value.confirm(t('deleteWidget'), target, t('deleteWidgetImpact'), 'DELETE', warning) || disposed) return
      const remove = forceLocalOnly => adminPost({ action: 'turnstile_disable_and_delete', forceLocalOnly }, apiIndex)
      let result = await remove(false)
      if (disposed) return
      if (result.data?.remoteDeleteFailed && result.data.canForceLocalOnly) {
        if (!await confirmDialog.value.confirm(t('localOnly'), target, t('localOnlyImpact'), '', result.data.message) || disposed) return
        result = await remove(true)
      }
      if (disposed) return
      if (!result.data?.success) return showAdminToast(result.data?.message || result.message || t('loadError'), 'error')
      form.turnstile_enabled = form.turnstile_login_enabled = false
      form.turnstile_site_key = form.turnstile_secret_key = ''
      form.turnstile_managed_widget = null
      resetActions()
      showAdminToast(t('settingsSavedToast'), 'success')
    })
  }
  return { setDns, visitorHosts, includeVisitorHosts, scope, turnstileOn, setupError,
    needsPermission, changeScope, setup, toggleTurnstile, resetActions }
}
