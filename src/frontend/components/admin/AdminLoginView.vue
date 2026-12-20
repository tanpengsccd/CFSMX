<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAdminSession } from '../../composables/useAdminSession.js'
import { useTheme } from '../../composables/useTheme.js'
import { adminLogin, adminPost, loginErrorKey } from '../../utils/adminApi.js'
import { getApiBases, hasMultipleApiBases } from '../../utils/config.js'
import { getCachedSiteConfigs } from '../../utils/api.js'
import { canPreparePasskey, createPasskeyLoginOptions } from '../../utils/passkeyLogin.js'
import { safeStorage } from '../../utils/safeStorage.js'
import { startAuthentication, WebAuthnAbortService } from '@simplewebauthn/browser'
import { STORAGE } from '../../utils/constants.js'
import { t } from '../../utils/i18n.js'
import { loadTurnstileScript } from '../../utils/turnstile.js'

const props = defineProps({
  siteTitle: { type: String, default: 'CFSMX' },
  turnstileSiteKey: { type: String, default: '' },
  turnstileLoginEnabled: { type: Boolean, default: false }
})

const emit = defineEmits(['logged-in'])

const { selectedApiIndex } = useAdminSession()
const { isDark } = useTheme()
const apiBases = computed(() => getApiBases())
const multiSite = computed(() => hasMultipleApiBases())

const username = ref('')
const password = ref('')
const showPassword = ref(false)
const loading = ref(false)
const errorKey = ref('')
const errorMsg = computed(() => (errorKey.value ? t(errorKey.value) : ''))
const passkeyStatus = ref('')
const passkeySupported = computed(() =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && apiBases.value[selectedApiIndex.value] === window.location.origin
)
const requiresTurnstile = computed(() => Boolean(props.turnstileLoginEnabled && props.turnstileSiteKey))
const turnstileToken = ref('')
let turnstileWidgetId = null
let widgetGeneration = 0
let loginGeneration = 0
const options = createPasskeyLoginOptions(async () => {
  const res = await adminPost({ action: 'passkey_login_options' }, selectedApiIndex.value, {
    includeAuth: false, triggerTurnstileHandler: false,
    extraHeaders: turnstileToken.value ? { 'X-Turnstile-Token': turnstileToken.value } : null
  })
  if (!res.data?.options || !res.data?.challengeId) throw res
  return res.data
})
function prepareLogin() {
  const config = getCachedSiteConfigs()?.[selectedApiIndex.value]?.data
  if (!loading.value && !props.turnstileLoginEnabled && canPreparePasskey(config)) {
    options.prepare().catch(() => {})
  }
}
function resetLogin() {
  loginGeneration++
  options.clear()
  if (passkeyStatus.value === 'verifying') WebAuthnAbortService.cancelCeremony()
  loading.value = false
  passkeyStatus.value = password.value = errorKey.value = ''
}
watch(() => [selectedApiIndex.value, props.turnstileLoginEnabled, props.turnstileSiteKey], resetLogin, { flush: 'sync' })

const cleanupLoginTurnstile = () => {
  widgetGeneration++
  if (turnstileWidgetId !== null && typeof window !== 'undefined' && window.turnstile) {
    try { window.turnstile.remove(turnstileWidgetId) } catch {}
  }
  turnstileWidgetId = null
  turnstileToken.value = ''
}

const resetLoginTurnstile = () => {
  turnstileToken.value = ''
  if (turnstileWidgetId !== null && typeof window !== 'undefined' && window.turnstile) {
    try { window.turnstile.reset(turnstileWidgetId) } catch {}
  }
}

const renderLoginTurnstile = async () => {
  cleanupLoginTurnstile()
  if (!requiresTurnstile.value) return
  const generation = widgetGeneration
  const updateToken = (token) => {
    if (generation === widgetGeneration) turnstileToken.value = token
  }
  try {
    await loadTurnstileScript()
    await nextTick()
    const el = document.getElementById('emerald-admin-login-turnstile')
    if (generation !== widgetGeneration || !el || !window.turnstile) return
    el.innerHTML = ''
    turnstileWidgetId = window.turnstile.render('#emerald-admin-login-turnstile', {
      sitekey: props.turnstileSiteKey,
      theme: isDark.value ? 'dark' : 'light',
      callback: updateToken,
      'expired-callback': () => updateToken(''),
      'error-callback': () => updateToken('')
    })
  } catch {
    // ignore
  }
}

onMounted(() => {
  renderLoginTurnstile()
})

watch(
  () => [props.turnstileLoginEnabled, props.turnstileSiteKey, selectedApiIndex.value],
  () => {
    renderLoginTurnstile()
  }
)

onBeforeUnmount(() => {
  resetLogin()
  cleanupLoginTurnstile()
})

const handleSubmit = async () => {
  if (loading.value) return
  errorKey.value = ''
  if (requiresTurnstile.value && !turnstileToken.value) {
    errorKey.value = 'turnstileRequiredHint'
    return
  }
  loading.value = true
  const generation = loginGeneration
  try {
    const res = await adminLogin({
      username: username.value.trim(),
      password: password.value,
      turnstile_token: turnstileToken.value
    }, selectedApiIndex.value, () => generation === loginGeneration)
    if (generation !== loginGeneration) return
    if (res.error || !res.data?.token) {
      errorKey.value = loginErrorKey(res)
      if (requiresTurnstile.value) resetLoginTurnstile()
      return
    }
    emit('logged-in', res.data.token)
  } finally {
    if (generation === loginGeneration) loading.value = false
  }
}

