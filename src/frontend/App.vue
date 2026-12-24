<script setup>
import { staticMode } from './utils/staticMode.js'
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppFooter from './components/AppFooter.vue'
import AppHeader from './components/AppHeader.vue'
import TurnstileGate from './components/TurnstileGate.vue'
import { useAdminSession } from './composables/useAdminSession.js'
import { applyServerClientDefaults } from './composables/useClientPreferences.js'
import { applyServerPerfDefaults } from './composables/usePerformanceSettings.js'
import { applyDefaultTheme, applyEmbedThemeOverride, useTheme } from './composables/useTheme.js'
import { applyServerThemeOptions } from './composables/useThemeOptions.js'
import { exchangeTurnstileToken, loadSiteConfigsOnce, normalizeLiveSocketTimeoutMinutes, resetConfigCache } from './utils/api.js'
import { getInitialTitle, hasMultipleApiBases } from './utils/config.js'
import { DEFAULT_SITE_TITLE } from './utils/constants.js'
import {
  EMBED_MSG_CLOSE,
  readEmbedParentMessage,
  EMBED_MSG_PING,
  EMBED_MSG_READY,
  EMBED_MSG_THEME,
  getStandaloneUrl,
  isAdminEmbedBlocked,
  isEmbeddedFrame,
  normalizeEmbedTheme,
  parseEmbedParams,
  postToEmbedParent
} from './utils/embed.js'
import { registerTurnstileChallengeHandler } from './utils/http.js'
import { applyDefaultLanguage, t } from './utils/i18n.js'
import { isTruthyConfig, shouldRequireVisitorTurnstile } from './utils/turnstile.js'

// Lazy-loaded Admin Sidebar & Cmd+K Palette (zero JS downloaded for unauthenticated visitors!)
const AdminSessionDialogs = defineAsyncComponent(() => import('./components/admin/AdminSessionDialogs.vue'))
const AdminSidebar = defineAsyncComponent(() => import('./components/admin/AdminSidebar.vue'))
const SettingsCommandPalette = defineAsyncComponent(() => import('./components/admin/SettingsCommandPalette.vue'))

useTheme()

const route = useRoute()
const router = useRouter()
const {
  sidebarExpanded,
  mobileSidebarOpen,
  settingsPaletteOpen,
  visitorPreviewMode,
  selectedApiIndex,
  canLeaveSettings,
  toastState,
  navigateAdmin
} = useAdminSession()

const configLoaded = ref(false)
const configError = ref('')
const isPublicSite = ref(true)
const siteConfigs = ref([])
const visitorOnly = computed(() => staticMode || siteConfigs.value.some(site => site.data?.visitor_only === true))
const loginConfig = computed(() => siteConfigs.value[selectedApiIndex.value]?.data)
const turnstileSiteKey = computed(() => String(loginConfig.value?.turnstile_site_key || '').trim())
const turnstileLoginEnabled = computed(() =>
  isTruthyConfig(loginConfig.value?.turnstile_login_enabled) || isTruthyConfig(loginConfig.value?.turnstile_enabled)
)
const siteTitle = ref(getInitialTitle() || DEFAULT_SITE_TITLE)
const serverVersion = ref('')
const isLoggedIn = ref(false)
const wsTimeoutMinutes = ref(0)
const wsStatus = ref('disconnected')
const probeNameConfig = ref({})
const routeRefreshKey = ref(0)
const embedAllowedOrigins = ref([])
const adminEmbedAllowedOrigins = ref([])
const embeddedFrame = isEmbeddedFrame()
const embedParams = computed(() => parseEmbedParams(route.query))
const embedMode = computed(() => embedParams.value.embed)
const isAdminRoute = computed(() => route.path === '/admin' || route.path.startsWith('/admin/'))
const adminEmbedBlocked = computed(() =>
  isAdminEmbedBlocked({
    embedded: embeddedFrame,
    isAdminRoute: isAdminRoute.value,
    adminEmbedOrigins: adminEmbedAllowedOrigins.value
  })
)

const activeEmbedOrigins = computed(() =>
  isAdminRoute.value ? adminEmbedAllowedOrigins.value : embedAllowedOrigins.value
)

