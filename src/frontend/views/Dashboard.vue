<script setup>
import { staticMode, refreshMs, refreshSnapshot } from '../utils/staticMode.js'
import { LATENCY_TIMEFRAMES } from '../utils/constants.js'
import { Icon } from '@iconify/vue'
import ControlIcon from '../components/ui/ControlIcon.vue'
import SelectMenu from '../components/ui/SelectMenu.vue'
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useAdminEditDeepLink } from '../composables/useAdminEditDeepLink.js'
import { persistOrder } from '../utils/batchSelection.js'
import { useRoute, useRouter } from 'vue-router'
import FleetConnection from '../components/FleetConnection.vue'
import { sources, clock as nowTick, connectedCount, retryFleet, observeSource, sourceClock } from '../composables/useFleetConnection.js'
import { nodeMetrics } from '../utils/metricCatalog.js'
import { TIME } from '../utils/constants.js'
import ColumnManagerPopover from '../components/ColumnManagerPopover.vue'
import ShieldBanner from '../components/ShieldBanner.vue'
import { monitorSite, observeShield, shields } from '../utils/shieldMonitor.js'
import LiveConnectionTimeoutModal from '../components/LiveConnectionTimeoutModal.vue'
import NodeCard from '../components/NodeCard.vue'
import NodeList from '../components/NodeList.vue'
import OverviewStats from '../components/OverviewStats.vue'
import PingQuickModal from '../components/PingQuickModal.vue'
import ServerDetailModal from '../components/ServerDetailModal.vue'
import { useAdminSession } from '../composables/useAdminSession.js'
import { batchTargets } from '../utils/batchSelection.js'
import { useAdaptiveView, useClientPreferences } from '../composables/useClientPreferences.js'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { useThemeOptions } from '../composables/useThemeOptions.js'
import { useVisibilityLifecycle } from '../composables/useVisibilityLifecycle.js'
import { buildServerKey, createLiveSocket, fetchServersAll, getFlagRegionCode, displayConfig, getCachedSiteConfigs, updateCachedGuestHiddenMetrics } from '../utils/api.js'
import {
  getGuestMetricLabel,
  normalizeGuestHiddenMetrics,
  pruneDashboardStatsForGuest,
  pruneRegionStatsForGuest,
  pruneServerForGuest,
  pruneSysConfigForGuest,
  unionGuestHiddenMetrics
} from '../../shared/guestHiddenMetrics.js'
import { buildAdminEntryUrl, getBackendStaticAssetUrl, getApiBases } from '../utils/config.js'
import { currentLang, t } from '../utils/i18n.js'
import { TABLE_COLUMNS, getColumnLabel } from '../utils/tableColumns.js'
import { sortServers, sortVisible } from '../utils/nodeSort.js'
import { getRegionDisplayName } from '../utils/regionNames.js'
import { appendLiveLatencyPoint, mergeServerSample } from '../utils/sampleMerge.js'
import { openUrlInNewTab, shouldOpenEditInNewTab } from '../utils/viewport.js'

// Lazy-loaded Admin Modals (zero JS downloaded for unauthenticated visitors!)
const QuickDdnsModal = defineAsyncComponent(() => import('../components/admin/QuickDdnsModal.vue'))
const AddServerModal = defineAsyncComponent(() => import('../components/admin/AddServerModal.vue'))
const EditServerModal = defineAsyncComponent(() => import('../components/admin/EditServerModal.vue'))
const BatchEditModal = defineAsyncComponent(() => import('../components/admin/BatchEditModal.vue'))
const CopyCommandModal = defineAsyncComponent(() => import('../components/admin/CopyCommandModal.vue'))
const DeleteServerModal = defineAsyncComponent(() => import('../components/admin/DeleteServerModal.vue'))
const GuestVisibilityPopover = defineAsyncComponent(() => import('../components/admin/GuestVisibilityPopover.vue'))
const DangerConfirmModal = defineAsyncComponent(() => import('../components/admin/DangerConfirmModal.vue'))

const appState = inject('appState')
const route = useRoute()
const router = useRouter()
const {
  visitorPreviewMode,
  selectedApiIndex,
  adminGlobalDdnsEnabled,
  setFleetCounts,
  navigateAdmin,
  toggleVisitorPreview,
  showAdminToast
} = useAdminSession()
const { themeOptions } = useThemeOptions()
const { perf } = usePerformanceSettings()
const {
  hiddenColumns,
  columnWidths,
  sortKey,
  sortDir,
  selectedGroup,
  latencyWindow,
  selectSortKey,
  toggleSortDir,
  toggleColumnVisibility,
  setColumnWidth,
  resetColumnWidth,
  setLatencyWindow,
  resetColumnPreferences
} = useClientPreferences()

const adminMode = computed(() => !staticMode && Boolean(appState.isLoggedIn.value && !visitorPreviewMode.value))
const isGuestView = computed(() => !adminMode.value)
const isPreviewingAsGuest = computed(() => !staticMode && Boolean(appState.isLoggedIn.value && visitorPreviewMode.value))
// Strictly Row-Only ("行风格") when managing servers in Admin Mode
const effectiveViewMode = computed(() => (adminMode.value ? 'list' : viewMode.value))

// Item 133: In-place Guest Visibility Config state (default clean daily mode: guestEditMode === false)
const guestEditMode = ref(false)
const guestPopoverOpen = ref(false)
const guestHideTriggerRef = ref(null)
const guestConfirmRef = ref(null)
const actionConfirmRef = ref(null)
const savedGuestHidden = ref([])
const draftGuestHidden = ref([])
const savingGuestHidden = ref(false)

const inlineEditActive = computed(() => adminMode.value && guestEditMode.value)
const draftHiddenCount = computed(() => draftGuestHidden.value.length)
const guestHiddenDiff = computed(() => {
  const saved = new Set(savedGuestHidden.value)
  const draft = new Set(draftGuestHidden.value)
  const added = [...draft].filter(k => !saved.has(k))
  const removed = [...saved].filter(k => !draft.has(k))
  return { added, removed, total: added.length + removed.length }
})
const guestDirtyCount = computed(() => guestHiddenDiff.value.total)
const oneSideTrafficRate = computed(() =>
  draftGuestHidden.value.includes('traffic') !== draftGuestHidden.value.includes('rate')
)
const guestHideBtnTitle = computed(() => {
  if (guestEditMode.value) return t('guestHideBtnTipExit')
  if (draftHiddenCount.value > 0) return t('guestHideBtnTipCount', { count: draftHiddenCount.value })
  return t('guestHideBtnTipEnter')
})

const toggleGuestEditMode = () => {
  if (!adminMode.value) return
  if (guestEditMode.value) {
    guestEditMode.value = false
    guestPopoverOpen.value = false
  } else {
    guestEditMode.value = true
    guestPopoverOpen.value = true
  }
}

const exitGuestEditMode = () => {
  guestEditMode.value = false
  guestPopoverOpen.value = false
}

const toggleGuestHideKey = (key) => {
  const current = new Set(draftGuestHidden.value)
  if (current.has(key)) current.delete(key)
  else current.add(key)
  draftGuestHidden.value = normalizeGuestHiddenMetrics(current)
}

const resetGuestHideAllPublic = () => {
  if (!draftGuestHidden.value.length) return
  draftGuestHidden.value = []
}

const revertGuestHideDraft = () => {
  draftGuestHidden.value = [...savedGuestHidden.value]
}

const requestSaveGuestHidden = async () => {
  if (savingGuestHidden.value || guestDirtyCount.value === 0 || !adminMode.value) return
  const removed = guestHiddenDiff.value.removed
  if (removed.length > 0 && guestConfirmRef.value?.confirm) {
    const names = removed.map(k => getGuestMetricLabel(k, currentLang.value)).join(' · ')
    const confirmed = await guestConfirmRef.value.confirm(
      t('guestHideConfirmTitle'),
      names,
      t('guestHideConfirmImpact'),
      '',
      '',
      { undoable: false }
    )
    if (!confirmed) return
  }
  savingGuestHidden.value = true
  const siteIdx = selectedApiIndex.value || 0
  const nextList = normalizeGuestHiddenMetrics(draftGuestHidden.value)
  try {
    const { saveChangedSettings } = await getAdminApi()
    const res = await saveChangedSettings({ guest_hidden_metrics: nextList }, siteIdx)
    if (destroyed) return
    if (res.error) {
      showAdminToast(res.error, 'error')
      return
    }
    savedGuestHidden.value = [...nextList]
    draftGuestHidden.value = [...nextList]
    adminSettings.value = { ...adminSettings.value, guest_hidden_metrics: [...nextList] }
    updateCachedGuestHiddenMetrics(nextList, siteIdx)
    if (configs.value[siteIdx]) {
      const updated = [...configs.value]
      updated[siteIdx] = { ...updated[siteIdx], guest_hidden_metrics: [...nextList] }
      configs.value = updated
    }
    showAdminToast(
      nextList.length > 0
        ? t('guestHideSavedToast', { count: nextList.length })
        : t('guestHideSavedAllPublicToast'),
      'success',
      4500
    )
  } catch (err) {
    if (!destroyed) showAdminToast(err?.message || t('loadError'), 'error')
  } finally {
    savingGuestHidden.value = false
  }
}

const handlePreviewFromSheet = () => {
  guestPopoverOpen.value = false
  guestEditMode.value = false
  toggleVisitorPreview()
}

