import { aggregateArchive } from '../../shared/latencyArchiveRollup.js'
import { normalizeGuestHiddenMetrics, unionGuestHiddenMetrics } from '../../shared/guestHiddenMetrics.js'
import { staticMode, snapshot, historyFile, snapshotGeneratedAt, snapshotRevision, recentServers } from './staticMode.js'
import { subscriptionFrame } from '../../utils/liveSubscription.js'
import { safeStorage } from './safeStorage.js'
import { observeShield, shieldEpoch, shields } from './shieldMonitor.js'
import { getApiBases, getInitialTitle, getWsBaseByIndex, hasMultipleApiBases } from './config.js'
import {
  ALLOWED_HISTORY_HOURS,
  DEFAULT_HISTORY_HOURS,
  DEFAULT_SITE_TITLE,
  FRONTEND_WS_TIMEOUT_MINUTES_MAX,
  LATENCY_WINDOW,
  STORAGE,
  TIME
} from './constants.js'
import { http, setTurnstileEnabled } from './http.js'
import { extractSampleMetrics } from './sampleMerge.js'
import { normalizeTimestamp } from './time.js'
import {
  exchanges,
  clearStoredTurnstile,
  getStoredTurnstileToken,
  getStoredTurnstileVerified,
  isTruthyConfig,
  setStoredTurnstileToken,
  setStoredTurnstileVerified,
  turnstileScope
} from './turnstile.js'

/**
 * STRICT COMPLIANCE WITH theme-ai-prompt.md:
 * This module ONLY calls the 7 approved public endpoints:
 *   1. GET  /api/config        (fetched ONCE per page lifecycle, cached in memory)
 *   2. GET  /api/servers       (entry, visibility restore, Shield snapshots and handshake probes)
 *   3. GET  /api/server?id=    (standalone /#/server/:id detail page only)
 *   4. GET  /api/history/all   (shared dedup cache across LoadCharts + PingLossChart)
 *   5. WSS  /api/ws            (subscribe=all on Dashboard, subscribe=<id> on ServerDetail)
 *   6. GET  /api/history/archive (长期延迟日归档)
 *   7. POST /api/theme_options (logged-in theme_options write only)
 */

const listConfig = new Map()
function readMetaGuestHiddenMetrics() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return []
  const meta = document.querySelector('meta[name="cfsmx-guest-hidden-metrics"]')?.getAttribute('content')
  return meta ? normalizeGuestHiddenMetrics(meta) : []
}

export function displayConfig(index, single = {}) {
  const base = cachedSiteConfigs?.[index]?.data || {}
  const list = listConfig.get(index) || {}
  const config = { ...list, ...single }
  // Pick public keys explicitly. Never project the full account configuration.
  for (const key of ['show_tf', 'show_price', 'show_expire', 'show_three_net_details']) {
    config[key] = isTruthyConfig(config[key] ?? base[key] ?? false)
  }
  for (const key of ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
    config[key + '_name'] ||= base[key + '_name']
  }
  const resolvedHidden = single.guest_hidden_metrics !== undefined
    ? normalizeGuestHiddenMetrics(single.guest_hidden_metrics)
    : list.guest_hidden_metrics !== undefined
      ? normalizeGuestHiddenMetrics(list.guest_hidden_metrics)
      : base.guest_hidden_metrics !== undefined
        ? normalizeGuestHiddenMetrics(base.guest_hidden_metrics)
        : readMetaGuestHiddenMetrics()
  config.guest_hidden_metrics = resolvedHidden
  if (Number(base.theme_options?.three_net_panel_count ?? config.three_net_panel_count ?? 3) === 0) {
    config.show_three_net_details = false
  }
  return config
}

export function updateCachedGuestHiddenMetrics(nextHiddenMetrics, apiIndex = 0) {
  const normalized = normalizeGuestHiddenMetrics(nextHiddenMetrics)
  if (cachedSiteConfigs?.[apiIndex]?.data) {
    cachedSiteConfigs[apiIndex].data = {
      ...cachedSiteConfigs[apiIndex].data,
      guest_hidden_metrics: normalized
    }
  }
  const existing = listConfig.get(apiIndex)
  if (existing) {
    listConfig.set(apiIndex, { ...existing, guest_hidden_metrics: normalized })
  }
}