const handlePasskeyLogin = async () => {
  if (loading.value || !passkeySupported.value) return
  errorKey.value = ''
  if (requiresTurnstile.value && !turnstileToken.value) {
    errorKey.value = 'turnstileRequiredHint'
    return
  }
  loading.value = true
  const apiIndex = selectedApiIndex.value
  const generation = loginGeneration
  passkeyStatus.value = 'preparing'
  try {
    let prepared = options.take()
    if (!prepared) {
      await options.prepare()
      if (generation !== loginGeneration) return
      prepared = options.take()
    }
    if (!prepared) throw new Error('Expired challenge')
    passkeyStatus.value = 'verifying'
    const credential = await startAuthentication({ optionsJSON: prepared.options })
    if (generation !== loginGeneration) return
    const challengeId = prepared.challengeId
    const verifyRes = await adminPost({
      action: 'passkey_login_verify',
      challengeId,
      credential
    }, apiIndex, { includeAuth: false, triggerTurnstileHandler: false })
    if (generation !== loginGeneration) return
    if (verifyRes.error || !verifyRes.data?.token) {
      errorKey.value = loginErrorKey(verifyRes, true)
      if (requiresTurnstile.value) resetLoginTurnstile()
      return
    }
    safeStorage.setItem(STORAGE.JWT_TOKEN, verifyRes.data.token)
    emit('logged-in', verifyRes.data.token)
  } catch (err) {
    if (generation !== loginGeneration) return
    if (err?.name !== 'AbortError') {
      errorKey.value = loginErrorKey(err, true)
    }
    if (requiresTurnstile.value) resetLoginTurnstile()
  } finally {
    if (generation === loginGeneration) {
      loading.value = false
      passkeyStatus.value = ''
    }
  }
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 py-14">
    <div class="emerald-surface rounded-2xl border border-border bg-card p-6 shadow-lg sm:p-7">
      <div class="mb-6 flex flex-col items-center text-center">
        <div class="mb-3 flex size-12 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
          <Icon icon="tabler:shield-lock" width="26" height="26" />
        </div>
        <h1 class="text-lg font-bold tracking-tight text-foreground">{{ siteTitle }} · {{ t('adminLoginTitle') }}</h1>
        <p class="mt-1 max-w-[260px] text-xs leading-relaxed text-muted-foreground">{{ t('adminLoginSubtitle') }}</p>
      </div>

      <form class="space-y-4" @submit.prevent="handleSubmit">
        <div v-if="multiSite">
          <label class="mb-1.5 block text-xs font-medium text-foreground">{{ t('adminSiteSelector') }}</label>
          <select
            v-model.number="selectedApiIndex"
            :disabled="loading"
            class="cf-select h-9 w-full rounded-lg border border-input bg-background pl-3 text-xs text-foreground focus:border-emerald-500 focus:outline-none"
          >
            <option v-for="(base, idx) in apiBases" :key="idx" :value="idx" class="bg-popover text-popover-foreground">
              [{{ idx }}] {{ base }}
            </option>
          </select>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-foreground">{{ t('adminUsername') }}</label>
          <input
            v-model="username"
            type="text"
            name="username"
            autocomplete="username"
            required
            placeholder="admin"
            class="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
          >
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-foreground">{{ t('adminPassword') }}</label>
          <div class="relative">
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              name="password"
              autocomplete="current-password"
              required
              class="h-9 w-full rounded-lg border border-input bg-background pl-3 pr-9 text-sm text-foreground focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
            <button
              type="button"
              :title="showPassword ? t('hidePassword') : t('showPassword')"
              :aria-label="showPassword ? t('hidePassword') : t('showPassword')"
              class="absolute right-2 top-1/2 inline-flex -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground"
              @click="showPassword = !showPassword"
            >
              <Icon :icon="showPassword ? 'tabler:eye-off' : 'tabler:eye'" width="16" height="16" />
            </button>
          </div>
        </div>

        <div v-if="turnstileLoginEnabled && turnstileSiteKey" class="flex justify-center pt-1">
          <div id="emerald-admin-login-turnstile" />
        </div>

        <p v-if="errorMsg" role="alert" class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
          {{ errorMsg }}
        </p>

        <button
          type="submit"
          :disabled="loading"
          class="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
        >
          <Icon v-if="loading && !passkeyStatus" icon="tabler:loader-2" width="16" height="16" class="animate-spin" />
          <span>{{ loading && !passkeyStatus ? t('adminLoggingIn') : t('adminLoginBtn') }}</span>
        </button>

        <button
          v-if="passkeySupported"
          type="button"
          :disabled="loading"
          class="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
          @focus="prepareLogin"
          @click="handlePasskeyLogin"
        >
          <Icon icon="tabler:fingerprint" width="16" height="16" class="text-emerald-600 dark:text-emerald-400" />
          <span>
            {{ passkeyStatus === 'preparing' ? t('adminPasskeyPreparing') : (passkeyStatus ? t('adminPasskeyVerifying') : t('adminPasskeyBtn')) }}
          </span>
        </button>
      </form>
    </div>
  </div>
</template>