const notifyEmbedReady = (extra = {}) => {
  if (!embeddedFrame) return
  postToEmbedParent(
    {
      type: EMBED_MSG_READY,
      embed: embedMode.value,
      route: route.path,
      ...extra
    },
    activeEmbedOrigins.value
  )
}

const openStandaloneCurrentUrl = () => {
  if (typeof window === 'undefined') return
  const url = getStandaloneUrl(window.location, true)
  if (url) window.open(url, '_blank', 'noopener,noreferrer')
}

const setWsStatus = (status) => {
  wsStatus.value = status
}

const applyConfigResults = (configs) => {
  const valid = configs.filter(c => c.data)
  if (valid.length === 0) {
    configError.value = configs[0]?.error || t('loadError')
    return false
  }

  const primary = valid[0].data
  serverVersion.value = valid.map(c => c.data.version).filter(Boolean).join(' / ')
  wsTimeoutMinutes.value = normalizeLiveSocketTimeoutMinutes(primary.frontend_ws_timeout_minutes)
  siteConfigs.value = [...configs]
  isLoggedIn.value = !visitorOnly.value && valid.some(c => Boolean(c.data.authorization))
  if (visitorOnly.value && isAdminRoute.value) router.replace('/')
  embedAllowedOrigins.value = Array.isArray(primary.embed_allowed_origins) ? primary.embed_allowed_origins : []
  adminEmbedAllowedOrigins.value = Array.isArray(primary.admin_embed_allowed_origins) ? primary.admin_embed_allowed_origins : []

  // Title, theme, language, and probe labels strictly driven by /api/config
  if (!hasMultipleApiBases() && primary.site_title) {
    siteTitle.value = primary.site_title
    document.title = primary.site_title
  }
  applyDefaultTheme(primary.preferred_theme)
  if (embedParams.value.theme) {
    applyEmbedThemeOverride(embedParams.value.theme)
  }
  applyDefaultLanguage(primary.default_language)

  applyServerThemeOptions(primary.theme_options)
  applyServerClientDefaults(primary.theme_options, valid[0].baseUrl)
  applyServerPerfDefaults(primary.theme_options)

  probeNameConfig.value = {
    custom_ct_name: primary.custom_ct_name || '电信',
    custom_cu_name: primary.custom_cu_name || '联通',
    custom_cm_name: primary.custom_cm_name || '移动',
    custom_bd_name: primary.custom_bd_name || 'BGP',
    node_1_name: primary.node_1_name || 'Node 1',
    node_2_name: primary.node_2_name || 'Node 2',
    node_3_name: primary.node_3_name || 'Node 3',
    node_4_name: primary.node_4_name || 'Node 4'
  }

  // Private site check: route in-SPA to /admin login without infinite reload loop!
  isPublicSite.value = visitorOnly.value || isTruthyConfig(primary.is_public)
  if (!isPublicSite.value && !isLoggedIn.value && !isAdminRoute.value) {
    router.replace('/admin').catch(() => {})
  }

  return true
}

// A detail route consumes just one API. The merged dashboard can require
// several independent challenges, each with its own site key and token.
const challengeSite = computed(() => {
  if (staticMode) return null
  const sites = siteConfigs.value
  const required = site => shouldRequireVisitorTurnstile({
    configLoaded: configLoaded.value,
    turnstileEnabled: isTruthyConfig(site?.data?.turnstile_enabled),
    turnstileVerified: site?.data?.verified === true,
    isAdminRoute: isAdminRoute.value,
    isPublicSite: isPublicSite.value,
    isLoggedIn: isLoggedIn.value
  })
  const detail = route.name === 'server-detail'
  const index = Number.parseInt(route.query.apiIndex, 10)
  const preferred = sites[index] || sites[detail ? 0 : selectedApiIndex.value]
  if (required(preferred)) return preferred
  return detail ? null : sites.find(required)
})

const challengeKey = computed(() => String(challengeSite.value?.data?.turnstile_site_key || '').trim())
const effectiveConfigError = computed(() =>
  configError.value || (challengeSite.value && !challengeKey.value
    ? 'Turnstile is enabled but site key is missing.'
    : '')
)

const bootstrap = async () => {
  configError.value = ''
  // Wait for the initial hash before a private-site redirect can discard its query.
  const [configs] = await Promise.all([loadSiteConfigsOnce(), router.isReady()])
  configLoaded.value = applyConfigResults(configs)
}

