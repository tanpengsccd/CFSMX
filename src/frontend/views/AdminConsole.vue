<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, h, inject, nextTick, onMounted, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { settingsSections, legacySecurity } from '../components/admin/navigation.js'
import AdminLoginView from '../components/admin/AdminLoginView.vue'
import { canLeaveSettings, keepsSettings, useAdminSession } from '../composables/useAdminSession.js'
import { areAdminRouteQueriesEqual, buildAdminRouteQuery, buildConsumedTokenQuery, parseTokenPrefill, resolveAdminTab } from '../utils/adminApi.js'
import { isChunkLoadError, tryAutoReloadForChunkError } from '../utils/chunkRecovery.js'
import { t } from '../utils/i18n.js'

const AsyncChunkErrorView = {
  setup() {
    const reload = () => {
      if (typeof window !== 'undefined') window.location.reload()
    }
    return () => h('div', { class: 'mx-auto my-14 max-w-md px-4' }, [
      h('div', { class: 'emerald-surface space-y-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-5 text-xs' }, [
        h('div', { class: 'flex items-center gap-2 font-semibold text-amber-600 dark:text-amber-300' }, [
          h(Icon, { icon: 'tabler:refresh-alert', width: 18, height: 18 }),
          h('span', t('chunkLoadErrorTitle'))
        ]),
        h('p', { class: 'leading-relaxed text-muted-foreground' }, t('chunkLoadErrorDesc')),
        h('button', {
          type: 'button',
          class: 'inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700',
          onClick: reload
        }, [
          h(Icon, { icon: 'tabler:refresh', width: 14, height: 14 }),
          h('span', t('reloadPage'))
        ])
      ])
    ])
  }
}

const lazyAdminComponent = (loader) => defineAsyncComponent({
  loader,
  errorComponent: AsyncChunkErrorView,
  onError(error, retry, fail, attempts) {
    if (isChunkLoadError(error)) {
      if (tryAutoReloadForChunkError()) return
      fail()
      return
    }
    if (attempts <= 1) {
      retry()
    } else {
      fail()
    }
  }
})

const AdminSettingsView = lazyAdminComponent(() => import('../components/admin/AdminSettingsView.vue'))
const AdminApiMcpView = lazyAdminComponent(() => import('../components/admin/AdminApiMcpView.vue'))
const AdminDatabaseView = lazyAdminComponent(() => import('../components/admin/AdminDatabaseView.vue'))
const AdminThemeStoreView = lazyAdminComponent(() => import('../components/admin/AdminThemeStoreView.vue'))
const Dashboard = lazyAdminComponent(() => import('./Dashboard.vue'))

const appState = inject('appState')
const route = useRoute()
const router = useRouter()
const {
  visitorPreviewMode,
  activeAdminTab,
  activeSettingsSection,
  settingsGroupExpanded,
  selectedApiIndex,
  navigateAdmin
} = useAdminSession()

const tokenPrefill = computed(() => parseTokenPrefill(route.query))

const isLoggedIn = computed(() => Boolean(appState.isLoggedIn.value))
const showDashboard = computed(() =>
  isLoggedIn.value && (visitorPreviewMode.value || activeAdminTab.value === 'servers')
)

onBeforeRouteLeave(() => canLeaveSettings())
onBeforeRouteUpdate(to => {
  const { tab, apiIndex, edit } = to.query
  const next = resolveAdminTab(tab) || activeAdminTab.value
  if (edit || !keepsSettings(next) || (apiIndex != null && Number(apiIndex) !== selectedApiIndex.value)) {
    return canLeaveSettings()
  }
})

let syncingFromRoute = false