let cachedSiteConfigs = null
let pendingConfigPromise = null

// Short-lived shared cache + in-flight deduplication for /api/history/all so LoadCharts
// and PingLossChart inside the same Detail view NEVER send two requests for the same server+hours.
const HISTORY_CACHE_TTL_MS = 15_000
const historyCache = new Map()
const historyInFlight = new Map()
let historyGeneration = 0
let historyAbort
let listRevision = 0
let initialStaticConfig = true
const disabledHistory = () => ({ rows: [], points: [], staticHistoryDisabled: true })

export const resetConfigCache = () => {
  listRevision++
  initialStaticConfig = true
  listConfig.clear()
  clearHistoryCache()
  cachedSiteConfigs = null
  pendingConfigPromise = null
}

export const getCachedSiteConfigs = () => cachedSiteConfigs

export const normalizeLiveSocketTimeoutMinutes = (value) => {
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= FRONTEND_WS_TIMEOUT_MINUTES_MAX
    ? minutes
    : 0
}

export const normalizeAllowedHours = (hours) => {
  const num = Number(hours)
  if (ALLOWED_HISTORY_HOURS.includes(num)) return num
  return DEFAULT_HISTORY_HOURS
}

export const isServerOnline = (server, now = snapshotGeneratedAt.value || Date.now()) => {
  const lastUpdated = normalizeTimestamp(server?.report_timestamp ?? server?.last_updated, 0)
  return lastUpdated > 0 && ((server?.snapshotAt ?? now) - lastUpdated) < TIME.ONLINE_THRESHOLD_MS
}

export const getFlagRegionCode = (region) => {
  const code = String(region || '').trim().toUpperCase()
  if (!code) return ''
  if (code === 'TW') return 'cn'
  return code.toLowerCase()
}

export const buildServerKey = (id, apiIndex = 0) => `${apiIndex}:${id}`

// Config handles stale tickets before route-specific challenge handling, including /admin.
const requestConfig = (baseUrl, apiIndex, extraHeaders = null) =>
  http.getByIndex('/api/config', apiIndex, {
    baseUrl,
    autoRedirect: false,
    triggerTurnstileHandler: false,
    includeTurnstileVerified: false,
    extraHeaders
  })

const fetchConfig = async (baseUrl, apiIndex) => {
  if (staticMode) {
    const result = await snapshot('config')
    if (result.data) Object.assign(result.data, {
      visitor_only: true, authorization: false, is_public: true, turnstile_enabled: false, turnstile_login_enabled: false
    })
    return result
  }
  // Never replay an interrupted widget exchange on page load.
  setStoredTurnstileToken('', baseUrl)
  const verified = getStoredTurnstileVerified(baseUrl)
  let result = await requestConfig(baseUrl, apiIndex, verified ? { 'X-Turnstile-Verified': verified } : null)
  if (verified && result.status === 403) {
    if (getStoredTurnstileVerified(baseUrl) === verified) setStoredTurnstileVerified('', baseUrl)
    result = await requestConfig(baseUrl, apiIndex)
  }
  const { data = null, status, error = null } = result
  if (data) {
    const enabled = isTruthyConfig(data.turnstile_enabled)
    setTurnstileEnabled(baseUrl, enabled)
    if (!enabled && !data.turnstile_verified && getStoredTurnstileVerified(baseUrl) === verified) clearStoredTurnstile(baseUrl)
    else if (verified && data.verified === false && !data.turnstile_verified && getStoredTurnstileVerified(baseUrl) === verified) {
      setStoredTurnstileVerified('', baseUrl)
    }
  }
  return { baseUrl, apiIndex, data, status, error }
}

export const loadSiteConfigsOnce = async () => {
  if (cachedSiteConfigs) return cachedSiteConfigs
  if (!pendingConfigPromise) {
    const pending = Promise.all(getApiBases().map(fetchConfig)).then(results => {
      if (pendingConfigPromise === pending) {
        for (const { apiIndex, data } of results) {
          if (data?.shield?.active || data?.authorization) observeShield(apiIndex, data.shield)
        }
        cachedSiteConfigs = results
        pendingConfigPromise = null
      }
      return results
    })
    pendingConfigPromise = pending
  }
  return pendingConfigPromise
}


