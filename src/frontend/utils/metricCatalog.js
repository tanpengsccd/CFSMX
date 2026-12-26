import { TIME } from './constants.js'
import { formatSpeedCompact, getUsageTone, parseLoadAvg } from './format.js'
import { extractActiveProbes, probePriority, summaryProbes } from './latencyTriState.js'
import { computeExpireSummary, formatServerPrice, parseTags } from './server.js'
import { normalizeTimestamp } from './time.js'
import { computeTrafficForecast, formatTrafficInlineSummary } from './trafficForecast.js'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'

export function hostState(server, now) {
  const report = normalizeTimestamp(server.report_timestamp) || normalizeTimestamp(server.last_updated)
  if (server.is_offline === true || server.is_online === false) return 'offline'
  if (!report) return 'unreported'
  return now - report >= TIME.ONLINE_THRESHOLD_MS ? 'offline' : 'online'
}

const metric = n => n != null && n !== '' && Number.isFinite(Number(n)) && n >= 0 ? Number(n) : null
const percent = (used, total) => metric(used) != null && metric(total) > 0 ? used * 100 / total : null
export const alertTone = tone => tone === 'warn' || tone === 'danger'
export const trafficTone = status => status === 'exhausted' ? 'danger' : status === 'unlimited' ? 'neutral' : status
export const loadTone = (load, cores) => !cores ? 'neutral'
  : load.load5 / cores >= 1.5 ? 'danger' : load.load1 / cores >= 1 ? 'warn' : 'ok'

export function nodeMetrics(server, config = {}, now, lang) {
  const guestView = Boolean(config?._guestView)
  const hidden = guestView ? toHiddenSet(config?.guest_hidden_metrics) : new Set()
  const hideCpuLoad = hidden.has('cpuLoad')
  const hideCpuSpec = hidden.has('cpuSpec')
  const hideMemory = hidden.has('memory')
  const hideDisk = hidden.has('disk')
  const hideTraffic = hidden.has('traffic')
  const hideRate = hidden.has('rate')
  const hideProbes = hidden.has('probes')
  const hidePrice = hidden.has('price')
  const hideExpiry = hidden.has('expiry')
  const hideTags = hidden.has('tags')

  const state = hostState(server, now)
  const online = state === 'online'
  const report = normalizeTimestamp(server.report_timestamp) || normalizeTimestamp(server.last_updated)
  const load = hideCpuLoad ? { load1: 0, load5: 0, load15: 0 } : parseLoadAvg(server.load_avg)
  const cpu = hideCpuLoad ? null : metric(server.cpu)
  const memory = hideMemory ? null : percent(server.ram_used, server.ram_total)
  const disk = hideDisk ? null : percent(server.disk_used, server.disk_total)
  const swap = hideMemory ? null : percent(server.swap_used, server.swap_total)
  const tones = {
    cpu: hideCpuLoad ? 'neutral' : getUsageTone(cpu),
    memory: hideMemory ? 'neutral' : getUsageTone(memory),
    disk: hideDisk ? 'neutral' : getUsageTone(disk),
    swap: hideMemory ? 'neutral' : getUsageTone(swap),
    load: (hideCpuLoad || hideCpuSpec) ? 'neutral' : loadTone(load, Number(server.cpu_cores))
  }
  const hiddenMap = { cpu: hideCpuLoad, memory: hideMemory, disk: hideDisk }
  const resources = Object.entries({ cpu, memory, disk }).map(([key, value], i) => ({
    key, label: ['CPU', 'RAM', 'Disk'][i], value, tone: online ? tones[key] : 'neutral',
    hidden: hiddenMap[key],
    text: online && Number.isFinite(value) ? Math.round(value) + '%' : '—'
  }))
  const hasTrafficFields = server.net_rx_monthly != null || server.net_tx_monthly != null || server.traffic_limit != null
  const forecast = config.show_tf === true && !hideTraffic && (!guestView || hasTrafficFields)
    ? computeTrafficForecast(server, now)
    : null
  const expireInfo = config.show_expire === true && !hideExpiry
    ? computeExpireSummary(server.expire_date, lang, now)
    : { configured: false }
  tones.traffic = trafficTone(forecast?.status)
  tones.billing = expireInfo.status === 'expired' ? 'danger' : expireInfo.status === 'warning' ? 'warn' : undefined
  const lines = config.show_three_net_details === true && !hideProbes && config.three_net_panel_count !== 0
  const probes = lines ? extractActiveProbes(server, config) : []
  const faults = online ? probes.filter(probePriority).sort((a, b) => probePriority(b) - probePriority(a)) : []
  const alerts = [...Object.values(tones), ...faults.map(p => p.tone)]
  const severity = state === 'offline' ? 3 : !online ? 0 : alerts.includes('danger') ? 2 : alerts.includes('warn') ? 1 : 0
  const speed = value => online && !hideRate && value != null ? formatSpeedCompact(value) : '—'
  return {
    state, online, report, now, load, resources, swap, tones, severity, lines, probes, faults,
    guestHidden: hidden,
    summary: summaryProbes(probes), expiry: alertTone(tones.billing),
    age: report ? Math.max(0, Math.floor((now - report) / 60000)) : null,
    tone: online ? 'ok' : state === 'offline' ? 'danger' : 'neutral',
    priceText: config.show_price === true && !hidePrice ? formatServerPrice(server, lang) : '',
    expireInfo, forecast, tags: hideTags ? [] : parseTags(server.tags),
    trafficInline: forecast ? formatTrafficInlineSummary(forecast, lang) : null,
    up: speed(server.net_out_speed), down: speed(server.net_in_speed)
  }
}
