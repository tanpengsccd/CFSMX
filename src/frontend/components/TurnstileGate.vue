<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTheme } from '../composables/useTheme.js'
import { getStandaloneUrl, isEmbeddedFrame } from '../utils/embed.js'
import { t } from '../utils/i18n.js'
import { loadTurnstileScript, setStoredTurnstileToken } from '../utils/turnstile.js'

const props = defineProps({
  siteKey: { type: String, required: true },
  baseUrl: { type: String, required: true }
})

const emit = defineEmits(['verified'])

const { isDark } = useTheme()
const containerRef = ref(null)
const hasError = ref(false)
const errorMsg = computed(() => (hasError.value ? t('turnstileError') : ''))
const standaloneUrl = isEmbeddedFrame() ? getStandaloneUrl(window.location) : ''
let widgetId = null
let timer = null
let attempt = 0

const cleanup = () => {
  attempt++
  clearTimeout(timer)
  if (widgetId !== null) {
    try { window.turnstile.remove(widgetId) } catch {}
    widgetId = null
  }
}

const mountWidget = async () => {
  cleanup()
  const current = attempt
  hasError.value = false
  let submitted = false
  const fail = () => {
    if (current !== attempt) return
    cleanup()
    hasError.value = true
  }
  try {
    const turnstile = await loadTurnstileScript()
    await nextTick()
    if (current !== attempt || !containerRef.value) return
    // A sandboxed widget may never invoke even its error callback.
    timer = setTimeout(fail, 60_000)
    widgetId = turnstile.render(containerRef.value, {
      sitekey: props.siteKey,
      theme: isDark.value ? 'dark' : 'light',
      callback(token) {
        if (current !== attempt || submitted) return
        submitted = true
        clearTimeout(timer)
        setStoredTurnstileToken(token, props.baseUrl)
        emit('verified', token, fail)
      },
      'error-callback': fail,
      'expired-callback': fail,
      'timeout-callback': fail
    })
  } catch {
    fail()
  }
}

onMounted(mountWidget)
onBeforeUnmount(cleanup)
</script>

<template>
  <div class="mx-auto my-14 max-w-md px-4">
    <div class="emerald-surface space-y-4 rounded-2xl border border-emerald-500/25 p-6 text-center shadow-lg">
      <div class="mx-auto flex size-11 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
        <Icon icon="tabler:shield-check" width="24" height="24" />
      </div>
      <div class="space-y-1">
        <h2 class="text-base font-bold text-foreground">{{ t('turnstileTitle') }}</h2>
        <p class="text-xs leading-relaxed text-muted-foreground">{{ t('turnstileDesc') }}</p>
      </div>
      <div ref="containerRef" class="flex min-h-[66px] items-center justify-center" />
      <div v-if="errorMsg" class="space-y-2">
        <p role="alert" class="text-xs text-rose-600 dark:text-rose-400">{{ errorMsg }}</p>
        <button
          type="button"
          class="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
          @click="mountWidget"
        >
          {{ t('retryVerification') }}
        </button>
        <a
          v-if="standaloneUrl"
          :href="standaloneUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="block text-xs font-semibold text-emerald-700 underline dark:text-emerald-400"
        >
          {{ t('openStandalone') }}
        </a>
      </div>
    </div>
  </div>
</template>
