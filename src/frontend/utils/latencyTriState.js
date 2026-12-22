import { PING } from './constants.js'
import { normalizeTimestamp } from './time.js'

export const PROBE_DEFS = Object.freeze([
  { key: 'ct', pingField: 'ping_ct', lossField: 'loss_ct', configNameKey: 'custom_ct_name', fallback: 'CT', color: '#10b981' },
  { key: 'cu', pingField: 'ping_cu', lossField: 'loss_cu', configNameKey: 'custom_cu_name', fallback: 'CU', color: '#3b82f6' },
  { key: 'cm', pingField: 'ping_cm', lossField: 'loss_cm', configNameKey: 'custom_cm_name', fallback: 'CM', color: '#8b5cf6' },
  { key: 'bd', pingField: 'ping_bd', lossField: 'loss_bd', configNameKey: 'custom_bd_name', fallback: 'BGP', color: '#f59e0b' },
  { key: 'node_1', pingField: 'ping_node_1', lossField: 'loss_node_1', configNameKey: 'node_1_name', fallback: 'Node 1', color: '#ec4899' },
  { key: 'node_2', pingField: 'ping_node_2', lossField: 'loss_node_2', configNameKey: 'node_2_name', fallback: 'Node 2', color: '#06b6d4' },
  { key: 'node_3', pingField: 'ping_node_3', lossField: 'loss_node_3', configNameKey: 'node_3_name', fallback: 'Node 3', color: '#84cc16' },
  { key: 'node_4', pingField: 'ping_node_4', lossField: 'loss_node_4', configNameKey: 'node_4_name', fallback: 'Node 4', color: '#f97316' }
])

export const carrierBarCount = (isStatic, reason) => isStatic || reason === 'always_static' ? 20 : 14

export const THREE_NET_KEYS = Object.freeze(['ct', 'cu', 'cm', 'bd'])

const empty = () => ({ state: 'disabled', value: null })
const timeout = () => ({ state: 'timeout', value: null })
const valid = value => ({ state: 'ok', value })

export function normalizeProbeValue(raw) {
  if (raw === null || raw === 'timeout') return timeout()
  if (typeof raw !== 'number' && typeof raw !== 'string') return empty()
  const value = Number(raw)
  return String(raw).trim() && Number.isFinite(value) && value >= 0 ? valid(value) : empty()
}

// Interpret the pair together. A null loss is never evidence of a timeout.
export function classifyProbe(rawPing, rawLoss, explicitTimeout = false) {
  let ping = normalizeProbeValue(rawPing)
  let loss = normalizeProbeValue(rawLoss)
  if (loss.state !== 'ok' || loss.value > 100) loss = empty()
  if (explicitTimeout || rawPing === 'timeout' ||
      (rawPing === null && (rawLoss === undefined || loss.value === 100))) ping = timeout()
  else if (!ping.value) ping = empty()
  if (rawPing === false || rawPing === 'false') loss = empty()
  const tone = ping.state === 'timeout' || ping.value >= PING.CRITICAL_THRESHOLD || loss.value >= 5
    ? 'danger' : ping.value >= PING.WARNING_THRESHOLD || loss.value >= 2
      ? 'warn' : ping.state === 'ok' || loss.state === 'ok' ? 'ok' : 'neutral'
  return { ping, loss, tone }
}

export function probeAt(server, key) {
  return classifyProbe(server?.[`ping_${key}`], server?.[`loss_${key}`], server?.[`timeout_${key}`] === true)
}

export const probePriority = p => p.ping.state === 'timeout' ? 3 : p.tone === 'danger' ? 2 : p.tone === 'warn' ? 1 : 0

export function summaryProbes(probes, limit = 3) {
  // Reserve slots for faults first, then restore stable carrier order.
  const selected = [...probes].sort((a, b) => probePriority(b) - probePriority(a)).slice(0, limit)
  return probes.filter(p => selected.includes(p))
}

export function pingLabel(ping, timeoutLabel) {
  if (ping.state === 'timeout') return timeoutLabel
  if (ping.state !== 'ok') return '—'
  return ping.value < 1 ? '<1ms' : Math.round(ping.value) + 'ms'
}

export function lossLabel(loss) {
  return loss.state === 'ok' ? Number(loss.value.toFixed(2)) + '%' : '—'
}

export function resolveProbeLabel(def, nameConfig = {}) {
  const custom = nameConfig?.[def.configNameKey]
  if (custom && String(custom).trim()) {
    return String(custom).trim()
  }
  return def.fallback
}

/**
 * Extract active probe summaries from a server object (filtering out `false`/disabled probes
 * while preserving `null`/timeout probes and `0` values).
 */
export function extractActiveProbes(server, nameConfig = {}, { onlyThreeNet = false } = {}) {
  if (!server) return []
  const defs = onlyThreeNet ? PROBE_DEFS.slice(0, 4) : PROBE_DEFS
  const result = []

  for (const def of defs) {
    const { ping, loss, tone } = probeAt(server, def.key)
    const noSample = server[def.pingField] === null && server[def.lossField] === null
    if (!noSample && ping.state === 'disabled' && loss.state === 'disabled') {
      continue
    }
    result.push({
      key: def.key,
      label: resolveProbeLabel(def, nameConfig),
      color: def.color,
      ping,
      tone,
      loss
    })
  }
  return result
}