const retryConfig = () => {
  resetConfigCache()
  return bootstrap()
}

const onAdminLoggedIn = async () => {
  if (staticMode) return
  resetConfigCache()
  visitorPreviewMode.value = false
  if (!route.query.tab) navigateAdmin('servers')
  await bootstrap()
  isLoggedIn.value = true
  routeRefreshKey.value += 1
}

const onAdminLogout = async () => {
  if (staticMode || !await canLeaveSettings()) return
  try {
    const { adminLogout } = await import('./utils/adminApi.js')
    await adminLogout(selectedApiIndex.value || 0)
  } catch {
    // ignore
  }
  isLoggedIn.value = false
  visitorPreviewMode.value = false
  resetConfigCache()
  await bootstrap()
  routeRefreshKey.value += 1
}

provide('appState', {
  isLoggedIn,
  visitorOnly,
  siteTitle,
  turnstileSiteKey,
  turnstileLoginEnabled,
  wsTimeoutMinutes,
  wsStatus,
  setWsStatus,
  serverVersion,
  probeNameConfig,
  embedMode,
  notifyEmbedReady,
  onAdminLoggedIn,
  onAdminLogout
})

const handleTurnstileVerified = async (token, fail) => {
  const site = challengeSite.value
  if (!site || !(await exchangeTurnstileToken(site.apiIndex, token))) {
    fail()
    return
  }
  applyConfigResults(await loadSiteConfigsOnce())
  if (!challengeSite.value && !isAdminRoute.value) routeRefreshKey.value += 1
}

registerTurnstileChallengeHandler(apiIndex => {
  if (isAdminRoute.value) return
  const site = siteConfigs.value[apiIndex]
  if (site?.data) {
    site.data.verified = false
    site.data.turnstile_enabled = true
  }
})

watch(
  () => route.path,
  () => {
    if (configLoaded.value && !isPublicSite.value && !isLoggedIn.value && !isAdminRoute.value) {
      router.replace('/admin').catch(() => {})
    }
  }
)

watch(
  () => embedParams.value.theme,
  (nextTheme) => {
    if (nextTheme) {
      applyEmbedThemeOverride(nextTheme)
    }
  },
  { immediate: true }
)

const handleParentMessage = (event) => {
  const msg = readEmbedParentMessage(event, activeEmbedOrigins.value)
  if (!msg) return
  const { type } = msg
  if (type === EMBED_MSG_THEME) {
    const next = normalizeEmbedTheme(msg.theme)
    if (next) applyEmbedThemeOverride(next)
  } else if (type === EMBED_MSG_PING) {
    notifyEmbedReady()
  }
}

const handleEmbedKeydown = (e) => {
  if (!embeddedFrame || !embedMode.value || e.key !== 'Escape') return
  const tag = String(e.target?.tagName || '').toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return
  postToEmbedParent({ type: EMBED_MSG_CLOSE }, activeEmbedOrigins.value)
}

onMounted(() => {
  if (embeddedFrame) {
    window.addEventListener('message', handleParentMessage)
    window.addEventListener('keydown', handleEmbedKeydown)
  }
  bootstrap().then(() => {
    if (showApp.value) {
      notifyEmbedReady()
    }
  })
})

onBeforeUnmount(() => {
  registerTurnstileChallengeHandler(null)
  if (embeddedFrame) {
    window.removeEventListener('message', handleParentMessage)
    window.removeEventListener('keydown', handleEmbedKeydown)
  }
})

const showApp = computed(() => configLoaded.value && !challengeSite.value && !effectiveConfigError.value && !adminEmbedBlocked.value)
const showAdminChrome = computed(() => !embedMode.value && showApp.value && isLoggedIn.value && !visitorPreviewMode.value)
</script>

