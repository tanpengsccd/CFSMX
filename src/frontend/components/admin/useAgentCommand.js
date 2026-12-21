import { computed, onScopeDispose, ref, watch } from 'vue'
import { adminPost, copyTextToClipboard } from '../../utils/adminApi.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { t } from './i18n.js'

// WebKit 要求在点击手势内启动写入。降级时复用同一请求，避免重复取密。
async function copyGeneratedText(command, isCurrent) {
  if (globalThis.ClipboardItem && globalThis.navigator?.clipboard?.write) {
    const blob = command.then(text => {
      if (!text || !isCurrent()) throw new Error('Command unavailable')
      return new Blob([text], { type: 'text/plain' })
    })
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
      return true
    } catch {
      await blob.catch(() => {})
    }
  }
  const text = await command
  return !!text && isCurrent() && copyTextToClipboard(text)
}

export function useAgentCommand(props, options, blocked) {
  const preview = ref('')
  const error = ref('')
  const copying = ref(false)
  const copied = ref(false)
  const commandLock = computed(() => blocked.value || error.value || (!preview.value ? t('loading') : ''))
  let revision = 0
  let timer, reset
  function invalidate() {
    revision++
    clearTimeout(timer)
    clearTimeout(reset)
    copied.value = copying.value = false
    error.value = preview.value = ''
  }
  onScopeDispose(invalidate)
  const request = computed(() => {
    const params = options()
    const apiIndex = props.apiIndex
    if (!params || blocked.value) return null
    return { apiIndex, payload: {
      action: 'get_agent_install_command',
      panelOrigin: getApiBaseByIndex(apiIndex), ...params
    } }
  })
  const refresh = () => {
    invalidate()
    if (!request.value) return
    const current = revision
    const { payload, apiIndex } = request.value
    timer = setTimeout(async () => {
      const { data } = await adminPost({ ...payload, reveal: false }, apiIndex)
      if (revision !== current) return
      // 卸载命令不含密钥，后端固定返回 masked=false。
      if (!data?.success || !data.command || (!payload.uninstall && data.masked !== true)) {
        error.value = t('commandError')
      } else if (data.command.includes('<API_SECRET>')) {
        error.value = t('missingSecret')
      } else {
        preview.value = data.command
      }
    }, 180)
  }
  watch(request, refresh, { immediate: true, flush: 'sync' })

  async function copyCmd() {
    if (!request.value || copying.value || commandLock.value) return
    const current = revision
    const { payload, apiIndex } = request.value
    copying.value = true
    copied.value = false
    try {
      const command = adminPost({ ...payload, reveal: true }, apiIndex).then(({ data }) =>
        data?.success && data.masked === false ? data.command : '')
      const ok = await copyGeneratedText(command, () => current === revision)
      if (current !== revision) return
      if (!ok) return showAdminToast(t('commandError'), 'error')
      copied.value = true
      clearTimeout(reset)
      reset = setTimeout(() => { copied.value = false }, 1600)
    } finally {
      if (current === revision) copying.value = false
    }
  }
  return { preview, commandLock, error, refresh, copying, copied, copyCmd }
}