const syncQueryToSession = () => {
  syncingFromRoute = true
  try {
    const q = route.query || {}
    const legacy = legacySecurity(q.section, route.hash)
    if (legacy) {
      activeAdminTab.value = 'settings'
      activeSettingsSection.value = 'cloudflare'
      router.replace({query:{...q, tab:'settings', section:'cloudflare', focus:q.focus || legacy}})
      return
    }
    if (q.apiIndex !== undefined && q.apiIndex !== '') {
      const idx = Number(q.apiIndex)
      if (Number.isInteger(idx) && idx >= 0) {
        selectedApiIndex.value = idx
      }
    }
    if (q.edit) {
      activeAdminTab.value = 'servers'
      return
    }
    const tab = resolveAdminTab(q.tab)
    if (tab) {
      if (q.tab === 'api_tokens' || tokenPrefill.value) visitorPreviewMode.value = false
      activeAdminTab.value = tab
      if (tab === 'settings') settingsGroupExpanded.value = true
    }
    if (typeof q.section === 'string' && Object.hasOwn(settingsSections, q.section)) {
      activeSettingsSection.value = q.section
    }
  } finally {
    nextTick(() => {
      syncingFromRoute = false
    })
  }
}

const consumeTokenPrefill = () => {
  router.replace({
    path: '/admin',
    query: buildConsumedTokenQuery(route.query, selectedApiIndex.value)
  })
}

const syncSessionToQuery = () => {
  // 等旧入口携带 focus 的重定向完成，避免挂载时的同步覆盖目标。
  if (legacySecurity(route.query.section, route.hash)) return
  if (tokenPrefill.value && activeAdminTab.value === 'apiMcp') return
  if (syncingFromRoute || !isLoggedIn.value || route.path !== '/admin') return
  const nextQuery = buildAdminRouteQuery(route.query, {
    tab: activeAdminTab.value,
    section: activeSettingsSection.value,
    apiIndex: selectedApiIndex.value
  })
  if (!areAdminRouteQueriesEqual(route.query, nextQuery)) {
    router.replace({ path: '/admin', query: nextQuery }).catch(() => {})
  }
}

watch(() => route.fullPath, syncQueryToSession, { immediate: true })

// Keep URL hash query (?tab=...&section=...) in sync whenever admin tab or settings section changes,
// so pressing Cmd+R / F5 reloads the exact active page instead of jumping back to a stale query param.
watch([isLoggedIn, activeAdminTab, activeSettingsSection, selectedApiIndex], syncSessionToQuery)
onMounted(() => {
  nextTick(syncSessionToQuery)
})

const handleLoggedIn = async () => {
  await appState.onAdminLoggedIn?.()
}
</script>

<template>
  <!-- Unauthenticated: Emerald Light Admin Login -->
  <AdminLoginView
    v-if="!isLoggedIn"
    :site-title="appState.siteTitle?.value || 'CFSMX'"
    :turnstile-site-key="appState.turnstileSiteKey?.value || ''"
    :turnstile-login-enabled="Boolean(appState.turnstileLoginEnabled?.value)"
    @logged-in="handleLoggedIn"
  />

  <!-- Authenticated: Merged Live Servers Dashboard (or Visitor Preview) -->
  <Dashboard v-else-if="showDashboard" />

  <!-- Authenticated: Focused Single-Column Settings / API-MCP / Database / Theme Store -->
  <main v-else class="mx-auto w-full flex-1" :class="{ 'max-w-[1200px] px-4 py-5': !['settings', 'account'].includes(activeAdminTab) }">
    <Suspense>
      <template #default>
        <AdminSettingsView
          :key="selectedApiIndex"
          v-if="activeAdminTab === 'settings' || activeAdminTab === 'account'"
          :api-index="selectedApiIndex"
          @go-servers="navigateAdmin('servers')"
        />
        <AdminApiMcpView
          :key="selectedApiIndex"
          v-else-if="activeAdminTab === 'apiMcp'"
          :prefill="tokenPrefill"
          @prefilled="consumeTokenPrefill"
          :api-index="selectedApiIndex"
        />
        <AdminDatabaseView
          :key="selectedApiIndex"
          v-else-if="activeAdminTab === 'database'"
          :api-index="selectedApiIndex"
        />
        <AdminThemeStoreView
          v-else-if="activeAdminTab === 'themeStore'"
          :api-index="selectedApiIndex"
        />
      </template>
      <template #fallback>
        <div class="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
          <Icon icon="tabler:loader-2" width="20" height="20" class="animate-spin text-emerald-500" />
          <span>{{ t('loading') }}</span>
        </div>
      </template>
    </Suspense>
  </main>
</template>