// 首次复用启动配置。每轮列表刷新都复查开关，任一快照明确关闭即停用历史。
async function readStaticList(reuse = false) {
  const recent = reuse && recentServers()
  if (recent) return recent
  const revision = ++listRevision
  const cached = cachedSiteConfigs?.[0]
  const config = initialStaticConfig && cached || fetchConfig(location.origin, 0)
  initialStaticConfig = false
  // 两个快照独立发布。收到任一关闭信号时立即撤掉曲线，不等待另一个慢请求。
  let disabled = false
  function observe(result) {
    if (revision !== listRevision || disabled) return result
    if (result.data?.historyEnabled === false || result.data?.static_history_enabled === false) {
      disabled = true
      cachedSiteConfigs = [{ ...cached, data: { ...cached?.data, static_history_enabled: false } }]
      clearHistoryCache()
      snapshotRevision.value++
    }
    return result
  }
  const [list, settings] = await Promise.all([snapshot('servers').then(observe), Promise.resolve(config).then(observe)])
  if (revision !== listRevision) return list
  const data = { ...(settings.data || cached?.data) }
  if (disabled || (!list.data && cached?.data?.static_history_enabled === false)) data.static_history_enabled = false
  if (list.data?.refreshSec) data.static_refresh_sec = list.data.refreshSec
  cachedSiteConfigs = [{ ...(settings.data ? settings : cached), data }]
  if (!disabled) snapshotRevision.value++
  return list
}

// Claim the one-shot token synchronously. Only the originating site may redeem it,
// and concurrent callbacks for the same challenge share the response.
export const exchangeTurnstileToken = (apiIndex, token) => {
  const target = cachedSiteConfigs?.[apiIndex]
  const baseUrl = target?.baseUrl || getApiBases()[apiIndex]
  if (!baseUrl || !token) return Promise.resolve(false)
  const scope = turnstileScope(baseUrl)
  const pending = exchanges.get(scope)
  if (pending?.token === token) return pending.promise
  if (pending || getStoredTurnstileToken(baseUrl) !== token) return Promise.resolve(false)
  setStoredTurnstileToken('', baseUrl)
  const promise = requestConfig(baseUrl, apiIndex, { 'X-Turnstile-Token': token })
    .then(({ data }) => {
      if (cachedSiteConfigs?.[apiIndex] !== target) return false
      if (!data?.turnstile_verified && data?.verified !== true) return false
      if (data.shield?.active) observeShield(apiIndex, data.shield)
      if (target) target.data = { ...target.data, ...data, verified: true }
      return true
    })
    .finally(() => exchanges.delete(scope))
  exchanges.set(scope, { token, promise })
  return promise
}

export const updateCachedThemeOptions = (nextThemeOptions, apiIndex = 0) => {
  if (!cachedSiteConfigs) return
  const target = cachedSiteConfigs[apiIndex]
  if (target?.data) {
    target.data = {
      ...target.data,
      theme_options: nextThemeOptions
    }
  }
}

/**
 * 2. GET /api/servers — Shield refreshes are scoped to the affected site.
 */
