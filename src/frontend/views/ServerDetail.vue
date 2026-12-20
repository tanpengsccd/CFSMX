<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ShieldBanner from '../components/ShieldBanner.vue'
import { monitorSite, observeShield, shields } from '../utils/shieldMonitor.js'
import LiveConnectionTimeoutModal from '../components/LiveConnectionTimeoutModal.vue'
import ServerDetailContent from '../components/ServerDetailContent.vue'
import { useAdminSession } from '../composables/useAdminSession.js'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { useVisibilityLifecycle } from '../composables/useVisibilityLifecycle.js'
import { createLiveSocket, fetchServerDetail, isServerOnline } from '../utils/api.js'
import { buildAdminEntryUrl } from '../utils/config.js'
import { TIME } from '../utils/constants.js'
import { currentLang, t } from '../utils/i18n.js'
import { nodeMetrics } from '../utils/metricCatalog.js'
import { mergeServerSample } from '../utils/sampleMerge.js'
import { openUrlInNewTab, shouldOpenEditInNewTab } from '../utils/viewport.js'

// Lazy-loaded Admin Modals (zero admin JS downloaded for unauthenticated visitors!)
const EditServerModal = defineAsyncComponent(() => import('../components/admin/EditServerModal.vue'))
const QuickDdnsModal = defineAsyncComponent(() => import('../components/admin/QuickDdnsModal.vue'))
const CopyCommandModal = defineAsyncComponent(() => import('../components/admin/CopyCommandModal.vue'))
const DeleteServerModal = defineAsyncComponent(() => import('../components/admin/DeleteServerModal.vue'))

const route = useRoute()
const router = useRouter()
const appState = inject('appState')
const {
  visitorPreviewMode,
  navigateAdmin,
  setDetailBreadcrumbName,
  showAdminToast
} = useAdminSession()
const { perf } = usePerformanceSettings()

const server = ref(null)
const loading = ref(true)
const errorMsg = ref('')
const showTimeoutModal = ref(false)
const userDeclinedTimeout = ref(false)

// Admin-only lazy hydration & stacked modal state
const adminSettings = ref({})
const adminApiSecret = ref('')
const ddnsLock = ref('globalDdnsOff')
const adminGlobalDdnsEnabled = ref(false)
const adminHydrated = ref(false)
const editServerTarget = ref(null)
const editSettings = ref({})
const editHydrating = ref(false)
const ddnsBusy = ref(false)
const quickDdnsServer = ref(null)
const quickDdnsAutoEnable = ref(false)
const copyCmdServer = ref(null)
const deleteServerTarget = ref(null)

const embedMode = computed(() => Boolean(appState?.embedMode?.value))
const adminMode = computed(() => Boolean(appState.isLoggedIn.value && !visitorPreviewMode.value && !embedMode.value))

let socket = null
let pendingSample = null
let flushTimer = null
let destroyed = false
let adminApiModulePromise = null
let adminHydrateSeq = 0

const getAdminApi = () => {
  if (!adminApiModulePromise) {
    adminApiModulePromise = import('../utils/adminApi.js')
  }
  return adminApiModulePromise
}

const serverId = computed(() => String(route.params.id || '').trim())
const apiIndex = computed(() => {
  const n = Number.parseInt(route.query.apiIndex, 10)
  return Number.isInteger(n) && n >= 0 ? n : 0
})

const mergedSysConfig = computed(() => server.value?.sysConfig || {})

const observedAt = ref(Date.now())
const observedServer = computed(() => server.value && ({
  ...server.value,
  _metrics: nodeMetrics(server.value, mergedSysConfig.value, observedAt.value, currentLang.value)
}))
let boundaryTimer
const observeReport = () => {
  clearTimeout(boundaryTimer)
  observedAt.value = Date.now()
  const metrics = observedServer.value?._metrics
  if (!destroyed && metrics?.online && socket?.isConnected) {
    boundaryTimer = setTimeout(observeReport, Math.max(1, metrics.report + TIME.ONLINE_THRESHOLD_MS - observedAt.value))
  }
}

const showAdminActions = computed(() => Boolean(adminMode.value && server.value?._adminHydrated))
const ddnsStatusDotClass = computed(() => {
  const ddns = server.value?.ddns
  if (!ddns?.domain) return 'bg-slate-400/75'
  if (ddns.last_error) return 'bg-rose-500'
  if (ddns.ip_drifted) return 'bg-amber-500'
  if (ddns.enabled) return 'bg-emerald-500'
  return 'bg-slate-400/75'
})