export function getLatencyToneClass(ping) {
  if (ping.state === 'disabled') return 'text-muted-foreground'
  if (ping.state === 'timeout' || ping.value >= PING.CRITICAL_THRESHOLD) return 'text-[var(--cf-danger-text)]'
  return ping.value >= PING.WARNING_THRESHOLD ? 'text-[var(--cf-warn-text)]' : 'text-[var(--cf-ok-text)]'
}

export function getLatencyBarClass(ping) {
  if (ping.state === 'disabled') return 'bg-muted'
  if (ping.state === 'timeout' || ping.value >= PING.CRITICAL_THRESHOLD) return 'bg-[var(--cf-danger-border)]'
  return ping.value >= PING.WARNING_THRESHOLD ? 'bg-[var(--cf-warn-border)]' : 'bg-[var(--cf-ok-border)]'
}

/**
 * Inspect history rows returned by `/api/history/all` and determine which probes are active
 * (including probes whose rows only contain `null` timeouts, so they are NOT hidden from chart legends).
 */
export function extractHistoryProbeSeries(rows, nameConfig = {}) {
  const safeRows = Array.isArray(rows) ? rows : []
  const active = []

  for (const def of PROBE_DEFS) {
    let seenPing = false
    let seenLoss = false
    const pingPoints = []
    const lossPoints = []

    for (const row of safeRows) {
      const { ping: p, loss: l } = probeAt(row, def.key)
      if (p.state !== 'disabled') seenPing = true
      if (l.state !== 'disabled') seenLoss = true
      pingPoints.push(p.state === 'ok' ? p.value : null)
      lossPoints.push(l.state === 'ok' ? l.value : null)
    }

    if (seenPing || seenLoss) {
      const validPings = pingPoints.filter(v => v !== null)
      const validLosses = lossPoints.filter(v => v !== null)
      const timeoutCount = safeRows.reduce((acc, row) => {
        return acc + (probeAt(row, def.key).ping.state === 'timeout' ? 1 : 0)
      }, 0)

      active.push({
        key: def.key,
        label: resolveProbeLabel(def, nameConfig),
        color: def.color,
        hasPing: seenPing,
        hasLoss: seenLoss,
        pingPoints,
        lossPoints,
        avgPing: validPings.length ? validPings.reduce((a, b) => a + b, 0) / validPings.length : null,
        avgLoss: validLosses.length ? validLosses.reduce((a, b) => a + b, 0) / validLosses.length : null,
        timeoutCount
      })
    }
  }

  return active
}

const WINDOW_DURATION_MS = Object.freeze({
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 120 * 60 * 1000
})

// Join by bucket timestamp, never by array position. Live values stay independent.
export function computeCarrierWindowSummary(server, key, windowKey = 'now', now = Date.now(), barCount = 14) {
  const live = probeAt(server, key)
  const buckets = new Map()
  const cutoff = now - (WINDOW_DURATION_MS[windowKey] || WINDOW_DURATION_MS['2h'])
  for (const field of ['ping', 'loss']) {
    for (const point of Array.isArray(server?.[field]) ? server[field] : []) {
      const ts = normalizeTimestamp(point?.ts ?? point?.timestamp)
      if (!ts || ts < cutoff || ts > now) continue
      const bucket = buckets.get(ts) || { ts }
      if (Object.hasOwn(point, key)) bucket[field] = point[key]
      buckets.set(ts, bucket)
    }
  }
  const points = [...buckets.values()].sort((a, b) => a.ts - b.ts)
    .map(p => ({ ts: p.ts, ...classifyProbe(p.ping, p.loss) }))
  const samples = points.filter(p => p.ping.state !== 'disabled')
  const rtts = samples.filter(p => p.ping.state === 'ok').map(p => p.ping.value)
  const losses = points.filter(p => p.loss.state === 'ok').map(p => p.loss.value)
  const timeoutCount = samples.length - rtts.length
  const mean = values => values.length ? valid(values.reduce((sum, n) => sum + n, 0) / values.length) : empty()
  const history = windowKey !== 'now'
  const bars = samples.length ? points.slice(-barCount).map(({ ts, ping }) => ({
    key: ts, norm: ping, heightPct: ping.state === 'timeout' ? 100 : Math.max(18, Math.min(100, ping.value / 2.6))
  })) : []
  return {
    active: live.tone !== 'neutral' || !!(samples.length || losses.length),
    windowKey, livePing: live.ping, liveLoss: live.loss, tone: live.tone,
    headline: history ? (!rtts.length && timeoutCount ? timeout() : mean(rtts)) : live.ping,
    loss: history ? mean(losses) : live.loss,
    minPing: rtts.length ? Math.min(...rtts) : null,
    maxPing: rtts.length ? Math.max(...rtts) : null,
    timeoutCount, sampleCount: samples.length, bars,
    coverageMinutes: samples.length ? Math.round((samples.at(-1).ts - samples[0].ts) / 60000) : 0
  }
}