export const fetchServersAll = async (index) => {
  const options = { includeAuth: true, autoRedirect: true }
  const results = staticMode ? [await readStaticList()] : index === undefined
    ? await http.getAll('/api/servers', options)
    : [await http.getByIndex('/api/servers', index, options)]

  const multiSite = hasMultipleApiBases()
  const localTitle = getInitialTitle() || DEFAULT_SITE_TITLE
  const merged = {
    servers: [],
    latestReportUpdates: [],
    stats: {
      total: 0,
      online: 0,
      offline: 0,
      globalSpeedIn: 0,
      globalSpeedOut: 0,
      globalNetTx: 0,
      globalNetRx: 0
    },
    regionStats: {},
    sysConfig: {
      show_price: true,
      show_expire: true,
      show_tf: true,
      show_three_net_details: true,
      guest_hidden_metrics: [],
      custom_ct_name: '电信',
      custom_cu_name: '联通',
      custom_cm_name: '移动',
      custom_bd_name: 'BGP',
      node_1_name: 'Node 1',
      node_2_name: 'Node 2',
      node_3_name: 'Node 3',
      node_4_name: 'Node 4',
      site_title: multiSite ? localTitle : DEFAULT_SITE_TITLE,
      latency_window: { ...LATENCY_WINDOW }
    },
    loadedSites: [],
    failedSites: [],
    errors: [],
    shields: new Map(),
    serverIdsByApiIndex: new Map()
  }

  for (const res of results) {
    if (res.data?.shield?.active === true || res.shield?.active === true) {
      merged.shields.set(res.apiIndex, res.data?.shield || res.shield)
    }
    if (res.error || res.data?.error || res.data?.success === false || !Array.isArray(res.data?.servers)) {
      merged.failedSites.push({ source: res.baseUrl, reason: res.error || 'Failed to load servers' })
      merged.errors.push({
        apiIndex: res.apiIndex,
        baseUrl: res.baseUrl,
        error: res.error || 'Failed to load servers',
        status: res.status || 0,
        corsError: Boolean(res.corsError),
        needsTurnstile: Boolean(res.needsTurnstile)
      })
      continue
    }

    merged.loadedSites.push(res.baseUrl)
    const data = res.data
    merged.shields.set(res.apiIndex, data.shield)
    listConfig.set(res.apiIndex, data.sysConfig || {})
    const ids = []
    const rawServers = Array.isArray(data.servers) ? data.servers : []
    for (const srv of rawServers) {
      if (!srv?.id) continue
      ids.push(String(srv.id))
      merged.servers.push({
        ...srv,
        _adminHydrated: false,
        created_timestamp: normalizeTimestamp(srv.timestamp, 0),
        apiIndex: res.apiIndex,
        source: res.baseUrl,
        _key: buildServerKey(srv.id, res.apiIndex)
      })
    }
    merged.serverIdsByApiIndex.set(res.apiIndex, ids)

    if (Array.isArray(data.latestReportUpdates)) {
      for (const upd of data.latestReportUpdates) {
        if (!upd?.serverId || !Array.isArray(upd.samples)) continue
        merged.latestReportUpdates.push({ ...upd, apiIndex: res.apiIndex })
      }
    }

    if (data.stats) {
      merged.stats.total += Number(data.stats.total) || 0
      merged.stats.online += Number(data.stats.online) || 0
      merged.stats.offline += Number(data.stats.offline) || 0
      merged.stats.globalSpeedIn += Number(data.stats.globalSpeedIn) || 0
      merged.stats.globalSpeedOut += Number(data.stats.globalSpeedOut) || 0
      merged.stats.globalNetTx += Number(data.stats.globalNetTx) || 0
      merged.stats.globalNetRx += Number(data.stats.globalNetRx) || 0
    }

    if (data.regionStats && typeof data.regionStats === 'object') {
      for (const [code, count] of Object.entries(data.regionStats)) {
        merged.regionStats[code] = (merged.regionStats[code] || 0) + (Number(count) || 0)
      }
    }

    if (data.sysConfig && typeof data.sysConfig === 'object') {
      merged.sysConfig = {
        ...merged.sysConfig,
        show_price: data.sysConfig.show_price ?? merged.sysConfig.show_price,
        show_expire: data.sysConfig.show_expire ?? merged.sysConfig.show_expire,
        show_tf: data.sysConfig.show_tf ?? merged.sysConfig.show_tf,
        show_three_net_details: data.sysConfig.show_three_net_details ?? merged.sysConfig.show_three_net_details,
        guest_hidden_metrics: unionGuestHiddenMetrics([
          merged.sysConfig.guest_hidden_metrics,
          data.sysConfig.guest_hidden_metrics
        ]),
        custom_ct_name: data.sysConfig.custom_ct_name || merged.sysConfig.custom_ct_name,
        custom_cu_name: data.sysConfig.custom_cu_name || merged.sysConfig.custom_cu_name,
        custom_cm_name: data.sysConfig.custom_cm_name || merged.sysConfig.custom_cm_name,
        custom_bd_name: data.sysConfig.custom_bd_name || merged.sysConfig.custom_bd_name,
        node_1_name: data.sysConfig.node_1_name || merged.sysConfig.node_1_name,
        node_2_name: data.sysConfig.node_2_name || merged.sysConfig.node_2_name,
        node_3_name: data.sysConfig.node_3_name || merged.sysConfig.node_3_name,
        node_4_name: data.sysConfig.node_4_name || merged.sysConfig.node_4_name,
        latency_window: data.sysConfig.latency_window || merged.sysConfig.latency_window
      }
    }
  }

  return merged
}