const editUrl = computed(() =>
  server.value && adminMode.value
    ? buildAdminEntryUrl({ editServerId: server.value.id, apiIndex: apiIndex.value })
    : ''
)

const hydrateAdminData = async ({ silent = true } = {}) => {
  if (!adminMode.value || !server.value?.id || destroyed) return false
  const seq = ++adminHydrateSeq
  const targetId = String(server.value.id)
  const targetApiIndex = apiIndex.value
  try {
    const { hydrateAdminServerForEdit } = await getAdminApi()
    const hydrated = await hydrateAdminServerForEdit(server.value, targetApiIndex)
    if (destroyed || seq !== adminHydrateSeq || !adminMode.value) return false
    if (String(server.value?.id || '') !== targetId) return false
    if (hydrated.error || !hydrated.server) {
      if (!silent) showAdminToast(hydrated.error || t('loadError'), 'error')
      return false
    }
    server.value = {
      ...hydrated.server,
      sysConfig: server.value?.sysConfig || hydrated.server.sysConfig
    }
    adminSettings.value = hydrated.settings || {}
    adminApiSecret.value = hydrated.apiSecret || ''
    adminGlobalDdnsEnabled.value = Boolean(hydrated.globalDdnsEnabled)
    ddnsLock.value = hydrated.ddnsLock
    adminHydrated.value = true
    return true
  } catch (err) {
    if (!destroyed && !silent) {
      showAdminToast(err?.message || t('loadError'), 'error')
    }
    return false
  }
}

const handleOpenEdit = async () => {
  if (!server.value?.id || !adminMode.value) return
  if (shouldOpenEditInNewTab()) {
    openUrlInNewTab(editUrl.value)
    return
  }
  if (adminMode.value && server.value._adminHydrated && adminHydrated.value) {
    editSettings.value = adminSettings.value
    editServerTarget.value = server.value
    return
  }
  if (editHydrating.value) return
  editHydrating.value = true
  try {
    const { hydrateAdminServerForEdit } = await getAdminApi()
    const hydrated = await hydrateAdminServerForEdit(server.value, apiIndex.value)
    if (destroyed) return
    if (hydrated.error || !hydrated.server) {
      showAdminToast(hydrated.error || t('loadError'), 'error')
      return
    }
    editSettings.value = hydrated.settings || {}
    adminSettings.value = hydrated.settings || {}
    adminApiSecret.value = hydrated.apiSecret || ''
    adminGlobalDdnsEnabled.value = Boolean(hydrated.globalDdnsEnabled)
    ddnsLock.value = hydrated.ddnsLock
    if (adminMode.value) {
      server.value = {
        ...hydrated.server,
        sysConfig: server.value?.sysConfig || hydrated.server.sysConfig
      }
      adminHydrated.value = true
    }
    editServerTarget.value = hydrated.server
  } catch (err) {
    if (!destroyed) {
      showAdminToast(err?.message || t('loadError'), 'error')
    }
  } finally {
    editHydrating.value = false
  }
}

const handleCopyCmd = () => {
  if (!adminMode.value || !server.value?._adminHydrated) return
  copyCmdServer.value = server.value
}

const handleEditDdns = () => {
  if (!adminMode.value || !server.value?._adminHydrated) return
  quickDdnsAutoEnable.value = false
  quickDdnsServer.value = server.value
}

const handleToggleDdns = async () => {
  if (!adminMode.value || !server.value?._adminHydrated || ddnsBusy.value) return
  if (ddnsLock.value && !server.value.ddns?.enabled) return handleEditDdns()
  if (!server.value.ddns?.domain) {
    quickDdnsAutoEnable.value = true
    quickDdnsServer.value = server.value
    return
  }

  const prevDdns = { ...server.value.ddns }
  const prevEnabled = Boolean(prevDdns.enabled)
  const nextEnabled = !prevEnabled
  const nextCfg = {
    enabled: nextEnabled,
    domain: prevDdns.domain,
    record_types: prevDdns.record_types || 'both',
    proxied: Boolean(prevDdns.proxied),
    ttl: Number(prevDdns.ttl) || 1,
    zone_id: prevDdns.zone_id || ''
  }

  server.value = { ...server.value, ddns: { ...prevDdns, enabled: nextEnabled } }
  ddnsBusy.value = true
  try {
    const { adminPost } = await getAdminApi()
    const res = await adminPost({
      action: 'ddns_save',
      server_id: server.value.id,
      config: nextCfg
    }, apiIndex.value)
    if (destroyed) return
    if (res.error) {
      server.value = { ...server.value, ddns: { ...prevDdns, enabled: prevEnabled } }
      showAdminToast(res.error, 'error')
      return
    }
    if (res.data?.config) {
      server.value = { ...server.value, ddns: { ...prevDdns, enabled: nextEnabled, ...res.data.config } }
    }
    showAdminToast(t('ddnsSavedToast'), 'success')
  } finally {
    ddnsBusy.value = false
  }
}

