import { TIME } from './constants.js'
import { formatSpeedCompact, getUsageTone, parseLoadAvg } from './format.js'
import { extractActiveProbes, probePriority, summaryProbes } from './latencyTriState.js'
import { computeExpireSummary, formatServerPrice, parseTags } from './server.js'
import { normalizeTimestamp } from './time.js'
import { computeTrafficForecast, formatTrafficInlineSummary } from './trafficForecast.js'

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

export function nodeMetrics(server, config, now, lang) {
  const state = hostState(server, now)
  const online = state === 'online'
  const report = normalizeTimestamp(server.report_timestamp) || normalizeTimestamp(server.last_updated)
  const load = parseLoadAvg(server.load_avg)
  const cpu = metric(server.cpu)
  const memory = percent(server.ram_used, server.ram_total)
  const disk = percent(server.disk_used, server.disk_total)
  const swap = percent(server.swap_used, server.swap_total)
  const tones = {
    cpu: getUsageTone(cpu), memory: getUsageTone(memory), disk: getUsageTone(disk),
    swap: getUsageTone(swap), load: loadTone(load, Number(server.cpu_cores))
  }
  const resources = Object.entries({ cpu, memory, disk }).map(([key, value], i) => ({
    key, label: ['CPU', 'RAM', 'Disk'][i], value, tone: online ? tones[key] : 'neutral',
    text: online && Number.isFinite(value) ? Math.round(value) + '%' : '—'
  }))
  const forecast = config.show_tf === true ? computeTrafficForecast(server, now) : null
  const expireInfo = config.show_expire === true ? computeExpireSummary(server.expire_date, lang, now) : { configured: false }
  tones.traffic = trafficTone(forecast?.status)
  tones.billing = expireInfo.status === 'expired' ? 'danger' : expireInfo.status === 'warning' ? 'warn' : undefined
  const lines = config.show_three_net_details === true && config.three_net_panel_count !== 0
  const probes = lines ? extractActiveProbes(server, config) : []
  const faults = online ? probes.filter(probePriority).sort((a, b) => probePriority(b) - probePriority(a)) : []
  const alerts = [...Object.values(tones), ...faults.map(p => p.tone)]
  const severity = state === 'offline' ? 3 : !online ? 0 : alerts.includes('danger') ? 2 : alerts.includes('warn') ? 1 : 0
  const speed = value => online && value != null ? formatSpeedCompact(value) : '—'
  return {
    state, online, report, now, load, resources, swap, tones, severity, lines, probes, faults,
    summary: summaryProbes(probes), expiry: alertTone(tones.billing),
    age: report ? Math.max(0, Math.floor((now - report) / 60000)) : null,
    tone: online ? 'ok' : state === 'offline' ? 'danger' : 'neutral',
    priceText: config.show_price === true ? formatServerPrice(server, lang) : '',
    expireInfo, forecast, tags: parseTags(server.tags),
    trafficInline: forecast ? formatTrafficInlineSummary(forecast, lang) : null,
    up: speed(server.net_out_speed), down: speed(server.net_in_speed)
  }
}