/**
 * 3. GET /api/server?id=<id> — standalone detail page only.
 */
export const fetchServerDetail = async (id, apiIndex = 0, { refresh = false } = {}) => {
  let result
  if (staticMode) {
    const list = await readStaticList(!refresh)
    const server = list.data?.servers?.find(item => String(item.id) === String(id))
    result = { ...list, data: server && { ...server, server, sysConfig: list.data.sysConfig, latestReportUpdates: [] } }
  } else result = await http.getByIndex(`/api/server?id=${encodeURIComponent(id)}`, apiIndex, {
    includeAuth: true,
    autoRedirect: true
  })
  if (result.error || result.data?.error || result.data?.success === false || String(result.data?.id) !== String(id)) {
    const err = new Error(result.error || 'Server not found')
    err.status = result.status
    err.shield = result.data?.shield || result.shield
    err.needsTurnstile = Boolean(result.needsTurnstile)
    throw err
  }
  return {
    ...result.data,
    sysConfig: displayConfig(apiIndex, result.data.sysConfig),
    created_timestamp: normalizeTimestamp(result.data.timestamp, 0),
    apiIndex,
    source: result.baseUrl,
    _key: buildServerKey(result.data.id || id, apiIndex)
  }
}

/**
 * 4. GET /api/history/all?id=<id>&hours=<hours>
 * Shared deduplicated history fetch: LoadCharts & PingLossChart receive the exact same rows
 * from ONE network request per (apiIndex, id, hours).
 */