const handleSyncDdns = async () => {
  if (!adminMode.value || !server.value?._adminHydrated || ddnsBusy.value) return
  const { matchesDdnsAddress } = await getAdminApi()
  if (ddnsLock.value || !matchesDdnsAddress(server.value)) return handleEditDdns()
  ddnsBusy.value = true
  try {
    const { adminPost } = await getAdminApi()
    const res = await adminPost({
      action: 'ddns_sync',
      server_id: server.value.id,
      force: true
    }, apiIndex.value)
    if (destroyed) return
    if (res.error || res.data?.ok === false) {
      const detail = res.data?.results?.[0]?.error || res.error || t('ddnsError')
      showAdminToast(detail, 'error')
    } else {
      const comment = res.data?.results?.[0]?.comment
      showAdminToast(comment ? `${t('ddnsSyncSuccessToast')} (${comment})` : t('ddnsSyncSuccessToast'), 'success')
    }
    await hydrateAdminData({ silent: true })
  } finally {
    ddnsBusy.value = false
  }
}

const handleDeleteServer = () => {
  if (!adminMode.value || !server.value?._adminHydrated) return
  deleteServerTarget.value = server.value
}

const handleServerDeleted = () => {
  deleteServerTarget.value = null
  router.push({
    path: '/admin',
    query: apiIndex.value ? { apiIndex: String(apiIndex.value) } : undefined
  })
}

const handleGoCloudflareSettings = () => {
  navigateAdmin('settings', 'cloudflare')
  router.push({
    path: '/admin',
    query: {
      tab: 'settings',
      section: 'cloudflare',
      ...(apiIndex.value ? { apiIndex: String(apiIndex.value) } : {})
    }
  })
}

const handleDdnsUpdated = async () => {
  await hydrateAdminData({ silent: true })
}

const handleServerSaved = async () => {
  await loadServer({ initial: false })
}

const closeSocket = () => {
  clearTimeout(boundaryTimer)
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  pendingSample = null
  if (socket) {
    try { socket.close() } catch {}
    socket = null
  }
}

const flushSample = () => {
  flushTimer = null
  if (!pendingSample || !server.value || destroyed) return
  server.value = mergeServerSample(server.value, pendingSample.metrics, pendingSample.ts)
  observeReport()
  pendingSample = null
}

const connectDetailSocket = () => {
  closeSocket()
  if (destroyed || userDeclinedTimeout.value || !serverId.value) return

  // Strictly uses subscribe=<id> on standalone detail page (theme-ai-prompt.md Section 3 Rule 2)
  const id = serverId.value
  const index = apiIndex.value
  socket = monitorSite(index, {
    read: () => fetchServerDetail(id, index).catch(err => err.shield?.active === true ? { shield: err.shield } : null),
    onSnapshot(data) {
      if (!data.id) return
      server.value = data
      observedAt.value = Date.now()
      errorMsg.value = ''
      loading.value = false
      if (adminMode.value) hydrateAdminData()
    },
    onPause() {
      clearTimeout(boundaryTimer)
      clearTimeout(flushTimer)
      flushTimer = null
      pendingSample = null
      appState.setWsStatus('shield')
    },
    connect: handlers => createLiveSocket(id, {
      ...handlers,
      timeoutMinutes: appState.wsTimeoutMinutes.value || 0,
      onBatchSample: ({ serverId: incomingId, ts, metrics }) => {
        if (String(incomingId) !== serverId.value) return
        pendingSample = pendingSample
          ? { ts, metrics: mergeServerSample(pendingSample.metrics, metrics, ts) }
          : { ts, metrics: { ...metrics } }
        if (!flushTimer) {
          const delay = Math.max(1000, Number(perf.renderThrottleMs) || 1000)
          flushTimer = setTimeout(flushSample, delay)
        }
      },
      onStatus: ({ connected, reason }) => {
        if (connected) observeReport()
        else clearTimeout(boundaryTimer)
        appState.setWsStatus(connected ? 'connected' : (reason === 'reconnecting' ? 'reconnecting' : 'disconnected'))
      },
      onTimeout: () => {
        closeSocket()
        appState.setWsStatus('disconnected')
        showTimeoutModal.value = true
      }
    }, index)
  })
}