const root = ref(null)
const configs = ref([])
const { viewMode, band } = useAdaptiveView(root, visitorPreviewMode, appState.embedMode, configs)
const expandedKey = ref('')
const tableLayoutMeta = ref({ availableColumns: [], narrowGuardActive: false })
watch([band, adminMode, effectiveViewMode], async () => {
  const nodes = () => Array.from(root.value?.querySelectorAll('[data-node]') || [])
  const first = nodes().find(el => el.getBoundingClientRect().bottom > 104)
  if (!first) return
  const offset = first.getBoundingClientRect().top
  if (offset > 160) return
  await nextTick()
  const anchor = nodes().find(el => el.dataset.node === first.dataset.node)
  if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - offset)
})

const selectedRegion = ref('')

const loading = ref(true)
const loadError = ref('')
const hasCorsError = ref(false)
const fleet = ref([])
const faultFilter = ref('all')
const faultsFirst = ref(false)
const controlsOpen = ref(false)
const headerHeight = ref(0)
const filterBar = ref(null)
const filterBarHeight = ref(0)
const tableTop = computed(() => appState.embedMode.value ? 0 : headerHeight.value + filterBarHeight.value)
const chipTrack = ref(null)
const edge = ref('right')
watch(filterBar, (bar, _, cleanup) => {
  if (!bar) return
  const header = document.querySelector('[data-app-header]')
  const measure = () => {
    headerHeight.value = header?.getBoundingClientRect().height ?? 0
    filterBarHeight.value = getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().height : 0
  }
  measure()
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
  if (header) observer?.observe(header, { box: 'border-box' })
  observer?.observe(bar, { box: 'border-box' })
  window.addEventListener('resize', measure)
  cleanup(() => {
    observer?.disconnect()
    window.removeEventListener('resize', measure)
  })
}, { flush: 'post' })
const syncChips = () => {
  const el = chipTrack.value
  if (!el) return
  const left = el.scrollLeft > 1
  const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
  edge.value = left && right ? 'both' : left ? 'left' : right ? 'right' : ''
}
watch([chipTrack, band, currentLang], () => nextTick(syncChips))
const servers = computed(() => {
  const list = adminMode.value
    ? fleet.value.filter(s => s.apiIndex === selectedApiIndex.value && s._adminHydrated)
    : fleet.value.filter(s => !Number(s.is_hidden))
  return list.map(server => {
    const index = server.apiIndex
    const rawConfig = configs.value[index] || {}
    const now = sourceClock(sources.value[index], nowTick.value)
    if (adminMode.value) {
      return { ...server, sysConfig: rawConfig, _metrics: nodeMetrics(server, rawConfig, now, currentLang.value) }
    }
    const siteHidden = isPreviewingAsGuest.value
      ? draftGuestHidden.value
      : normalizeGuestHiddenMetrics(rawConfig.guest_hidden_metrics)
    const guestConfig = { ...pruneSysConfigForGuest(rawConfig, siteHidden), _guestView: true }
    // Visitor preview projects a clean pruned copy without ever mutating admin fleet data
    const projected = isPreviewingAsGuest.value ? pruneServerForGuest(server, siteHidden) : server
    return {
      ...projected,
      sysConfig: guestConfig,
      _metrics: nodeMetrics(projected, guestConfig, now, currentLang.value)
    }
  })
})
const stats = ref({
  total: 0,
  online: 0,
  offline: 0,
  globalSpeedIn: 0,
  globalSpeedOut: 0,
  globalNetTx: 0,
  globalNetRx: 0
})
const regionStats = ref({})
const searchQuery = ref('')

// Admin-only management state (only populated when adminMode is true or hydrated on demand)
const ddnsLock = ref('globalDdnsOff')
const adminSettings = ref({})
const adminSettingsLoaded = ref(false)
const editHydrating = ref(false)
const batchMode = ref(false)
const selectedIds = ref([])
const ddnsBusyMap = reactive({})
const syncingAllDdns = ref(false)
const refreshingCache = ref(false)

// Lazy admin modal states
const showAddModal = ref(false)
const showBatchEditModal = ref(false)
const quickDdnsServer = ref(null)
const quickDdnsAutoEnable = ref(false)
const editServerTarget = ref(null)
const copyCmdServer = ref(null)
const deleteServerTarget = ref(null)

// Detail Modal & Ping Quick Modal state (both reuse homepage subscribe=all WS!)
const activeDetailKey = ref('')
const activePingKey = ref('')

const detailModalOpen = computed({
  get: () => Boolean(activeDetailKey.value),
  set: (v) => { if (!v) activeDetailKey.value = '' }
})

const pingModalOpen = computed({
  get: () => Boolean(activePingKey.value),
  set: (v) => { if (!v) activePingKey.value = '' }
})

const activeDetailServer = computed(() =>
  activeDetailKey.value ? servers.value.find(s => s._key === activeDetailKey.value) || null : null
)

const activePingServer = computed(() =>
  activePingKey.value ? servers.value.find(s => s._key === activePingKey.value) || null : null
)

const mergedSysConfig = computed(() => {
  const visible = new Set(servers.value.map(s => s.sysConfig))
  const union = visible.size === 1 ? { ...visible.values().next().value } : {}
  for (const k of ['show_price', 'show_tf', 'show_expire', 'show_three_net_details']) {
    union[k] = [...visible].some(config => config[k])
  }
  if (adminMode.value) {
    return { ...union, guest_hidden_metrics: draftGuestHidden.value, _guestView: false }
  }
  const hiddenUnion = isPreviewingAsGuest.value
    ? normalizeGuestHiddenMetrics(draftGuestHidden.value)
    : unionGuestHiddenMetrics([...visible].map(c => c?.guest_hidden_metrics))
  return { ...pruneSysConfigForGuest(union, hiddenUnion), _guestView: true }
})

const effectiveGuestHidden = computed(() =>
  adminMode.value || isPreviewingAsGuest.value
    ? draftGuestHidden.value
    : normalizeGuestHiddenMetrics(mergedSysConfig.value.guest_hidden_metrics)
)

const displayStats = computed(() =>
  isGuestView.value ? pruneDashboardStatsForGuest(stats.value, effectiveGuestHidden.value) : stats.value
)

const displayRegionStats = computed(() =>
  isGuestView.value ? (pruneRegionStatsForGuest(regionStats.value, effectiveGuestHidden.value) || {}) : regionStats.value
)

watch(mergedSysConfig, config => {
  if (!servers.value.length) return
  if (!config.show_expire && faultFilter.value === 'expiry') faultFilter.value = 'all'
  if (isGuestView.value && effectiveGuestHidden.value.includes('location') && selectedRegion.value) {
    selectedRegion.value = ''
  }
  if (!sortVisible(sortKey.value, config, isGuestView.value)) {
    sortKey.value = 'default'
    sortDir.value = 1
  }
})

const selectedServersForBatch = computed(() =>
  batchTargets(servers.value, selectedIds.value, selectedApiIndex.value))
const hiddenCount = computed(() => selectedIds.value.length -
  displayServers.value.filter(s => selectedIds.value.includes(s._key)).length)
const allSelected = computed(() => displayServers.value.length > 0 &&
  displayServers.value.every(s => selectedIds.value.includes(s._key)))
const canReorder = computed(() => adminMode.value && batchMode.value &&
  faultFilter.value === 'all' && !faultsFirst.value && sortKey.value === 'default' && sortDir.value === 1 &&
  !selectedRegion.value && !searchQuery.value.trim() && selectedGroup.value === 'all')

const hasAnyEnabledDdnsNode = computed(() =>
  servers.value.some(s => Boolean(s.ddns?.enabled))
)

// WS lifecycle & throttled batch buffer (at most 1 reactive flush per perf.renderThrottleMs >= 1000ms)
const liveSockets = new Map()
let serverIdsByApiIndex = new Map()
const pendingSamples = new Map()
let flushTimer = null
const showTimeoutModal = ref(false)
const userDeclinedTimeout = ref(false)
let destroyed = false
let adminApiModulePromise = null

const getAdminApi = () => {
  if (!adminApiModulePromise) {
    adminApiModulePromise = import('../utils/adminApi.js')
  }
  return adminApiModulePromise
}

const clearFlushTimer = () => {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
}

const recomputeLiveStats = list => {
  let online = 0
  let speedIn = 0
  let speedOut = 0
  let netRx = 0
  let netTx = 0

  for (const s of list) {
    const isUp = s._metrics.online
    if (isUp) {
      online += 1
      speedIn += Number(s.net_in_speed) || 0
      speedOut += Number(s.net_out_speed) || 0
    }
    netRx += Number(s.net_rx) || 0
    netTx += Number(s.net_tx) || 0
  }

  stats.value = {
    total: list.length,
    online,
    offline: list.filter(s => s._metrics.state === 'offline').length,
    globalSpeedIn: speedIn,
    globalSpeedOut: speedOut,
    globalNetRx: netRx,
    globalNetTx: netTx
  }
  setFleetCounts({ online, total: list.length })
}

// One clock for report boundaries and minute labels. No network polling.
let tickTimer
watch(servers, list => {
  recomputeLiveStats(list)
  clearTimeout(tickTimer)
  if (document.hidden || destroyed) return
  const now = Date.now()
  let delay = 60000 - now % 60000
  for (const s of list) {
    if (s._metrics.online && sources.value[s.apiIndex]?.connected) {
      const remaining = s._metrics.report + TIME.ONLINE_THRESHOLD_MS - now
      delay = Math.min(delay, Math.max(1, remaining))
    }
  }
  tickTimer = setTimeout(() => { nowTick.value = Date.now() }, delay)
})