export const fetchHistoryAll = async (id, hours = DEFAULT_HISTORY_HOURS, apiIndex = 0, { force = false } = {}) => {
  if (staticMode) {
    if (cachedSiteConfigs?.[0]?.data?.static_history_enabled === false) {
      return disabledHistory()
    }
    const archive = hours >= 720
    const file = archive ? historyFile(id).replace('history/', 'archive/') : historyFile(id)
    const key = 'snapshot:' + file
    const generation = historyGeneration
    let entry = historyCache.get(key)
    if (force || !entry || Date.now() - entry.at >= (archive && !entry.staticHistoryPending ? 1800000 : HISTORY_CACHE_TTL_MS)) {
      if (!historyInFlight.has(key)) {
        historyAbort ??= new AbortController()
        const pending = snapshot(file, historyAbort.signal).then(result => {
          if (generation !== historyGeneration) return null
          const staticHistoryPending = result.status === 404
          if (result.error && !staticHistoryPending) throw new Error(result.error)
          const value = { data: result.data, staticHistoryPending, at: Date.now() }
          if (generation === historyGeneration) {
            historyCache.set(key, value)
            if (historyCache.size > 30) historyCache.delete(historyCache.keys().next().value)
          }
          return value
        }).finally(() => { if (generation === historyGeneration) historyInFlight.delete(key) })
        historyInFlight.set(key, pending)
      }
      entry = await historyInFlight.get(key)
      if (generation !== historyGeneration) return disabledHistory()
    }
    const raw = entry.data?.servers ? entry.data.servers[id] : entry.data?.points
    const rows = Array.isArray(raw) ? raw : []
    if (archive) {
      const meta = aggregateArchive(id, hours / 24, rows, snapshotGeneratedAt.value || Date.now())
      return { rows: meta.points, meta, staticHistoryPending: entry.staticHistoryPending || !Array.isArray(raw) }
    }
    const latest = rows.reduce((max, p) => Math.max(max, normalizeTimestamp(p.timestamp, 0)), 0)
    const since = (latest || Date.now()) - Math.min(hours, 24) * 3600000
    const points = rows.filter(p => normalizeTimestamp(p.timestamp, 0) >= since)
    return { staticHistoryPending: entry.staticHistoryPending || !Array.isArray(raw), points, rows: points }
  }
  if (hours >= 720) {
    const result = await http.getByIndex('/api/history/archive?id=' + encodeURIComponent(id) + '&days=' + hours / 24,
      apiIndex, { includeAuth: true, autoRedirect: false })
    if (result.error) throw new Error(result.message || result.error)
    return { rows: result.data.points, meta: result.data, degraded: result.data.shieldDegraded }
  }
  // 旧接口不支持 72 小时。复用 96 小时缓存，裁剪副本供两张图共享。
  if (hours === 72) {
    const history = await fetchHistoryAll(id, 96, apiIndex, { force })
    const since = Date.now() - 72 * 3600_000
    return { ...history, rows: history.rows.filter(row => normalizeTimestamp(row.timestamp) >= since) }
  }
  const safeHours = normalizeAllowedHours(hours)
  const generation = historyGeneration
  const epoch = shieldEpoch(apiIndex)
  const key = () => `${generation}:${apiIndex}:${shieldEpoch(apiIndex)}:${id}:${safeHours}`
  const cacheKey = key()
  const now = Date.now()

  if (!force) {
    const cached = historyCache.get(cacheKey)
    if (cached && (cached.degraded || (now - cached.at) < HISTORY_CACHE_TTL_MS)) {
      return cached
    }
    if (historyInFlight.has(cacheKey)) {
      return historyInFlight.get(cacheKey)
    }
  }

  const promise = (async () => {
    const result = await http.getByIndex(
      `/api/history/all?id=${encodeURIComponent(id)}&hours=${safeHours}`,
      apiIndex,
      { includeAuth: true, autoRedirect: false }
    )
    if (result.error) {
      const err = new Error(result.message || result.error)
      err.status = result.status
      err.code = result.code
      err.needsTurnstile = Boolean(result.needsTurnstile)
      throw err
    }
    const body = result.data
    const rows = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []
    const degraded = body?.shieldDegraded === true && rows.length === 0
    const entry = { rows, degraded, at: Date.now() }
    if (generation === historyGeneration && epoch === shieldEpoch(apiIndex)) {
      if (body?.shield?.active === true && !shields.has(apiIndex)) observeShield(apiIndex, body.shield)
      historyCache.set(key(), entry)
    }
    if (historyCache.size > 30) {
      const oldestKey = historyCache.keys().next().value
      if (oldestKey !== undefined) historyCache.delete(oldestKey)
    }
    return entry
  })().finally(() => {
    historyInFlight.delete(cacheKey)
  })

  historyInFlight.set(cacheKey, promise)
  return promise
}

export const clearHistoryCache = () => {
  historyGeneration++
  if (staticMode) {
    historyAbort?.abort()
    historyAbort = null
    historyInFlight.clear()
  }
  historyCache.clear()
}

/**
 * 5. WSS /api/ws — realtime push client with:
 * - subscribe=all (scoped to per-apiBase IDs) OR subscribe=<id>
 * - same-origin Cookie cfsmx_auth, cross-origin ?token=<jwt>
 * - exponential backoff with cap and max attempts
 * - frontend_ws_timeout_minutes enforcement (no silent reconnect if user declines)
 */