let loadRequest = 0
const loadServer = async ({ initial = false } = {}) => {
  if (!serverId.value || document.hidden) return
  const request = ++loadRequest
  if (initial) loading.value = true
  errorMsg.value = ''
  try {
    const data = await fetchServerDetail(serverId.value, apiIndex.value)
    if (destroyed || request !== loadRequest) return
    closeSocket()
    observeShield(apiIndex.value, data.shield)
    server.value = data
    observedAt.value = Date.now()
    loading.value = false
    appState?.notifyEmbedReady?.({
      serverId: data?.id || serverId.value,
      name: data?.name || '',
      online: isServerOnline(data)
    })
    connectDetailSocket()
    if (adminMode.value) {
      await hydrateAdminData({ silent: true })
    }
  } catch (err) {
    if (destroyed || request !== loadRequest) return
    if (err.shield?.active) observeShield(apiIndex.value, err.shield)
    if (shields.has(apiIndex.value) && !err.needsTurnstile && (!err.status || err.status >= 500 || err.shield?.active)) {
      loading.value = false
      connectDetailSocket()
      return
    }
    if (err?.needsTurnstile) {
      loading.value = false
      return
    }
    errorMsg.value = err?.message || t('loadError')
    loading.value = false
  }
}

const handleTimeoutContinue = () => {
  showTimeoutModal.value = false
  userDeclinedTimeout.value = false
  loadServer({ initial: false })
}

const handleTimeoutClose = () => {
  showTimeoutModal.value = false
  userDeclinedTimeout.value = true
  closeSocket()
  appState.setWsStatus('disconnected')
}

// Page visibility stop-loss for standalone detail route
useVisibilityLifecycle({
  onHide: () => {
    loadRequest++
    closeSocket()
    appState.setWsStatus('paused')
  },
  onShow: () => {
    if (userDeclinedTimeout.value) return
    loadServer({ initial: false })
  }
})

watch(adminMode, (isAdmin) => {
  if (!isAdmin) {
    adminHydrateSeq++
    adminHydrated.value = false
    quickDdnsServer.value = null
    copyCmdServer.value = null
    deleteServerTarget.value = null
    return
  }
  if (server.value?.id && !server.value._adminHydrated) {
    hydrateAdminData({ silent: true })
  }
})

watch([serverId, apiIndex], () => {
  loadRequest++
  closeSocket()
  server.value = null
  adminSettings.value = {}
  editSettings.value = {}
  adminApiSecret.value = ''
  userDeclinedTimeout.value = false
  adminHydrateSeq++
  adminHydrated.value = false
  quickDdnsServer.value = null
  copyCmdServer.value = null
  deleteServerTarget.value = null
  editServerTarget.value = null
  loadServer({ initial: true })
})

watch(
  () => server.value?.name || '',
  (name) => {
    setDetailBreadcrumbName(name)
  },
  { immediate: true }
)

onMounted(() => {
  loadServer({ initial: true })
})

onBeforeUnmount(() => {
  destroyed = true
  setDetailBreadcrumbName('')
  closeSocket()
})
</script>

