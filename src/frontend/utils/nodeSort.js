import { parseLoadAvg } from './format.js'
import { computeTrafficForecast } from './trafficForecast.js'
import { normalizeTimestamp } from './time.js'

export const SORT_KEYS = Object.freeze([
  'default',
  'joinTime',
  'name',
  'trafficUsed',
  'trafficRemaining',
  'disk',
  'memory',
  'cpu',
  'load'
])

/**
 * Default direction when switching to a given sort dimension:
 * - default / name: ascending (1)
 * - resource usage / load / joinTime / trafficRemaining: descending (-1)
 */
export const DEFAULT_SORT_DIR = Object.freeze({
  default: 1,
  joinTime: -1,
  name: 1,
  trafficUsed: -1,
  trafficRemaining: -1,
  disk: -1,
  memory: -1,
  cpu: -1,
  load: -1
})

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

function compareNullableMetric(valA, valB, dir, nullAlwaysLast = true) {
  const aMissing = valA === null || valA === undefined || !Number.isFinite(valA)
  const bMissing = valB === null || valB === undefined || !Number.isFinite(valB)
  if (aMissing && bMissing) return 0
  if (nullAlwaysLast) {
    if (aMissing) return 1
    if (bMissing) return -1
  }
  return dir * (valA - valB)
}

/**
 * Sort nodes across all 9 requested dimensions:
 *   default, joinTime, name, trafficUsed (%), trafficRemaining (bytes),
 *   disk (%), memory (%), cpu (%), load (1m).
 *
 * Rules:
 * - Unlimited traffic nodes (`hasLimit === false`) are ALWAYS placed at the end
 *   when sorting by `trafficUsed` or `trafficRemaining` (regardless of asc/desc).
 * - When `offlineLast` is true, online nodes sort first and offline nodes sort last,
 *   with both partitions ordered by `(sortKey, sortDir)`.
 */
export function sortServers(servers, {
  sortKey = 'default',
  sortDir = 1,
  offlineLast = true,
  faultsFirst = false,
  isOnlineFn = null,
  now = Date.now()
} = {}) {
  if (!Array.isArray(servers) || servers.length <= 1) {
    return Array.isArray(servers) ? [...servers] : []
  }

  const key = isValidSortKey(sortKey) ? sortKey : 'default'
  const dir = sortDir === -1 ? -1 : 1

  // Pre-compute derived sort values once per item (O(N) instead of O(N log N))
  const entries = servers.map((server, index) => {
    const online = typeof isOnlineFn === 'function' ? Boolean(isOnlineFn(server, now)) : Boolean(server?.is_online)
    const forecast = server._metrics ? server._metrics.forecast : (key === 'trafficUsed' || key === 'trafficRemaining')
      ? computeTrafficForecast(server, now)
      : null
    return { server, index, online, forecast }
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
        cmp = 0
    }

    if (cmp !== 0) return cmp
    if (faultsFirst) return String(a.server._key).localeCompare(String(b.server._key))
    return a.index - b.index
  })

  return entries.map(e => e.server)
}