export const createLiveSocket = (subscribe, handlers = {}, apiIndex = 0, serverIds = []) => {
  if (staticMode) return { close() {}, updateIds() {}, isConnected: false }
  const { onBatchSample, onStatus, onMessage, onTimeout } = handlers
  const timeoutMinutes = normalizeLiveSocketTimeoutMinutes(handlers.timeoutMinutes)
  const maxConnectionDurationMs = timeoutMinutes * 60 * 1000
  const requested = String(subscribe || 'all').trim()
  const scope = requested.toLowerCase() === 'all' ? 'all' : requested
  let frame = subscriptionFrame(scope, Array.isArray(serverIds) ? serverIds : [])
  let heartbeat = null
  let ws = null
  let manualClose = false
  let reconnectTimer = null
  let generation = 0
  let openedAt = null
  const hidden = () => typeof document !== 'undefined' && document.hidden
  let reconnectAttempts = 0
  let connectionLifetimeTimer = null
  let isConnected = false

  const getJwtToken = () => safeStorage.getItem(STORAGE.JWT_TOKEN) || ''

  const isSameHostWebSocket = (url) => {
    if (typeof window === 'undefined' || !window.location) return false
    return url.host === window.location.host
  }

  const setStatus = (state, reason = '', nextAttemptAt = null) => {
    isConnected = state === 'live'
    onStatus?.({ state, connected: isConnected, reason, nextAttemptAt })
  }

  const clearConnectionLifetimeTimer = () => {
    if (connectionLifetimeTimer === null) return
    clearTimeout(connectionLifetimeTimer)
    connectionLifetimeTimer = null
  }

  const invalidate = (reason) => {
    generation++
    clearTimeout(reconnectTimer)
    reconnectTimer = null
    clearConnectionLifetimeTimer()
    clearTimeout(heartbeat)
    heartbeat = null
    const previous = ws
    ws = null
    if (previous && openedAt !== null) {
      try { previous.send(JSON.stringify({ type: 'unsubscribe', scope })) } catch {}
    }
    openedAt = null
    try { previous?.close(1000, reason) } catch {}
  }

  const stop = (state, reason) => {
    manualClose = true
    documentRef?.removeEventListener?.('visibilitychange', syncVisibility)
    invalidate(reason)
    setStatus(state, reason)
  }

  const scheduleReconnect = (reason, verify = false) => {
    if (manualClose || hidden() || reconnectTimer !== null) return
    if (reconnectAttempts >= TIME.MAX_RECONNECT_ATTEMPTS) {
      stop('disconnected', reason)
      return
    }
    const epoch = generation
    const cap = Math.min(TIME.RECONNECT_INITIAL_DELAY_MS * 2 ** reconnectAttempts, TIME.RECONNECT_MAX_DELAY_MS)
    const delay = Math.floor(Math.random() * cap)
    reconnectTimer = setTimeout(async () => {
      if (epoch !== generation || manualClose || hidden()) return
      reconnectTimer = null
      if (verify && handlers.probe && !await handlers.probe()) {
        if (epoch === generation) scheduleReconnect(reason, true)
        return
      }
      if (epoch !== generation) return
      reconnectAttempts++
      connect()
    }, delay)
    setStatus('reconnecting', reason, Date.now() + delay)
  }

  const connect = () => {
    if (manualClose || hidden() || ws) return
    const epoch = ++generation
    let socket
    let awaitingPong = false
    const active = () => epoch === generation && ws === socket && !manualClose && !hidden()
    try {
      const url = new URL(`${getWsBaseByIndex(apiIndex)}/api/ws`)
      url.searchParams.set('subscribe', scope)
      const token = getJwtToken()
      if (token && !isSameHostWebSocket(url)) {
        url.searchParams.set('token', token)
      }
      // Cross-site dashboards cannot rely on SameSite cookies. Keep the ticket out of URLs.
      const ticket = getStoredTurnstileVerified(getApiBases()[apiIndex])
      socket = ticket
        ? new WebSocket(url.toString(), ['cfsmx-v1', 'cfsmx-ts.' + ticket.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')])
        : new WebSocket(url.toString())
      ws = socket
    } catch (e) {
      stop('disconnected', 'WebSocket unavailable')
      return
    }
    setStatus('reconnecting', 'connecting')
    socket.addEventListener('open', () => {
      if (!active()) return
      openedAt = Date.now()
      try {
        socket.send(JSON.stringify(frame))
      } catch {
        invalidate('subscribe failed')
        scheduleReconnect('subscribe failed')
        return
      }
      // The server checks the session lifetime before replying.
      const ping = () => {
        if (!active()) return
        if (!awaitingPong) {
          awaitingPong = true
          try {
            socket.send('ping')
            heartbeat = setTimeout(ping, 30000)
            return
          } catch {}
        }
        invalidate('heartbeat timeout')
        scheduleReconnect('heartbeat timeout')
      }
      heartbeat = setTimeout(ping, 30000)
      setStatus('live', 'connected')
      if (!active() || !maxConnectionDurationMs) return
      connectionLifetimeTimer = setTimeout(() => {
        if (!active()) return
        stop('snapshot', 'connection lifetime exceeded')
        onTimeout?.({ durationMs: maxConnectionDurationMs })
      }, maxConnectionDurationMs)
    })

    socket.addEventListener('message', (event) => {
      if (!active()) return
      if (event.data === 'pong') {
        awaitingPong = false
        return
      }
      if (event.data === 'ping') {
        socket.send('pong')
        return
      }
      let msg = null
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : null
      } catch (_) { return }
      if (!msg) return
      if (msg.type === 'shield_mode' && msg.active) {
        stop('shield', 'shield_mode')
        handlers.onShield?.(msg)
        return
      }
      if (msg.type === 'pong') {
        awaitingPong = false
        return
      }
      if (msg.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong' }))
        return
      }

      if (msg.type === 'guestPolicy' && Array.isArray(msg.guestHiddenMetrics)) {
        handlers.onGuestPolicy?.({
          apiIndex,
          guestHiddenMetrics: normalizeGuestHiddenMetrics(msg.guestHiddenMetrics)
        })
        return
      }
      if (msg.type === 'hello' && Array.isArray(msg.guestHiddenMetrics)) {
        handlers.onGuestPolicy?.({
          apiIndex,
          guestHiddenMetrics: normalizeGuestHiddenMetrics(msg.guestHiddenMetrics)
        })
      }

      onMessage?.(msg)
      if (msg.type !== 'batchUpdate' || !Array.isArray(msg.updates)) return
      for (const update of msg.updates) {
        if (!update?.serverId || !Array.isArray(update.samples)) continue
        for (const sample of update.samples) {
          const metrics = extractSampleMetrics(sample)
          if (!metrics) continue
          const ts = normalizeTimestamp(sample.ts ?? sample.timestamp ?? metrics.last_updated ?? msg.ts, Date.now())
          if (typeof onBatchSample === 'function') {
            onBatchSample({
              apiIndex,
              serverId: String(update.serverId),
              ts,
              metrics
            })
          }
        }
      }
    })

    socket.addEventListener('close', async (event) => {
      if (!active()) return
      if (event.code === 4008 || event.code === 503) {
        stop('shield', 'shield_mode')
        handlers.onShield?.({ active: true, snapshotTtlSec: 45 })
        return
      }
      if (event.code === 4002) {
        stop('snapshot', 'connection lifetime exceeded')
        onTimeout?.({ durationMs: maxConnectionDurationMs })
        return
      }
      if (openedAt !== null && Date.now() - openedAt >= TIME.RECONNECT_STABLE_MS) reconnectAttempts = 0
      ws = null
      invalidate()
      scheduleReconnect(event.reason || 'disconnected', event.code === 1006)
    })
    socket.addEventListener('error', () => {
      if (active()) socket.close()
    })
  }

  const documentRef = typeof document === 'undefined' ? null : document
  const syncVisibility = () => {
    if (manualClose) return
    if (hidden()) {
      invalidate('hidden')
      setStatus('paused', 'hidden')
    } else if (reconnectTimer === null) connect()
  }
  const start = () => {
    documentRef?.addEventListener?.('visibilitychange', syncVisibility)
    syncVisibility()
  }
  start()
  return {
    updateIds(ids) {
      if (scope !== 'all') return
      frame = subscriptionFrame(scope, ids)
      if (isConnected && ws) ws.send(JSON.stringify(frame))
    },
    close() { stop('snapshot', 'closed') },
    reconnect() {
      invalidate('reconnecting')
      manualClose = false
      reconnectAttempts = 0
      start()
    },
    get isConnected() {
      return isConnected
    }
  }
}

export const getConfiguredApiBaseCount = () => getApiBases().length