<template>
  <main class="cf-detail mx-auto w-full max-w-[1360px] flex-1 space-y-4" :class="embedMode ? 'px-3.5 py-3' : 'px-4 py-4'">
    <ShieldBanner :api-index="apiIndex" />
    <!-- Top Back + Title + Admin Actions bar (hidden in embed=1 mode; on <640px mobile, Back & Actions share row 1 and long node title gets full-width row 2) -->
    <div v-if="!embedMode" class="flex flex-wrap items-center justify-between gap-2">
      <button
        type="button"
        class="order-1 inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        @click="router.push(adminMode ? '/admin' : '/')"
      >
        <Icon icon="tabler:arrow-left" width="15" height="15" class="shrink-0" />
        <span>{{ t('backHome') }}</span>
      </button>

      <div
        v-if="server"
        class="order-3 flex w-full min-w-0 items-center gap-2 sm:order-2 sm:w-auto sm:flex-1"
      >
        <span
          class="inline-block size-2.5 shrink-0 rounded-full"
          :data-tone="observedServer._metrics.tone"
          style="background: var(--t-line)"
        />
        <h1 class="min-w-0 break-words text-base font-bold leading-snug text-foreground">{{ server.name }}</h1>
      </div>

      <div v-if="editUrl || showAdminActions" class="order-2 flex shrink-0 items-center gap-1.5 sm:order-3">
        <button
          v-if="showAdminActions"
          type="button"
          :title="t('copyCmdTitle')"
          :aria-label="t('copyCmdTitle')"
          class="inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          @click="handleCopyCmd"
        >
          <Icon icon="tabler:terminal-2" width="14" height="14" />
          <span class="hidden sm:inline">{{ t('copyCmdShort') }}</span>
        </button>

        <button
          v-if="showAdminActions"
          type="button"
          :title="t('ddnsQuickTitle')"
          :aria-label="t('ddnsQuickTitle')"
          class="inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400"
          @click="handleEditDdns"
        >
          <Icon icon="tabler:world-cog" width="14" height="14" />
          <span class="size-1.5 shrink-0 rounded-full" :class="ddnsStatusDotClass" />
          <span class="hidden sm:inline">DDNS</span>
        </button>

        <button
          v-if="editUrl"
          type="button"
          :disabled="editHydrating"
          :title="t('editNodeTip')"
          :aria-label="t('editNode')"
          class="inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-600 disabled:cursor-wait disabled:opacity-60 sm:px-3 dark:hover:text-emerald-400"
          @click="handleOpenEdit"
        >
          <Icon :icon="editHydrating ? 'tabler:loader-2' : 'tabler:edit'" :class="editHydrating ? 'animate-spin' : ''" width="14" height="14" />
          <span :class="showAdminActions ? 'hidden sm:inline' : ''">{{ t('editNode') }}</span>
        </button>
      </div>
    </div>

    <div v-if="loading" class="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
      <Icon icon="tabler:loader-2" width="22" height="22" class="animate-spin text-emerald-500" />
      <span>{{ t('loading') }}</span>
    </div>

    <div
      v-else-if="errorMsg"
      class="emerald-surface mx-auto max-w-lg space-y-2 rounded-xl border border-rose-500/35 bg-rose-500/8 p-5 text-xs"
    >
      <div class="font-semibold text-rose-500">{{ t('loadError') }}: {{ errorMsg }}</div>
      <button
        type="button"
        class="rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
        @click="loadServer({ initial: true })"
      >
        {{ t('retry') }}
      </button>
    </div>

    <ServerDetailContent
      v-else-if="server"
      :server="observedServer"
      :sys-config="mergedSysConfig"
      :is-logged-in="adminMode"
      :admin-mode="adminMode"
      :ddns-busy="ddnsBusy"
      :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
      @edit-server="handleOpenEdit"
      @copy-cmd="handleCopyCmd"
      @toggle-ddns="handleToggleDdns"
      @edit-ddns="handleEditDdns"
      @sync-ddns="handleSyncDdns"
      @delete-server="handleDeleteServer"
      @go-cloudflare-settings="handleGoCloudflareSettings"
    />

    <LiveConnectionTimeoutModal
      :open="showTimeoutModal"
      @close="handleTimeoutClose"
      @continue="handleTimeoutContinue"
    />

    <!-- Lazy Edit Modal (wide viewport in-place editing; zero visitor JS) -->
    <EditServerModal
      v-if="adminMode && Boolean(editServerTarget)"
      :open="Boolean(editServerTarget)"
      :server="editServerTarget"
      :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
      :settings="editSettings"
      :api-index="apiIndex"
      @close="editServerTarget = null"
      @saved="handleServerSaved"
    />

    <!-- Lazy Admin Action Modals (mounted strictly in adminMode when opened; zero visitor JS) -->
    <QuickDdnsModal
      v-if="adminMode && Boolean(quickDdnsServer)"
      :open="Boolean(quickDdnsServer)"
      :server="quickDdnsServer"
        :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
      :auto-enable="quickDdnsAutoEnable"
      :api-index="apiIndex"
      @close="quickDdnsServer = null"
      @updated="handleDdnsUpdated"
    />

    <CopyCommandModal
      v-if="adminMode && Boolean(copyCmdServer)"
      :open="Boolean(copyCmdServer)"
      :server="copyCmdServer"
      :api-secret="adminApiSecret"
      :settings="adminSettings"
      :site-ua="adminSettings.ua || 'cfsm'"
      :api-index="apiIndex"
      @close="copyCmdServer = null"
      @open-edit="() => { copyCmdServer = null; handleOpenEdit() }"
    />

    <DeleteServerModal
      v-if="adminMode && Boolean(deleteServerTarget)"
      :open="Boolean(deleteServerTarget)"
      :server="deleteServerTarget"
      :api-index="apiIndex"
      @close="deleteServerTarget = null"
      @deleted="handleServerDeleted"
    />
  </main>
</template>