const flushPendingSamples = () => {
  flushTimer = null
  if (destroyed || pendingSamples.size === 0) return

  const now = Date.now()
  nowTick.value = now
  const nextList = [...fleet.value]
  const indexByKey = new Map(nextList.map((s, idx) => [s._key, idx]))
  let mutated = false

  for (const [key, entry] of pendingSamples.entries()) {
    const idx = indexByKey.get(key)
    if (idx === undefined || entry.ts < (nextList[idx]._lastSampleTs || 0)) continue
    let updated = mergeServerSample(nextList[idx], entry.metrics, entry.ts)
    updated._lastSampleTs = entry.ts
    const site = sources.value[updated.apiIndex]
    site.lastSuccess = now
    if (site.awaitingSample && liveSockets.get(site.index)?.isConnected) {
      site.awaitingSample = false
      observeSource(site, true, now)
      if (connectedCount.value === sources.value.length) appState.setWsStatus('connected')
    }
    const config = configs.value[updated.apiIndex]
    if (config?.show_three_net_details) {
      const maxPoints = config.latency_window?.points || 20
      updated = appendLiveLatencyPoint(updated, entry.metrics, entry.ts, maxPoints)
    }
    nextList[idx] = updated
    mutated = true
  }

  pendingSamples.clear()

  if (mutated) {
    fleet.value = nextList
  }
}

const enqueueSample = ({ apiIndex, serverId, ts, metrics }) => {
  const key = buildServerKey(serverId, apiIndex)
  const existing = pendingSamples.get(key)
  if (existing) {
    if (ts < existing.ts) return
    existing.metrics = mergeServerSample(existing.metrics, metrics, ts)
    existing.ts = ts
  } else {
    pendingSamples.set(key, { ts, metrics: { ...metrics } })
  }

  if (!flushTimer) {
    const delay = Math.max(1000, Number(perf.renderThrottleMs) || 1000)
    flushTimer = setTimeout(flushPendingSamples, delay)
  }
}

const closeAllSockets = () => {
  clearFlushTimer()
  pendingSamples.clear()
  for (const sock of liveSockets.values()) {
    try { sock.close() } catch {}
  }
  liveSockets.clear()
}

const connectSockets = () => {
  if (staticMode) return
  closeAllSockets()
  if (destroyed || userDeclinedTimeout.value) return
  if (serverIdsByApiIndex.size === 0) return

  const timeoutMinutes = appState.wsTimeoutMinutes.value || 0

  for (const [apiIndex, ids] of serverIdsByApiIndex.entries()) {
    if (!ids) continue
    const sock = monitorSite(apiIndex, {
      async read() {
        const data = await fetchServersAll(apiIndex)
        const shield = data.shields.get(apiIndex)
        return data.errors.length && !shield ? null : { ...data, shield }
      },
      onSnapshot(data) {
        if (data.errors.length) return
        const site = sources.value[apiIndex]
        site.snapshotAt = site.lastSuccess = nowTick.value = Date.now()
        site.awaitingSample = false
        configs.value[apiIndex] = displayConfig(apiIndex)
        serverIdsByApiIndex.set(apiIndex, data.serverIdsByApiIndex.get(apiIndex))
        fleet.value = [...fleet.value.filter(s => s.apiIndex < apiIndex), ...data.servers,
          ...fleet.value.filter(s => s.apiIndex > apiIndex)]
        if (sources.value.length === 1) regionStats.value = data.regionStats
        loadError.value = ''
        if (adminMode.value && apiIndex === selectedApiIndex.value) loadAdminOverlay()
      },
      onPause() {
        for (const key of pendingSamples.keys()) {
          if (key.startsWith(`${apiIndex}:`)) pendingSamples.delete(key)
        }
        if (!pendingSamples.size) clearFlushTimer()
        if (!connectedCount.value) appState.setWsStatus('shield')
      },
      connect: handlers => createLiveSocket('all', {
        ...handlers,
        timeoutMinutes,
        onBatchSample: enqueueSample,
        onGuestPolicy: ({ apiIndex: idx, guestHiddenMetrics }) => {
          if (adminMode.value) return
          const nextHidden = normalizeGuestHiddenMetrics(guestHiddenMetrics)
          updateCachedGuestHiddenMetrics(nextHidden, idx)
          const nextConfigs = [...configs.value]
          nextConfigs[idx] = { ...(nextConfigs[idx] || {}), guest_hidden_metrics: nextHidden }
          configs.value = nextConfigs
          fleet.value = fleet.value.map(s => s.apiIndex === idx ? pruneServerForGuest(s, nextHidden) : s)
        },
        onStatus: ({ connected, reason }) => {
          nowTick.value = Date.now()
          const site = sources.value[apiIndex]
          observeSource(site, connected, nowTick.value)
          if (site.connected) site.lastSuccess = nowTick.value
          const all = connectedCount.value === sources.value.length
          appState.setWsStatus(all ? 'connected' : reason === 'reconnecting' ? 'reconnecting' : 'disconnected')
        },
        onTimeout: () => {
          closeAllSockets()
          appState.setWsStatus('disconnected')
          showTimeoutModal.value = true
        }
      }, apiIndex, serverIdsByApiIndex.get(apiIndex))
    })
    liveSockets.set(apiIndex, sock)
  }
}

useAdminEditDeepLink({
  route,
  router,
  isLoggedIn: computed(() => adminMode.value && adminSettingsLoaded.value),
  servers: computed(() => servers.value.filter(row => row.apiIndex === selectedApiIndex.value && row._adminHydrated)),
  openEditModal: server => { editServerTarget.value = server }
})

let overlayRequest = 0
const loadAdminOverlay = async () => {
  if (!adminMode.value || destroyed) return
  const apiIdx = selectedApiIndex.value || 0
  const request = ++overlayRequest
  try {
    const { adminPost, mergeAdminServerFields, ddnsIssue } = await getAdminApi()
    const [listRes, cfgRes] = await Promise.all([
      adminPost({ action: 'list' }, apiIdx),
      adminPost({ action: 'get_settings' }, apiIdx)
    ])
    if (destroyed || !adminMode.value || request !== overlayRequest || selectedApiIndex.value !== apiIdx) return

    if (!cfgRes.error && cfgRes.data?.settings) {
      adminSettings.value = cfgRes.data.settings || {}
      adminSettingsLoaded.value = true
      ddnsLock.value = ddnsIssue(adminSettings.value)
      adminGlobalDdnsEnabled.value = Boolean(
        adminSettings.value.cf_dns_enabled === true ||
        adminSettings.value.cf_dns_enabled === 'true'
      )
      const persistedHidden = normalizeGuestHiddenMetrics(adminSettings.value.guest_hidden_metrics)
      const wasDirty = guestDirtyCount.value > 0
      savedGuestHidden.value = [...persistedHidden]
      if (!wasDirty) draftGuestHidden.value = [...persistedHidden]
    } else {
      adminSettingsLoaded.value = false
      ddnsLock.value = 'globalDdnsOff'
      adminSettings.value = {}
      showAdminToast(cfgRes.error || t('loadError'), 'error')
    }

    if (!listRes.error && Array.isArray(listRes.data?.servers)) {
      const adminRows = listRes.data.servers
      const existingByKey = new Map(fleet.value.map(s => [s._key, s]))
      const mergedList = []
      const seenKeys = new Set()

      // First merge all servers belonging to the selected admin site in admin sort_order
      adminRows.forEach((adminSrv, idx) => {
        const key = buildServerKey(adminSrv.id, apiIdx)
        seenKeys.add(key)
        const live = existingByKey.get(key)
        mergedList.push(mergeAdminServerFields(live, adminSrv, {
          apiIndex: apiIdx,
          key,
          fallbackSortOrder: idx
        }))
      })

      // Keep any servers from other apiIndex backends (multi-site setups)
      for (const s of fleet.value) {
        if (!seenKeys.has(s._key) && (s.apiIndex || 0) !== apiIdx) {
          mergedList.push(s)
        }
      }

      fleet.value = mergedList
      // Ensure hidden servers also receive live WS telemetry
      const idList = mergedList.filter(s => (s.apiIndex || 0) === apiIdx).map(s => s.id)
      const prevIds = new Set(serverIdsByApiIndex.get(apiIdx))
      const hasNewIds = prevIds.size !== idList.length || idList.some(id => !prevIds.has(id))
      serverIdsByApiIndex.set(apiIdx, idList)
      if (hasNewIds) liveSockets.get(apiIdx)?.updateIds(idList)
    } else showAdminToast(listRes.error || t('loadError'), 'error')
  } catch (error) {
    if (!destroyed && request === overlayRequest && adminMode.value) showAdminToast(error.message || t('loadError'), 'error')
  }
}