<template>
  <div class="relative flex min-h-screen supports-[height:100dvh]:min-h-dvh flex-col">
    <div class="emerald-ambient pointer-events-none fixed inset-x-0 top-0 -z-10 h-80" />

    <!-- Main Workspace Shell (shifts cleanly for 60px rail / 240px sidebar on desktop) -->
    <div
      class="flex min-h-screen supports-[height:100dvh]:min-h-dvh min-w-0 flex-1 flex-col"
      :inert="showAdminChrome && (mobileSidebarOpen || settingsPaletteOpen)"
      :class="showAdminChrome ? (sidebarExpanded ? 'md:pl-[240px]' : 'md:pl-[60px]') : ''"
    >
      <AppHeader
        v-if="!embedMode"
        :site-title="siteTitle"
        :visitor-only="!configLoaded || visitorOnly"
        :is-logged-in="isLoggedIn"
        :ws-status="wsStatus"
        :show-admin-chrome="showAdminChrome"
      />

      <!-- Embedded /#/admin Guard (blocks hash-route bypass unless admin allowlist permits parent origin) -->
      <div
        v-if="adminEmbedBlocked"
        class="mx-auto my-14 max-w-lg px-4"
      >
        <div class="emerald-surface space-y-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-5 text-xs">
          <div class="flex items-center gap-2 font-semibold text-amber-600 dark:text-amber-300">
            <Icon icon="tabler:shield-lock" width="18" height="18" />
            <span>{{ t('adminEmbedBlockedTitle') }}</span>
          </div>
          <p class="text-muted-foreground">{{ t('adminEmbedBlockedDesc') }}</p>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
            @click="openStandaloneCurrentUrl"
          >
            <Icon icon="tabler:external-link" width="14" height="14" />
            <span>{{ t('openInNewTab') }}</span>
          </button>
        </div>
      </div>

      <!-- Turnstile Verification Gate (only when turnstile_enabled === true && !verified) -->
      <TurnstileGate
        v-else-if="challengeSite && challengeKey"
        :key="challengeSite.apiIndex"
        :site-key="challengeKey"
        :base-url="challengeSite.baseUrl"
        @verified="handleTurnstileVerified"
      />

      <!-- Exposed Config Load Error -->
      <div
        v-else-if="effectiveConfigError"
        class="mx-auto my-14 max-w-lg px-4"
      >
        <div class="emerald-surface space-y-3 rounded-xl border border-rose-500/35 bg-rose-500/8 p-5 text-xs">
          <div class="flex items-center gap-2 font-semibold text-rose-500">
            <Icon icon="tabler:alert-circle" width="18" height="18" />
            <span>{{ t('loadError') }}: {{ effectiveConfigError }}</span>
          </div>
          <p class="text-muted-foreground">{{ t('corsHint') }}</p>
          <button
            type="button"
            class="rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
            @click="retryConfig"
          >
            {{ t('retry') }}
          </button>
        </div>
      </div>

      <!-- Active Route -->
      <router-view v-else-if="showApp" :key="routeRefreshKey" />

      <!-- Initial Config Loading -->
      <div v-else class="flex flex-1 items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
        <Icon icon="tabler:loader-2" width="22" height="22" class="animate-spin text-emerald-500" />
        <span>{{ t('loading') }}</span>
      </div>

      <AppFooter v-if="!embedMode" :server-version="serverVersion" />
    </div>

    <!-- Lazy-Mounted Gen-2 Collapsible Left Sidebar & Cmd+K Settings Search -->
    <AdminSessionDialogs v-if="showApp && isLoggedIn && !visitorPreviewMode" />
    <AdminSidebar
      v-if="showAdminChrome"
      :site-title="siteTitle"
      @logout="onAdminLogout"
    />
    <SettingsCommandPalette v-if="showAdminChrome" />

    <!-- Global Emerald Admin Toast Notification -->
    <Transition name="fade">
      <div
        v-if="toastState.message"
        role="status"
        class="admin-toast fixed bottom-5 right-5 z-[60] flex max-w-[min(24rem,calc(100vw-40px))] items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg"
        :class="toastState.type === 'error'
          ? 'border-rose-500/40 bg-rose-50 text-rose-900 dark:bg-rose-950/95 dark:text-rose-200'
          : 'border-emerald-500/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/95 dark:text-emerald-200'"
      >
        <Icon
          :icon="toastState.type === 'error' ? 'tabler:alert-circle' : 'tabler:circle-check'"
          width="16"
          height="16"
          class="shrink-0"
        />
        <span class="min-w-0 wrap-anywhere">{{ toastState.message }}</span>
      </div>
    </Transition>
  </div>
</template>
