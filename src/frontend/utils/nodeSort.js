import { parseLoadAvg } from './format.js'
import { computeTrafficForecast } from './trafficForecast.js'
import { normalizeTimestamp } from './time.js'
import { PROBE_DEFS, computeCarrierWindowSummary, probeAt } from './latencyTriState.js'
import { getSortGuestMetricKey, toHiddenSet } from '../../shared/guestHiddenMetrics.js'

const allProbes = PROBE_DEFS.map(def => def.key)
export const probeSortKey = key => ['ct', 'cu', 'cm'].includes(key) ? 'latency_' + key : 'probe_' + key
const singleProbes = new Map(allProbes.map(key => [probeSortKey(key), key]))

export function sortVisible(key, config = {}, guestView = false) {
  const applyGuestMask = guestView || config?._guestView === true
  if (applyGuestMask) {
    const hidden = toHiddenSet(config?.guest_hidden_metrics)
    const metricKey = getSortGuestMetricKey(key)
    if (metricKey && hidden.has(metricKey)) return false
  }
  if (key.startsWith('traffic')) return !!config.show_tf
  if (singleProbes.has(key) || key === 'latency' || key === 'packetLoss') return !!config.show_three_net_details
  return true
}

export const DEFAULT_SORT_DIR = Object.freeze({
  default: 1,
  joinTime: -1,
  name: 1,
  trafficUsed: -1,
  trafficRemaining: -1,
  disk: -1,
  memory: -1,
  cpu: -1,
  load: -1,
  bandwidth: -1,
  latency: 1,
  packetLoss: -1,
  ...Object.fromEntries([...singleProbes.keys()].map(key => [key, 1]))
})

export const SORT_KEYS = Object.freeze(Object.keys(DEFAULT_SORT_DIR))

function bandwidth(server) {
  const speeds = [server.net_in_speed, server.net_out_speed]
    .filter(v => v != null && v !== '' && v !== false).map(Number).filter(Number.isFinite)
  return speeds.length ? speeds.reduce((sum, speed) => sum + speed, 0) : null
}

function probeMetric(server, keys, windowKey, now, packetLoss) {
  let sum = 0
  let count = 0
  let timedOut = false
  for (const key of keys) {
    const sample = windowKey === 'now' ? probeAt(server, key)
      : computeCarrierWindowSummary(server, key, windowKey, now)
    const ping = sample.headline ?? sample.ping
    const timeout = ping.state === 'timeout'
    timedOut ||= timeout
    const metric = packetLoss ? sample.loss : ping
    if (metric.state === 'ok') {
      sum += metric.value
      count++
    } else if (packetLoss && timeout) {
      sum += 100
      count++
    }
  }
  return count ? sum / count : timedOut ? Infinity : null
}

export function isValidSortKey(key) {
  return SORT_KEYS.includes(key)
}

function getRatio(used, total) {
  const t = Number(total) || 0
  if (t <= 0) return 0
  return Math.max(0, (Number(used) || 0) / t)
}

function getJoinTimestamp(server) {
  return normalizeTimestamp(server?.created_timestamp ?? server?.timestamp, 0)
}

function compareNullableMetric(valA, valB, dir, nullAlwaysLast = true, allowTimeout = false) {
  // 超时参与延迟排序，两次超时相等，避免 Infinity 相减得到 NaN。
  if (valA === valB) return 0
  const aMissing = valA === null || valA === undefined || (!Number.isFinite(valA) && !(allowTimeout && valA === Infinity))
  const bMissing = valB === null || valB === undefined || (!Number.isFinite(valB) && !(allowTimeout && valB === Infinity))
  if (aMissing && bMissing) return 0
  if (nullAlwaysLast) {
    if (aMissing) return 1
    if (bMissing) return -1
  }
  return dir * (valA - valB)
}

/**
 * Rules:
 * - Unlimited traffic nodes (`hasLimit === false`) are ALWAYS placed at the end
 *   when sorting by `trafficUsed` or `trafficRemaining` (regardless of asc/desc).
 * - When `offlineLast` is true, online nodes sort first and offline nodes sort last,
 *   with both partitions ordered by `(sortKey, sortDir)`.
 */