let snapshotTimer
let loadRequest = 0
const loadDashboard = async ({ initial = false } = {}) => {
  if (document.hidden) return
  if (initial) loading.value = true
  loadError.value = ''
  hasCorsError.value = false

  if (staticMode) {
    clearTimeout(snapshotTimer)
    refreshSnapshot.value = () => loadDashboard()
    snapshotTimer = setTimeout(() => loadDashboard(), refreshMs(getCachedSiteConfigs()?.[0]?.data))
  }
  const request = ++loadRequest
  const data = await fetchServersAll()
  if (destroyed || request !== loadRequest) return

  closeAllSockets()
  for (const [index, shield] of data.shields) observeShield(index, shield)
  for (const { apiIndex } of data.errors) {
    if (shields.has(apiIndex)) data.serverIdsByApiIndex.set(apiIndex, [])
  }

  if (!fleet.value.length && !data.serverIdsByApiIndex.size && data.servers.length === 0 && data.errors.length > 0) {
    const firstErr = data.errors[0]
    if (firstErr.needsTurnstile) {
      loading.value = false
      return
    }
    loadError.value = firstErr.error || t('loadError')
    hasCorsError.value = data.errors.some(e => e.corsError)
    loading.value = false
    return
  }

  const failed = new Set(data.errors.map(e => e.apiIndex))
  nowTick.value = Date.now()
  sources.value = getApiBases().map((base, index) => {
    const previous = sources.value[index]
    const success = !failed.has(index)
    return {
      index, name: getCachedSiteConfigs()?.[index]?.data?.site_title || new URL(base, location.href).host,
      connected: false,
      snapshotAt: success ? nowTick.value : previous?.snapshotAt,
      lastSuccess: success ? nowTick.value : previous?.lastSuccess
    }
  })
  configs.value = sources.value.map(s => displayConfig(s.index))
  if (adminMode.value && guestDirtyCount.value === 0) {
    const initialHidden = normalizeGuestHiddenMetrics(configs.value[selectedApiIndex.value || 0]?.guest_hidden_metrics)
    savedGuestHidden.value = [...initialHidden]
    draftGuestHidden.value = [...initialHidden]
  }
  fleet.value = [...data.servers, ...fleet.value.filter(s => failed.has(s.apiIndex))]
  regionStats.value = data.regionStats
  serverIdsByApiIndex = data.serverIdsByApiIndex
  loading.value = false

  connectSockets()

  if (adminMode.value) {
    await loadAdminOverlay()
  }
}

const handleManualRefresh = async () => {
  if (refreshingCache.value) return
  refreshingCache.value = true
  try {
    await loadDashboard({ initial: false })
  } finally {
    refreshingCache.value = false
  }
}

// React to switching between Admin Mode & Visitor Preview (or login state / selected site change)
watch([adminMode, selectedApiIndex], ([, nextSite], [, prevSite]) => {
  overlayRequest++
  selectedIds.value = []
  batchMode.value = false
  guestEditMode.value = false
  guestPopoverOpen.value = false
  if (nextSite !== prevSite) {
    const nextHidden = normalizeGuestHiddenMetrics(configs.value[nextSite || 0]?.guest_hidden_metrics)
    savedGuestHidden.value = [...nextHidden]
    draftGuestHidden.value = [...nextHidden]
  }
  showBatchEditModal.value = showAddModal.value = false
  quickDdnsServer.value = copyCmdServer.value = deleteServerTarget.value = editServerTarget.value = null
  adminSettingsLoaded.value = false
  adminSettings.value = {}
  if (adminMode.value) loadAdminOverlay()
}, { flush: 'sync' })

const handleTimeoutContinue = () => {
  showTimeoutModal.value = false
  userDeclinedTimeout.value = false
  loadDashboard({ initial: false })
}

const handleTimeoutClose = () => {
  showTimeoutModal.value = false
  userDeclinedTimeout.value = true
  closeAllSockets()
  appState.setWsStatus('disconnected')
}

// Page visibility stop-loss (theme-ai-prompt.md Section 3 Rule 6)
useVisibilityLifecycle({
  onHide: () => {
    clearTimeout(snapshotTimer)
    loadRequest++
    clearTimeout(tickTimer)
    closeAllSockets()
    appState.setWsStatus('paused')
  },
  onShow: () => {
    if (userDeclinedTimeout.value) return
    loadDashboard({ initial: false })
  }
})

const handleDashboardEscape = (e) => {
  if (e.key !== 'Escape' || !guestEditMode.value) return
  if (guestPopoverOpen.value || detailModalOpen.value || pingModalOpen.value || showAddModal.value ||
      showBatchEditModal.value || editServerTarget.value || quickDdnsServer.value ||
      copyCmdServer.value || deleteServerTarget.value) {
    return
  }
  exitGuestEditMode()
}

onMounted(() => {
  window.addEventListener('resize', syncChips)
  window.addEventListener('keydown', handleDashboardEscape)
  retryFleet.value = () => {
    if (showTimeoutModal.value) return
    userDeclinedTimeout.value = false
    handleManualRefresh()
  }
  loadDashboard({ initial: true })
})

onBeforeUnmount(() => {
  destroyed = true
  clearTimeout(snapshotTimer)
  if (staticMode) refreshSnapshot.value = null
  clearTimeout(tickTimer)
  clearTimeout(orderTimer)
  window.removeEventListener('resize', syncChips)
  window.removeEventListener('keydown', handleDashboardEscape)
  closeAllSockets()
  retryFleet.value = null
  sources.value = []
})

// Groups
const groups = computed(() => {
  const seen = new Set()
  for (const s of servers.value) {
    const g = String(s.server_group || '').trim()
    if (g) seen.add(g)
  }
  return ['all', ...Array.from(seen)]
})

watch(groups, (list) => {
  if (!adminMode.value && !visitorPreviewMode.value && servers.value.length && selectedGroup.value !== 'all' && !list.includes(selectedGroup.value)) {
    selectedGroup.value = 'all'
  }
})

// Region quick filter chips for Admin Mode (matching Stitch Screen 1)
const regionChips = computed(() => {
  const counts = new Map()
  for (const s of servers.value) {
    const code = String(s.region || '').trim().toUpperCase()
    if (!code) continue
    counts.set(code, (counts.get(code) || 0) + 1)
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([code, count]) => {
      const flagCode = getFlagRegionCode(code)
      return {
        code,
        count,
        flagUrl: flagCode ? getBackendStaticAssetUrl(`flags/${flagCode}.svg`, selectedApiIndex.value || 0) : ''
      }
    })
})

// Filtered + sorted list
const matching = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const lang = currentLang.value
  const regionFilter = selectedRegion.value.trim().toUpperCase()
  const hideLoc = isGuestView.value && effectiveGuestHidden.value.includes('location')
  const hideSys = isGuestView.value && effectiveGuestHidden.value.includes('system')
  const hideTags = isGuestView.value && effectiveGuestHidden.value.includes('tags')
  const hideCpuSpec = isGuestView.value && effectiveGuestHidden.value.includes('cpuSpec')

  return servers.value.filter((srv) => {
    if (selectedGroup.value !== 'all' && String(srv.server_group || '').trim() !== selectedGroup.value) {
      return false
    }
    if (!hideLoc && regionFilter && String(srv.region || '').trim().toUpperCase() !== regionFilter) {
      return false
    }
    if (!q) return true
    const fields = [
      srv.name,
      !hideLoc ? srv.region : '',
      !hideLoc ? getRegionDisplayName(srv.region, lang) : '',
      !hideSys ? srv.os : '',
      srv.server_group,
      !hideTags ? srv.tags : '',
      !hideCpuSpec ? srv.arch : '',
      ...(adminMode.value ? [srv.ip_v4_address, srv.ip_v6_address, srv.ip_v4, srv.ip_v6] : []),
      adminMode.value && srv.ddns?.domain
    ]
    return fields.some(f => String(f || '').toLowerCase().includes(q))
  })

})
const filters = {
  all: () => true,
  faults: s => s._metrics.online && s._metrics.severity > 0,
  offline: s => s._metrics.state === 'offline',
  expiry: s => s._metrics.expiry
}
const counts = computed(() => Object.fromEntries(Object.entries(filters).map(([key, matches]) =>
  [key, new Set(matching.value.filter(matches).map(s => s._key)).size])))
const chips = computed(() => Object.keys(filters).filter(key => key !== 'expiry' || mergedSysConfig.value.show_expire))
watch(chips, (list) => {
  if (!list.includes(faultFilter.value)) faultFilter.value = 'all'
})
const chooseFilter = key => { faultFilter.value = faultFilter.value === key ? 'all' : key }
const frozenOrder = ref(null)
let orderTimer
const freezeOrder = () => {
  if (!faultsFirst.value) return
  frozenOrder.value ||= new Map(displayServers.value.map((s, i) => [s._key, i]))
  clearTimeout(orderTimer)
  if (!expandedKey.value && !editServerTarget.value && !detailModalOpen.value && !pingModalOpen.value) {
    orderTimer = setTimeout(() => { frozenOrder.value = null }, 1600)
  }
}
watch([sortKey, sortDir, latencyWindow, faultsFirst, faultFilter], () => { frozenOrder.value = null })
const displayServers = computed(() => {
  const list = matching.value.filter(filters[faultFilter.value])
  const order = frozenOrder.value
  if (order && faultsFirst.value) return list.sort((a, b) => (order.get(a._key) ?? Infinity) - (order.get(b._key) ?? Infinity))
  return sortServers(list, {
    latencyWindow: latencyWindow.value,
    sortKey: sortKey.value, sortDir: sortDir.value, faultsFirst: faultsFirst.value,
    offlineLast: !canReorder.value, isOnlineFn: s => s._metrics.online, now: nowTick.value
  })
})

watch([detailModalOpen, pingModalOpen, editServerTarget, expandedKey], values => {
  if (values.some(Boolean) && faultsFirst.value) {
    freezeOrder()
  } else freezeOrder()
})

const sortOptions = computed(() => [
  { key: 'default', label: t('sortDefault') },
  { key: 'name', label: t('sortName') },
  { key: 'trafficUsed', label: t('sortTrafficUsed') },
  { key: 'trafficRemaining', label: t('sortTrafficRemaining') },
  { key: 'bandwidth', label: t('sortBandwidth') },
  { key: 'latency', label: t('sortLatency') },
  { key: 'packetLoss', label: t('sortPacketLoss') },
  { key: 'disk', label: t('sortDisk') },
  { key: 'memory', label: t('sortMemory') },
  { key: 'cpu', label: t('sortCpu') },
  { key: 'load', label: t('sortLoad') },
  ...TABLE_COLUMNS.filter(col => col.probeDef && col.sortKey === sortKey.value)
    .map(col => ({ key: col.sortKey, label: getColumnLabel(col, mergedSysConfig.value, t) }))
].filter(o => sortVisible(o.key, mergedSysConfig.value, isGuestView.value)))

