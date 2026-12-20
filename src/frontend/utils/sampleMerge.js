import { extractPublicIpAddress } from './server.js'
import { normalizeTimestamp } from './time.js'

const PROBE_KEYS = [
  'ping_ct', 'ping_cu', 'ping_cm', 'ping_bd',
  'ping_node_1', 'ping_node_2', 'ping_node_3', 'ping_node_4',
  'loss_ct', 'loss_cu', 'loss_cm', 'loss_bd',
  'loss_node_1', 'loss_node_2', 'loss_node_3', 'loss_node_4'
]

/**
 * Extract metrics payload from a WS batchUpdate sample following theme-ai-prompt.md:
 * `sample.data || sample.payload || sample.metrics`
 */
export function extractSampleMetrics(sample) {
  if (!sample || typeof sample !== 'object') return null
  const metrics = sample.data || sample.payload || sample.metrics
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return null
  return metrics
}

/**
 * Incremental merge of a WebSocket batchUpdate sample into an existing server object.
 *
 * Rules guaranteed:
 * 1. Only known / present incoming fields overwrite the target; omitted fields retain old values
 *    (so high-frequency CPU/RAM/speed ticks never wipe disk, gpu_info, ping/loss, traffic, etc.).
 * 2. `created_timestamp` (original server join timestamp from `servers.timestamp`) is NEVER overwritten
 *    by live metric timestamps.
 * 3. Tri-state probe fields (`false` / `null` / `0` / number) preserve exact values (`null` and `0` are NOT dropped).
 * 4. `disk` object is updated only when explicitly provided and non-empty.
 */
export function mergeServerSample(target, incoming, sampleTs = Date.now()) {
  if (!target || typeof target !== 'object') return target
  if (!incoming || typeof incoming !== 'object') return target

  const next = { ...target }

  // Preserve original join timestamp permanently
  if (next.created_timestamp === undefined && target.timestamp !== undefined) {
    next.created_timestamp = normalizeTimestamp(target.timestamp, 0)
  }

  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue

    // Never overwrite static join timestamp or backend source metadata from metric ticks
    if (key.startsWith('_') || key === 'sysConfig' || key === 'ping' || key === 'loss' || key === 'timestamp' || key === 'created_timestamp' || key === 'id' || key === 'source' || key === 'apiIndex' || key === '_key') {
      continue
    }

    // Preserve probe tri-state: false | null | number
    if (PROBE_KEYS.includes(key)) {
      next[key] = value
      continue
    }

    // Optional disk IO object: only overwrite when incoming carries an object
    if (key === 'disk') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        next.disk = { ...value }
      }
      continue
    }

    // Optional GPU array or JSON string: only overwrite when non-empty
    if (key === 'gpu_info') {
      if (value !== '' && value !== null) {
        next.gpu_info = value
      }
      continue
    }

    // Preserve existing real IP address if incoming WS sample only carries a '1' reachability flag
    if ((key === 'ip_v4' || key === 'ip_v6') && String(value).trim() === '1' && extractPublicIpAddress(next[key])) {
      continue
    }

    // Standard metric/config fields: keep old value if incoming is null/empty string for totals
    if ((key === 'ram_total' || key === 'disk_total' || key === 'cpu_cores') && (!Number.isFinite(Number(value)) || Number(value) <= 0)) {
      continue
    }

    if (value !== null) {
      next[key] = value
    }
  }

  // Do not pair a new timeout with an old successful loss value.
  for (const key of PROBE_KEYS) {
    if (!key.startsWith('ping_') || incoming[key] === undefined) continue
    const suffix = key.slice(5)
    if (incoming[`loss_${suffix}`] === undefined) delete next[`loss_${suffix}`]
    if (incoming[`timeout_${suffix}`] === undefined) delete next[`timeout_${suffix}`]
  }

  const effectiveTs = normalizeTimestamp(
    incoming.last_updated ?? incoming.report_timestamp ?? incoming.timestamp ?? sampleTs,
    Date.now()
  )
  if (incoming.is_online === undefined) delete next.is_online
  if (incoming.is_offline === undefined) delete next.is_offline
  next.last_updated = effectiveTs
  next.report_timestamp = effectiveTs

  return next
}

// Keep a bounded time series by replacing the current bucket instead of
// evicting a historical bucket on each high-frequency WS update.
export function appendLiveLatencyPoint(server, incoming, sampleTs = Date.now(), maxPoints = 20) {
  if (!server || !incoming) return server
  const ts = normalizeTimestamp(incoming.last_updated ?? incoming.timestamp ?? sampleTs)
  const count = Math.max(1, Number(maxPoints) || 20)
  const step = 7200000 / count
  const next = { ...server }
  const keys = [...new Set(PROBE_KEYS.filter(k => incoming[k] !== undefined).map(k => k.slice(5)))]
  if (!keys.length || !ts) return server
  const first = server.ping?.[0] || server.loss?.[0]
  const origin = normalizeTimestamp(first?.ts ?? first?.timestamp)
  const slot = origin + Math.floor((ts - origin) / step) * step
  for (const field of ['ping', 'loss']) {
    const previous = Array.isArray(server[field]) ? server[field] : []
    const points = new Map(previous.map(p => [normalizeTimestamp(p.ts ?? p.timestamp), p]))
    const point = { ...points.get(slot), ts: slot }
    for (const key of keys) {
      const value = incoming[`${field}_${key}`]
      if (value !== undefined) point[key] = value
      else if (field === 'loss' && incoming[`ping_${key}`] !== undefined) delete point[key]
    }
    points.set(slot, point)
    next[field] = [...points].filter(([time]) => time > ts - 7200000)
      .sort(([a], [b]) => a - b).slice(-count).map(([, p]) => p)
  }
  return next
}