export function sortServers(servers, {
  sortKey = 'default',
  sortDir,
  latencyWindow = 'now',
  probeKeys = allProbes,
  offlineLast = true,
  faultsFirst = false,
  isOnlineFn = null,
  now = Date.now()
} = {}) {
  if (!Array.isArray(servers) || servers.length <= 1) {
    return Array.isArray(servers) ? [...servers] : []
  }

  const key = isValidSortKey(sortKey) ? sortKey : 'default'
  const direction = sortDir ?? (key === 'bandwidth' || key === 'packetLoss' ? DEFAULT_SORT_DIR[key] : 1)
  const dir = direction === -1 ? -1 : 1

  const keys = singleProbes.has(key) ? [singleProbes.get(key)]
    : key === 'latency' || key === 'packetLoss' ? probeKeys : null

  // Pre-compute derived sort values once per item (O(N) instead of O(N log N))
  const entries = servers.map((server, index) => {
    const online = typeof isOnlineFn === 'function' ? Boolean(isOnlineFn(server, now)) : Boolean(server?.is_online)
    const forecast = server._metrics ? server._metrics.forecast : (key === 'trafficUsed' || key === 'trafficRemaining')
      ? computeTrafficForecast(server, now)
      : null
    const metric = keys ? probeMetric(server, keys, latencyWindow, now, key === 'packetLoss')
      : key === 'bandwidth' ? bandwidth(server) : null
    return { server, index, online, forecast, metric }
  })

  entries.sort((a, b) => {
    if (faultsFirst) {
      const severity = (b.server._metrics?.severity || 0) - (a.server._metrics?.severity || 0)
      if (severity) return severity
    }
    if (!faultsFirst && offlineLast && a.online !== b.online) {
      return a.online ? -1 : 1
    }

    let cmp = 0
    switch (key) {
      case 'default': {
        const orderA = Number(a.server.sort_order) || 0
        const orderB = Number(b.server.sort_order) || 0
        cmp = dir * (orderA - orderB)
        break
      }
      case 'joinTime': {
        cmp = dir * (getJoinTimestamp(a.server) - getJoinTimestamp(b.server))
        break
      }
      case 'name': {
        const na = String(a.server.name || a.server.id || '')
        const nb = String(b.server.name || b.server.id || '')
        cmp = dir * na.localeCompare(nb, 'zh-CN', { numeric: true, sensitivity: 'base' })
        break
      }
      case 'trafficUsed': {
        const va = a.forecast?.hasLimit ? a.forecast.usagePercent : null
        const vb = b.forecast?.hasLimit ? b.forecast.usagePercent : null
        cmp = compareNullableMetric(va, vb, dir, true)
        if (cmp === 0 && a.forecast && b.forecast) {
          cmp = dir * (a.forecast.usedBytes - b.forecast.usedBytes)
        }
        break
      }
      case 'trafficRemaining': {
        const va = a.forecast?.hasLimit ? a.forecast.remainingBytes : null
        const vb = b.forecast?.hasLimit ? b.forecast.remainingBytes : null
        cmp = compareNullableMetric(va, vb, dir, true)
        break
      }
      case 'disk': {
        cmp = dir * (getRatio(a.server.disk_used, a.server.disk_total) - getRatio(b.server.disk_used, b.server.disk_total))
        break
      }
      case 'memory': {
        cmp = dir * (getRatio(a.server.ram_used, a.server.ram_total) - getRatio(b.server.ram_used, b.server.ram_total))
        break
      }
      case 'cpu': {
        cmp = dir * ((Number(a.server.cpu) || 0) - (Number(b.server.cpu) || 0))
        break
      }
      case 'load': {
        cmp = dir * (parseLoadAvg(a.server.load_avg).load1 - parseLoadAvg(b.server.load_avg).load1)
        break
      }
      default:
        cmp = compareNullableMetric(a.metric, b.metric, dir, true, true)
    }

    if (cmp !== 0) return cmp
    if (faultsFirst) return String(a.server._key).localeCompare(String(b.server._key))
    return a.index - b.index
  })

  return entries.map(e => e.server)
}