const handleSelectNode = (server) => {
  activeDetailKey.value = server._key || buildServerKey(server.id, server.apiIndex || 0)
}

const handleOpenPing = (server) => {
  activePingKey.value = server._key || buildServerKey(server.id, server.apiIndex || 0)
}

const handleSelectRegion = (code) => {
  const normalized = String(code || '').trim().toUpperCase()
  selectedRegion.value = (!normalized || selectedRegion.value === normalized) ? '' : normalized
}

// ==================== ADMIN ACTIONS (Per-Node DDNS, Batch, Reorder, CRUD) ====================
const patchFleetServerDdns = (serverKey, nextDdns) => {
  const idx = fleet.value.findIndex(s => s._key === serverKey)
  if (idx < 0) return null
  const updated = { ...fleet.value[idx], ddns: nextDdns }
  const next = [...fleet.value]
  next[idx] = updated
  fleet.value = next
  return updated
}

const handleToggleDdns = async (server) => {
  if (!server?.id) return
  const target = fleet.value.find(s => s._key === server._key)
  if (!target?._adminHydrated || target.apiIndex !== selectedApiIndex.value) return
  // Unbound server -> open Quick DDNS modal pre-checked to enable
  if (ddnsLock.value && !target.ddns?.enabled) return handleEditDdns(target)
  if (!target.ddns?.domain) {
    quickDdnsAutoEnable.value = true
    quickDdnsServer.value = target
    return
  }

  const prevDdns = { ...target.ddns }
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

  // Optimistic toggle (immutable replacement guarantees activeDetailServer & table refresh immediately)
  patchFleetServerDdns(target._key, { ...prevDdns, enabled: nextEnabled })
  ddnsBusyMap[target.id] = true
  try {
    const { adminPost } = await getAdminApi()
    const res = await adminPost({
      action: 'ddns_save',
      server_id: target.id,
      config: nextCfg
    }, target.apiIndex ?? selectedApiIndex.value ?? 0)
    if (res.error) {
      patchFleetServerDdns(target._key, { ...prevDdns, enabled: prevEnabled })
      showAdminToast(res.error, 'error')
      return
    }
    if (res.data?.config) {
      patchFleetServerDdns(target._key, { ...prevDdns, enabled: nextEnabled, ...res.data.config })
    }
    showAdminToast(t('ddnsSavedToast'), 'success')
  } finally {
    ddnsBusyMap[target.id] = false
  }
}

const handleEditDdns = (server) => {
  quickDdnsAutoEnable.value = false
  quickDdnsServer.value = server
}

const handleSyncDdns = async (server) => {
  if (!server?.id || ddnsBusyMap[server.id]) return
  const { matchesDdnsAddress } = await getAdminApi()
  if (ddnsLock.value || !matchesDdnsAddress(server)) return handleEditDdns(server)
  ddnsBusyMap[server.id] = true
  try {
    const { adminPost } = await getAdminApi()
    const res = await adminPost({
      action: 'ddns_sync',
      server_id: server.id,
      force: true
    }, server.apiIndex ?? selectedApiIndex.value ?? 0)
    if (res.error || res.data?.ok === false) {
      const detail = res.data?.results?.[0]?.error || res.error || t('ddnsError')
      showAdminToast(detail, 'error')
    } else {
      const comment = res.data?.results?.[0]?.comment
      showAdminToast(comment ? `${t('ddnsSyncSuccessToast')} (${comment})` : t('ddnsSyncSuccessToast'), 'success')
    }
    await loadAdminOverlay()
  } finally {
    ddnsBusyMap[server.id] = false
  }
}

const handleSyncAllDdns = async () => {
  if (syncingAllDdns.value) return
  if (ddnsLock.value) return handleGoCloudflareSettings()
  const enabledCount = servers.value.filter(s => s.ddns?.enabled && String(s.ddns?.domain || '').trim()).length
  if (enabledCount === 0) {
    showAdminToast(t('ddnsSyncAllNoEnabled'), 'error')
    return
  }
  const confirmMsg = String(t('ddnsSyncAllConfirm') || '').replace('{count}', String(enabledCount))
  if (confirmMsg && actionConfirmRef.value?.confirm) {
    const ok = await actionConfirmRef.value.confirm(
      t('ddnsSyncAllBtn'),
      `${enabledCount} ${t('onlineNodes')}`,
      confirmMsg,
      '',
      '',
      { undoable: false }
    )
    if (!ok) return
  }
  syncingAllDdns.value = true
  try {
    const { adminPost } = await getAdminApi()
    const res = await adminPost({ action: 'ddns_sync', force: true }, selectedApiIndex.value || 0)
    if (res.error) {
      showAdminToast(res.error, 'error')
      return
    }
    const count = Array.isArray(res.data?.results) ? res.data.results.length : 0
    showAdminToast(`${t('ddnsSyncAllDoneToast')}${count ? ` (${count})` : ''}`, 'success')
    await loadAdminOverlay()
  } finally {
    syncingAllDdns.value = false
  }
}

const toggleBatchMode = () => {
  batchMode.value = !batchMode.value
  if (!batchMode.value) {
    selectedIds.value = []
  }
}

const handleToggleSelect = (id) => {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

const handleToggleSelectAll = () => {
  const keys = new Set(selectedIds.value)
  const remove = allSelected.value
  for (const s of displayServers.value) {
    if (remove) keys.delete(s._key)
    else keys.add(s._key)
  }
  selectedIds.value = [...keys]
}

const handleBatchDelete = async () => {
  const { adminPost } = await getAdminApi()
  const targets = selectedServersForBatch.value
  const site = selectedApiIndex.value
  if (!batchMode.value || !targets.length) return
  const names = targets.map(s => s.name || s.id).join(' · ')
  if (!actionConfirmRef.value?.confirm) return
  const ok = await actionConfirmRef.value.confirm(
    t('batchDeleteBtn'),
    `${targets.length} · ${names}`,
    `${t('batchDeleteBtn')} (${targets.length}) · ${t('siteNumber')} ${site + 1}`,
    'DELETE'
  )
  if (!ok) return
  const res = await adminPost({
    action: 'batch_delete',
    ids: targets.map(s => s.id)
  }, site)
  if (site !== selectedApiIndex.value) return
  if (res.error) {
    showAdminToast(res.error, 'error')
    return
  }
  selectedIds.value = []
  showAdminToast(t('batchDeleteBtn'), 'success')
  await loadDashboard({ initial: false })
}

const handleReorder = async keys => {
  const { adminPost } = await getAdminApi()
  const site = selectedApiIndex.value
  if (!canReorder.value || keys.length !== servers.value.length) return
  const targets = batchTargets(servers.value, keys, site)
  if (!targets.length) return
  const result = await persistOrder(fleet, keys, () => adminPost({ action: 'save_order', orders: targets.map(s => s.id) }, site),
    () => site === selectedApiIndex.value)
  if (!result) return
  if (!result.success) {
    showAdminToast(result.error || t('loadError'), 'error')
    await loadAdminOverlay()
    return
  }
  showAdminToast(t('orderSaved'), 'success')
}

const handleGoCloudflareSettings = () => {
  navigateAdmin('settings', 'cloudflare')
  if (route.path !== '/admin') {
    router.push({ path: '/admin', query: { tab: 'settings', section: 'cloudflare' } })
  }
}

const openCommand = (server = null) => {
  if (!adminMode.value || !adminSettingsLoaded.value) {
    showAdminToast(t('loadError'), 'error')
    return
  }
  if (server) copyCmdServer.value = server
}

const handleServerMutated = async () => {
  await loadDashboard({ initial: false })
}

const handleServerDeleted = async (deletedId) => {
  if (activeDetailServer.value && String(activeDetailServer.value.id) === String(deletedId)) {
    activeDetailKey.value = ''
  }
  if (activePingServer.value && String(activePingServer.value.id) === String(deletedId)) {
    activePingKey.value = ''
  }
  await handleServerMutated()
}

// Unified modal-first node editor entrypoint (narrow viewport / touch -> new Tab)
const handleOpenEditServer = async (server) => {
  if (!adminMode.value || !server?.id) return
  const apiIdx = server.apiIndex ?? selectedApiIndex.value ?? 0

  if (shouldOpenEditInNewTab()) {
    const url = buildAdminEntryUrl({ editServerId: server.id, apiIndex: apiIdx })
    openUrlInNewTab(url)
    return
  }

  if (
    adminMode.value &&
    server._adminHydrated &&
    adminSettingsLoaded.value &&
    apiIdx === (selectedApiIndex.value || 0)
  ) {
    editServerTarget.value = server
    return
  }

  if (editHydrating.value) return
  editHydrating.value = true
  try {
    const { hydrateAdminServerForEdit } = await getAdminApi()
    const hydrated = await hydrateAdminServerForEdit(server, apiIdx)
    if (destroyed) return
    if (hydrated.error || !hydrated.server) {
      showAdminToast(hydrated.error || t('loadError'), 'error')
      return
    }
    if (hydrated.settings) {
      ddnsLock.value = hydrated.ddnsLock
      adminSettings.value = hydrated.settings
      if (apiIdx === (selectedApiIndex.value || 0)) {
        adminSettingsLoaded.value = true
      }
      adminGlobalDdnsEnabled.value = Boolean(
        hydrated.settings.cf_dns_enabled === true ||
        hydrated.settings.cf_dns_enabled === 'true'
      )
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
</script>

<template>
  <main ref="root" @pointerdown="freezeOrder" @keydown="freezeOrder" @wheel.passive="freezeOrder" @touchmove.passive="freezeOrder" :data-band="band" class="cf-dashboard min-w-0 mx-auto w-full max-w-[1360px] flex-1 space-y-4 px-4 py-4">
    <ShieldBanner />
    <!-- Optional Server-Configured Announcement Banner (theme_options) -->
    <div
      v-if="themeOptions.alertEnabled && (themeOptions.alertTitle || themeOptions.alertContent)"
      class="emerald-surface rounded-xl border border-emerald-500/25 px-4 py-3 text-xs"
    >
      <div v-if="themeOptions.alertTitle" class="mb-0.5 font-semibold text-foreground">
        {{ themeOptions.alertTitle }}
      </div>
      <div v-if="themeOptions.alertContent" class="whitespace-pre-line text-muted-foreground">
        {{ themeOptions.alertContent }}
      </div>
    </div>

    <!-- Loading State -->
    <div v-if="loading" class="flex flex-col items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
      <Icon icon="tabler:loader-2" width="24" height="24" class="animate-spin text-emerald-500" />
      <span>{{ t('loading') }}</span>
    </div>

    <!-- Explicit Error State (never silent redirect) -->
    <div
      v-else-if="loadError"
      class="emerald-surface mx-auto max-w-xl space-y-2 rounded-xl border border-rose-500/35 bg-rose-500/8 p-5 text-xs"
    >
      <div class="flex items-center gap-2 font-semibold text-rose-500">
        <Icon icon="tabler:alert-triangle" width="18" height="18" />
        <span>{{ t('loadError') }}: {{ loadError }}</span>
      </div>
      <p v-if="hasCorsError" class="text-muted-foreground">{{ t('corsHint') }}</p>
      <button
        type="button"
        class="rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
        @click="loadDashboard({ initial: true })"
      >
        {{ t('retry') }}
      </button>
    </div>

    <template v-else>
      <!-- Visitor Preview WYSIWYG Banner (shown only when logged-in admin toggles Visitor Preview) -->
      <div
        v-if="isPreviewingAsGuest"
        data-guest-banner
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-200"
      >
        <div class="flex min-w-0 items-center gap-2">
          <Icon icon="tabler:eye" width="16" height="16" class="shrink-0" />
          <span class="min-w-0">
            <strong>{{ t('guestPreviewBannerTitle') }}</strong> · {{ t('guestPreviewBannerSub', { count: effectiveGuestHidden.length }) }}
          </span>
        </div>
        <button
          type="button"
          data-toggle-guest-preview
          class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-card px-2.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-500/10 dark:text-emerald-300"
          @click="toggleVisitorPreview"
        >
          <Icon icon="tabler:layout-dashboard" width="14" height="14" />
          <span>{{ t('guestPreviewReturnBtn') }}</span>
        </button>
      </div>

      <!-- Overview KPI Cards + Optional 2D World Map with Country Outlines -->
      <OverviewStats
        :small="band === 's'"
        :stats="displayStats"
        :servers="servers"
        :region-stats="displayRegionStats"
        :selected-region="selectedRegion"
        :guest-view="isGuestView"
        :guest-edit-mode="inlineEditActive"
        :guest-hidden-metrics="effectiveGuestHidden"
        @select-region="handleSelectRegion"
        @toggle-guest-hide="toggleGuestHideKey"
      />

      <div ref="filterBar" class="cf-filterbar"
        :class="{
          'cf-embed-filter': appState.embedMode.value && effectiveViewMode === 'list',
          'border-b border-border shadow-[0_4px_12px_-6px_rgba(15,23,42,0.16)] dark:shadow-[0_6px_14px_-6px_rgba(0,0,0,0.5)]': effectiveViewMode === 'card'
        }"
        :style="{ top: appState.embedMode.value ? '0' : headerHeight + 'px' }">
        <FleetConnection v-if="appState.embedMode.value && sources.length" />
        <div ref="chipTrack" class="cf-chips" :data-edge="edge" @scroll.passive="syncChips">
          <div class="flex items-center gap-1" role="group" :aria-label="t('filterStatusGroup')" data-filter-group="status">
            <button v-for="key in chips" :key="key" type="button" :aria-pressed="faultFilter === key"
              @click="chooseFilter(key)">
              {{ t('chip_' + key) }} <strong>{{ counts[key] }}</strong>
            </button>
          </div>
          <template v-if="!perf.showWorldMap && regionChips.length > 0 && !(isGuestView && effectiveGuestHidden.includes('location'))">
            <span
              class="cf-filter-divider self-center"
              role="separator"
              :aria-orientation="band === 's' ? 'horizontal' : 'vertical'"
              data-filter-divider
            />
            <div class="flex items-center gap-1" role="group" :aria-label="t('filterRegionGroup')" data-filter-group="region">
              <button
                v-for="chip in regionChips"
                :key="chip.code"
                type="button"
                :aria-pressed="selectedRegion === chip.code"
                :data-filter-region="chip.code"
                :class="inlineEditActive && draftGuestHidden.includes('location') ? '!border-dashed !border-amber-500/60 opacity-65' : ''"
                class="inline-flex items-center gap-1"
                @click="handleSelectRegion(chip.code)"
              >
                <img v-if="chip.flagUrl" :src="chip.flagUrl" :alt="chip.code" class="size-3.5 shrink-0 rounded-[2px] object-cover" loading="lazy">
                <span>{{ chip.code }}</span>
                <strong>{{ chip.count }}</strong>
              </button>
            </div>
          </template>
        </div>
        <button
          v-if="!(isGuestView && effectiveGuestHidden.includes('location'))"
          type="button"
          :aria-pressed="perf.showWorldMap"
          :aria-label="t('perfWorldMap')"
          :title="t('perfWorldMap')"
          class="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-xs hover:bg-muted aria-pressed:bg-accent aria-pressed:text-accent-foreground"
          @click="perf.showWorldMap = !perf.showWorldMap"
        >
          <Icon icon="tabler:world" width="18" /><span class="hidden sm:inline">{{ t('perfWorldMap') }}</span>
        </button>
        <button v-if="band === 's'" type="button" class="inline-flex items-center justify-center rounded-lg border border-border"
          :aria-label="t('dashboardOptions')" :aria-expanded="controlsOpen" @click="controlsOpen = !controlsOpen">
          <ControlIcon name="options" :size="18" />
        </button>
      </div>

      <div v-show="controlsOpen || band !== 's'" class="space-y-3">
      <!-- Subtle Reminder if nodes have DDNS enabled while global DDNS is OFF -->
      <div
        v-if="adminMode && !adminGlobalDdnsEnabled && hasAnyEnabledDdnsNode"
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300"
      >
        <div class="flex items-center gap-2">
          <Icon icon="tabler:info-circle" width="15" height="15" class="shrink-0" />
          <span>{{ t('ddnsGlobalDisabledBanner') }}</span>
        </div>
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-500/40 bg-background px-2.5 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-500/10 dark:text-amber-300"
          @click="handleGoCloudflareSettings"
        >
          <span>{{ t('navSettingsCloudflare') }}</span>
          <Icon icon="tabler:arrow-right" width="12" height="12" />
        </button>
      </div>

      <!-- ==================== ADMIN ACTION BAR (Logged-in Admin Mode) ==================== -->
      <div v-if="adminMode" class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-if="selectedRegion && perf.showWorldMap"
              type="button"
              data-region-filter-chip="true"
              class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/12 px-2.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/20 dark:text-emerald-400"
              :title="t('clearFilter')"
              @click="selectedRegion = ''"
            >
              <Icon icon="tabler:map-pin" width="13" height="13" />
              <span>{{ t('regionFilterLabel') }}: {{ getRegionDisplayName(selectedRegion, currentLang) }}</span>
              <ControlIcon name="close" :size="13" />
            </button>
          </div>

          <!-- Primary & Secondary Admin Action Buttons -->
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              :class="guestDirtyCount > 0
                ? 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted'
                : 'inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400'"
              @click="showAddModal = true"
            >
              <Icon icon="tabler:plus" width="14" height="14" />
              <span>{{ t('addServerBtn') }}</span>
            </button>

            <button
              type="button"
              v-if="!ddnsLock"
              :disabled="syncingAllDdns"
              :title="t('syncAllDdnsTip')"
              class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-55"
              @click="handleSyncAllDdns"
            >
              <Icon icon="tabler:world-upload" width="14" height="14" :class="syncingAllDdns ? 'animate-spin text-emerald-500' : 'text-emerald-600 dark:text-emerald-400'" />
              <span class="hidden sm:inline">{{ t('syncAllDdnsBtn') }}</span>
            </button>

            <button
              type="button"
              class="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors"
              :class="batchMode
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-border/70 bg-card text-foreground hover:bg-muted'"
              @click="toggleBatchMode"
            >
              <Icon icon="tabler:checklist" width="14" height="14" />
              <span>{{ batchMode ? t('exitBatchSortBtn') : t('batchSortBtn') }}</span>
            </button>

          </div>
        </div>

        <!-- Contextual Batch / Drag-Sort Action Bar (Only when Batch/Sort is ON) -->
        <div
          v-if="batchMode"
          class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/8 px-3.5 py-2 text-xs"
        >
          <div class="flex flex-wrap items-center gap-2.5">
            <span class="font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
              {{ t('selectedCount') }}: {{ selectedIds.length }}
            </span>
            <button
              type="button"
              class="rounded-md border border-border/70 bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
              @click="handleToggleSelectAll"
            >
              {{ allSelected ? t('clearSelectionBtn') : t('selectAllBtn') }}
            </button>
            <span class="hidden items-center gap-1 text-xs text-muted-foreground md:inline-flex">
              <Icon icon="tabler:grip-vertical" width="13" height="13" />
              <span>{{ canReorder ? t('dragSortHint') : t('sortLocked') }}</span>
            </span>
          </div>

          <div class="basis-full break-all">
            {{ t('siteNumber') }} {{ selectedApiIndex + 1 }} · {{ selectedServersForBatch.map(s => s.name || s.id).join(' · ') }}
            <strong v-if="hiddenCount">{{ t('hiddenSelected') }} {{ hiddenCount }}</strong>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              :disabled="!selectedServersForBatch.length"
              class="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 dark:bg-emerald-500 dark:text-slate-950"
              @click="showBatchEditModal = true"
            >
              <Icon icon="tabler:pencil" width="13" height="13" />
              <span>{{ t('batchEditBtn') }}</span>
            </button>
            <button
              type="button"
              :disabled="!selectedServersForBatch.length"
              class="inline-flex h-7 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-45"
              @click="handleBatchDelete"
            >
              <Icon icon="tabler:trash" width="13" height="13" />
              <span>{{ t('batchDeleteBtn') }}</span>
            </button>
            <button
              type="button"
              class="inline-flex h-7 items-center rounded-lg border border-border/70 bg-background px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              @click="toggleBatchMode"
            >
              {{ t('exitBatchSortBtn') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Unified 2-Row Zero-Jump Toolbar: Mode Controls + Left-Aligned Search -->
      <div class="space-y-2">
        <!-- Row 1: Cascading Row-Table Controls + Sort -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <!-- 1. Card View vs Row View (Hidden in Admin Mode: strictly Row-Only) -->
            <div
              v-if="!adminMode && band !== 's'"
              role="group"
              data-toolbar-view="true"
              class="inline-flex h-8 items-center overflow-hidden rounded-lg border border-border/70 bg-card p-0.5 text-xs"
            >
              <button
                type="button"
                class="inline-flex h-full items-center gap-1 rounded-md px-2.5 font-medium transition-colors"
                :aria-pressed="viewMode === 'card'"
                :class="viewMode === 'card'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'text-muted-foreground hover:text-foreground'"
                :title="t('viewCard')"
                @click="viewMode = 'card'"
              >
                <Icon icon="tabler:layout-grid" width="14" height="14" />
                <span>{{ t('viewCard') }}</span>
              </button>
              <button
                type="button"
                class="inline-flex h-full items-center gap-1 rounded-md px-2.5 font-medium transition-colors"
                :aria-pressed="viewMode === 'list'"
                :class="viewMode === 'list'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'text-muted-foreground hover:text-foreground'"
                :title="t('viewList')"
                @click="viewMode = 'list'"
              >
                <Icon icon="tabler:table" width="14" height="14" />
                <span>{{ t('viewList') }}</span>
              </button>
            </div>

            <ColumnManagerPopover
              v-if="band !== 's' || effectiveViewMode === 'list'"
              data-toolbar-colmanager="true"
              :disabled="effectiveViewMode !== 'list'"
              :available-columns="tableLayoutMeta.availableColumns"
              :hidden-columns="hiddenColumns"
              :sys-config="mergedSysConfig"
              @toggle-hide="toggleColumnVisibility"
              @reset="resetColumnPreferences"
            />

            <!-- Item 133: Neutral Guest Visibility Config Trigger + Desktop Popover / Mobile Sheet (Admin Only) -->
            <div v-if="adminMode" class="relative inline-flex items-center">
              <button
                ref="guestHideTriggerRef"
                type="button"
                data-open-guest-hide
                :data-inline-mode="inlineEditActive ? 'true' : 'false'"
                :aria-pressed="inlineEditActive"
                :aria-expanded="guestPopoverOpen"
                :title="guestHideBtnTitle"
                class="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors"
                :class="inlineEditActive
                  ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-border/70 bg-card text-muted-foreground hover:border-emerald-500/40 hover:text-foreground'"
                @click.stop="toggleGuestEditMode"
              >
                <Icon icon="tabler:eye-off" width="14" height="14" />
                <span>{{ t('guestHideBtn') }}</span>
                <span
                  v-if="draftHiddenCount > 0"
                  data-hidden-count
                  class="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border px-1.5 text-xs font-semibold leading-none tabular-nums"
                  :class="inlineEditActive
                    ? 'border-transparent bg-emerald-600/18 text-emerald-800 dark:bg-emerald-400/25 dark:text-emerald-200'
                    : 'border-border bg-muted text-muted-foreground'"
                >
                  {{ draftHiddenCount }}
                </span>
              </button>

              <GuestVisibilityPopover
                :open="guestPopoverOpen"
                :hidden-metrics="draftGuestHidden"
                :anchor-el="guestHideTriggerRef"
                @close="guestPopoverOpen = false"
                @toggle="toggleGuestHideKey"
                @reset-all="resetGuestHideAllPublic"
                @preview-guest="handlePreviewFromSheet"
              />
            </div>

            <!-- Quick WYSIWYG Guest Preview Toggle (Admin Only) -->
            <button
              v-if="adminMode"
              type="button"
              data-toggle-guest-preview
              aria-pressed="false"
              class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-emerald-500/40 hover:text-foreground"
              @click="toggleVisitorPreview"
            >
              <Icon icon="tabler:eye" width="14" height="14" />
              <span>{{ t('guestPreviewBtn') }}</span>
            </button>

            <div v-if="mergedSysConfig.show_three_net_details && !(isGuestView && effectiveGuestHidden.includes('probes'))" class="cf-latency-window inline-flex items-center gap-2 text-xs">
              <span>{{ t('latencyWindowLabel') }}</span>
              <SelectMenu
                data-latency-window-select
                size="sm"
                :min-width="84"
                :model-value="latencyWindow"
                :aria-label="t('latencyWindowLabel')"
                :title="t('latencyWindowTip')"
                :options="LATENCY_TIMEFRAMES.map(key => ({ value: key, label: key === 'now' ? t('latencyWindowNow') : key }))"
                @change="setLatencyWindow($event)"
              />
            </div>
          </div>

          <!-- 排序与故障优先 -->
          <div
            data-toolbar-sort="true"
            class="ml-auto flex h-8 max-w-full items-center overflow-hidden rounded-lg border border-border/70 bg-card text-xs"
          >
            <button type="button" class="h-full shrink-0 rounded-lg px-2 text-xs aria-pressed:bg-muted" :aria-pressed="faultsFirst"
              @click="faultsFirst = !faultsFirst">{{ t('faultsFirst') }}</button>
            <SelectMenu
              size="sm"
              borderless
              :min-width="112"
              :model-value="sortKey"
              :aria-label="t('sortLabel')"
              :options="sortOptions.map(opt => ({ value: opt.key, label: opt.label }))"
              @change="selectSortKey($event)"
            />
            <button
              type="button"
              class="inline-flex h-full w-7 shrink-0 items-center justify-center border-l border-border/60 text-muted-foreground hover:bg-muted hover:text-foreground"
              :aria-label="sortDir === 1 ? t('sortAsc') : t('sortDesc')"
              :title="sortDir === 1 ? t('sortAsc') : t('sortDesc')"
              @click="toggleSortDir"
            >
              <ControlIcon :name="sortDir === 1 ? 'ascending' : 'descending'" :size="15" />
            </button>
          </div>
        </div>

        <!-- Row 2: Left-Aligned Search + Group Tabs -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex w-full max-w-full flex-wrap items-center gap-2 sm:w-auto">
            <!-- Left-Aligned Search -->
            <div data-toolbar-search="true" class="relative w-full shrink-0 sm:w-auto">
              <Icon
                icon="tabler:search"
                width="14"
                height="14"
                class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <input
                v-model="searchQuery"
                type="text"
                :placeholder="t('searchPlaceholder')"
                class="h-8 w-full rounded-lg border border-border/70 bg-card pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-emerald-500/60 focus:outline-none sm:w-64"
              >
            </div>

            <!-- Group Tabs -->
            <div class="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border/70 bg-muted/45 p-0.5">
              <button
                v-for="group in groups"
                :key="group"
                type="button"
                class="h-7 shrink-0 rounded-md px-2.5 text-xs font-medium transition-colors"
                :class="selectedGroup === group
                  ? 'bg-background text-emerald-600 shadow-xs dark:text-emerald-400'
                  : 'text-muted-foreground hover:text-foreground'"
                @click="selectedGroup = group"
              >
                {{ group === 'all' ? t('allNodes') : group }}
              </button>
            </div>

            <!-- Active Region Filter Chip (Visitor Mode: set by clicking a country/pin on the 2D World Map) -->
            <button
              v-if="selectedRegion && !adminMode && !(isGuestView && effectiveGuestHidden.includes('location'))"
              type="button"
              data-region-filter-chip="true"
              class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/12 px-2.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/20 dark:text-emerald-400"
              :title="t('clearFilter')"
              @click="selectedRegion = ''"
            >
              <Icon icon="tabler:map-pin" width="13" height="13" />
              <span>{{ t('regionFilterLabel') }}: {{ getRegionDisplayName(selectedRegion, currentLang) }}</span>
              <ControlIcon name="close" :size="13" />
            </button>
          </div>
        </div>

        <!-- Inline Edit Mode Hint Strip (ONLY visible when inlineEditActive === true) -->
        <div
          v-if="inlineEditActive"
          data-inline-hint
          class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
        >
          <div class="flex min-w-0 items-center gap-2">
            <Icon icon="tabler:eye-off" width="15" height="15" class="shrink-0" />
            <span class="min-w-0">
              <strong>{{ t('guestHideEditBarTitle') }}</strong>：{{ t('guestHideEditBarHint') }}
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <button
              v-if="!guestPopoverOpen"
              type="button"
              data-reopen-guest-popover
              class="rounded-md px-2 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-300"
              @click="guestPopoverOpen = true"
            >
              {{ t('guestHideOpenList') }}
            </button>
            <button
              type="button"
              data-exit-inline
              class="rounded-md px-2 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-300"
              @click="exitGuestEditMode"
            >
              {{ t('guestHideExitEdit') }}
            </button>
          </div>
        </div>

        <!-- Compact Unsaved Dirty Save Bar (persists cleanly even after exiting Edit Mode!) -->
        <div
          class="cf-collapse-grid"
          :data-open="adminMode && guestDirtyCount > 0"
          :inert="!(adminMode && guestDirtyCount > 0)"
        >
          <div class="cf-collapse-inner">
            <div
              data-dirty-save-bar
              class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-500/45 bg-card px-3.5 py-2.5 text-xs shadow-md shadow-slate-900/10 dark:shadow-black/45"
            >
              <div class="flex flex-wrap items-center gap-2 text-foreground">
                <Icon icon="tabler:shield-check" width="16" height="16" class="shrink-0 text-emerald-600 dark:text-emerald-400" />
                <strong class="tabular-nums">{{ t('guestHideDirtyCount', { count: guestDirtyCount }) }}</strong>
                <span class="text-muted-foreground">{{ t('guestHideDirtySub') }}</span>
                <span
                  v-if="oneSideTrafficRate"
                  class="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300"
                >
                  <Icon icon="tabler:alert-triangle" width="13" height="13" class="shrink-0" />
                  <span>{{ t('guestHideOneSideWarn') }}</span>
                </span>
              </div>
              <div class="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  data-revert-draft
                  :disabled="savingGuestHidden"
                  class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  @click="revertGuestHideDraft"
                >
                  <Icon icon="tabler:rotate-2" width="14" height="14" />
                  <span>{{ t('guestHideRevert') }}</span>
                </button>
                <button
                  type="button"
                  data-save-draft
                  :disabled="savingGuestHidden"
                  class="inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:opacity-65 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
                  @click="requestSaveGuestHidden"
                >
                  <Icon :icon="savingGuestHidden ? 'tabler:loader-2' : 'tabler:check'" width="14" height="14" :class="savingGuestHidden ? 'animate-spin' : ''" />
                  <span>{{ savingGuestHidden ? t('guestHideSavingBtn') : t('guestHideSaveBtn') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      </div>
      <!-- Empty state -->
      <div
        v-if="displayServers.length === 0"
        class="emerald-surface rounded-xl border border-border/70 py-14 text-center text-xs text-muted-foreground"
      >
        {{ t('noNodes') }}
        <button type="button" class="block mx-auto" @click="searchQuery = ''; selectedGroup = 'all'; selectedRegion = ''; faultFilter = 'all'">
          {{ t('clearFilter') }}
        </button>
      </div>

      <NodeList
        v-else-if="effectiveViewMode === 'list'"
        :servers="displayServers"
        :all-servers="servers"
        :sys-config="mergedSysConfig"
        :is-logged-in="adminMode"
        :admin-mode="adminMode"
        :batch-mode="batchMode"
        :can-reorder="canReorder"
        :sticky-top="tableTop"
        v-model:expanded-key="expandedKey"
        :selected-ids="selectedIds"
        :ddns-lock="ddnsLock" :global-ddns-enabled="adminGlobalDdnsEnabled"
        :ddns-busy-map="ddnsBusyMap"
        :hidden-columns="hiddenColumns"
        :column-widths="columnWidths"
        :latency-window="latencyWindow"
        :sort-key="sortKey"
        :sort-dir="sortDir"
        :guest-edit-mode="inlineEditActive"
        :guest-hidden-metrics="effectiveGuestHidden"
        :guest-view="isGuestView"
        @select-node="handleSelectNode"
        @open-ping="handleOpenPing"
        @sort="selectSortKey"
        @resize-column="({ key, width }) => setColumnWidth(key, width)"
        @reset-column-width="resetColumnWidth"
        @layout-meta="meta => { tableLayoutMeta = meta }"
        @toggle-ddns="handleToggleDdns"
        @edit-ddns="handleEditDdns"
        @sync-ddns="handleSyncDdns"
        @copy-cmd="openCommand"
        @edit-server="handleOpenEditServer"
        @delete-server="srv => { deleteServerTarget = srv }"
        @toggle-select="handleToggleSelect"
        @toggle-select-all="handleToggleSelectAll"
        @reorder="handleReorder"
        @toggle-guest-hide="toggleGuestHideKey"
      />

      <!-- Card Grid View (Visitor Mode only) -->
      <div
        v-else
        class="cf-cards"
      >
        <NodeCard
          v-for="srv in displayServers"
          :key="srv._key"
          :server="srv"
          v-model:expanded-key="expandedKey"
          :latency-window="latencyWindow"
          :is-logged-in="adminMode"
          :guest-view="isGuestView"
          :guest-hidden-metrics="effectiveGuestHidden"
          @select-node="handleSelectNode"
          @open-ping="handleOpenPing"
          @edit-server="handleOpenEditServer"
        />
      </div>
    </template>

    <!-- Homepage Full Detail Modal (reuses subscribe=all WS, zero extra WS) -->
    <ServerDetailModal
      v-model:open="detailModalOpen"
      :server="activeDetailServer"
      :sys-config="activeDetailServer?.sysConfig"
      :is-logged-in="adminMode"
      :admin-mode="adminMode"
      :ddns-busy="Boolean(activeDetailServer && ddnsBusyMap[activeDetailServer.id])"
      :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
      :edit-loading="editHydrating"
      @edit-node="handleOpenEditServer"
      @copy-cmd="openCommand"
      @toggle-ddns="handleToggleDdns"
      @edit-ddns="handleEditDdns"
      @sync-ddns="handleSyncDdns"
      @delete-server="srv => { deleteServerTarget = srv }"
      @go-cloudflare-settings="() => { activeDetailKey = ''; handleGoCloudflareSettings() }"
    />

    <!-- Homepage Quick Ping Modal (reuses subscribe=all WS, single /api/history/all) -->
    <PingQuickModal
      v-model:open="pingModalOpen"
      :server="activePingServer"
      :sys-config="activePingServer?.sysConfig"
      :is-logged-in="adminMode"
      :admin-mode="adminMode"
    />

    <!-- Live WS Timeout Continuation Modal -->
    <LiveConnectionTimeoutModal
      :open="showTimeoutModal"
      @close="handleTimeoutClose"
      @continue="handleTimeoutContinue"
    />

    <!-- Lazy Edit Modal (mounted strictly in adminMode; hidden in Visitor Preview; zero visitor JS) -->
    <EditServerModal
      v-if="adminMode && Boolean(editServerTarget)"
      :open="Boolean(editServerTarget)"
      :server="editServerTarget"
      :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
      :settings="adminSettings"
      :api-index="editServerTarget?.apiIndex ?? selectedApiIndex"
      @close="editServerTarget = null"
      @saved="handleServerMutated"
    />

    <!-- Lazy Admin Modals (mounted strictly when logged in & in adminMode) -->
    <template v-if="adminMode">
      <QuickDdnsModal
        :open="Boolean(quickDdnsServer)"
        :server="quickDdnsServer"
        :global-ddns-enabled="adminGlobalDdnsEnabled" :ddns-lock="ddnsLock"
        :auto-enable="quickDdnsAutoEnable"
        :api-index="quickDdnsServer?.apiIndex ?? selectedApiIndex"
        @close="quickDdnsServer = null"
        @updated="loadAdminOverlay()"
      />
      <AddServerModal
        :open="showAddModal"
        :key="selectedApiIndex" :settings="adminSettings"
        :groups="groups.filter(g => g !== 'all')"
        :api-index="selectedApiIndex"
        @close="showAddModal = false"
        @created="handleServerMutated"
      />
      <BatchEditModal
        :open="showBatchEditModal"
        :servers="selectedServersForBatch"
        :api-index="selectedApiIndex"
        @close="showBatchEditModal = false"
        @saved="handleServerMutated"
      />
      <CopyCommandModal
        :key="`command-${selectedApiIndex}`"
        :open="Boolean(copyCmdServer)"
        :server="copyCmdServer"
        :settings="adminSettings"
        :api-index="copyCmdServer?.apiIndex ?? selectedApiIndex"
        @close="copyCmdServer = null"
      />
      <DeleteServerModal
        :open="Boolean(deleteServerTarget)"
        :server="deleteServerTarget"
        :api-index="deleteServerTarget?.apiIndex ?? selectedApiIndex"
        @close="deleteServerTarget = null"
        @deleted="handleServerDeleted"
      />
      <DangerConfirmModal
        ref="guestConfirmRef"
        :confirm-label="t('guestHideConfirmBtn')"
        :confirm-disabled="savingGuestHidden"
      />
      <DangerConfirmModal ref="actionConfirmRef" />
    </template>
  </main>
</template>
