import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { observeSource, sourceClock } from '../src/frontend/composables/useFleetConnection.js'
import { getUsageTone } from '../src/frontend/utils/format.js'
import { hostState, loadTone, nodeMetrics } from '../src/frontend/utils/metricCatalog.js'
import { sortServers } from '../src/frontend/utils/nodeSort.js'
import { computeExpireSummary } from '../src/frontend/utils/server.js'
import { resolveTableLayout } from '../src/frontend/utils/tableColumns.js'
import { computeTrafficForecast } from '../src/frontend/utils/trafficForecast.js'

const now = new Date(2026, 11, 14, 12).getTime()

test('source snapshot freezes independently at disconnect, missing report is neutral', () => {
  const a = { connected: true }
  const b = { connected: true }
  const s = { last_updated: now }
  observeSource(a, false, now + 299999)
  observeSource(a, false, now + 400000)
  assert.equal(hostState(s, sourceClock(a, now + 300000)), 'online')
  assert.equal(hostState(s, sourceClock(b, now + 300000)), 'offline')
  observeSource(a, true, now + 400000)
  assert.equal(hostState(s, sourceClock(a, now + 400000)), 'online')
  assert.equal(a.connected, false)
  assert.equal(hostState({}, now), 'unreported')
})

test('thresholds include boundaries, calendar days and actual quota overages', () => {
  assert.deepEqual([79, 80, 95, 105, null].map(getUsageTone), ['ok', 'warn', 'danger', 'danger', 'neutral'])
  assert.equal(loadTone({ load1: 2, load5: 2 }, 2), 'warn')
  assert.equal(loadTone({ load1: 1, load5: 3 }, 2), 'danger')
  assert.equal(loadTone({ load1: 3, load5: 8 }, 0), 'neutral')
  const fc = computeTrafficForecast({ traffic_limit: '1', net_tx_monthly: 1.05 * 1024 ** 3 }, now)
  assert.equal(fc.usagePercent, 105)
  assert.equal(fc.status, 'exhausted')
  assert.deepEqual(['13', '14', '21', '22'].map(day => computeExpireSummary('2026-12-' + day, 'en', now).status),
    ['expired', 'warning', 'warning', 'normal'])
})

test('all sixteen switch combinations gate summaries, counts and columns independent of sparkline setting', () => {
  const s = { price: '42', expire_date: '2026-12-15', ping_ct: null, last_updated: now, net_tx_monthly: 500 }
  for (let mask = 0; mask < 16; mask++) {
    const config = { show_price: !!(mask & 1), show_expire: !!(mask & 2),
      show_three_net_details: !!(mask & 4), show_tf: !!(mask & 8) }
    const m = nodeMetrics(s, config, now, 'en')
    const columns = resolveTableLayout({ detailMode: true, sysConfig: config, showHomeSparklines: false, isLoggedIn: true }).columns
    assert.equal(!!m.priceText, config.show_price)
    assert.equal(m.expiry, config.show_expire)
    assert.equal(!!m.faults.length, config.show_three_net_details)
    assert.equal(!!m.forecast, config.show_tf)
    assert.equal(columns.some(c => c.key === 'traffic'), config.show_tf)
    assert.equal(columns.some(c => c.key === 'billing'), config.show_expire || config.show_price)
    assert.equal(columns.some(c => c.carrierKey || c.probeKey), config.show_three_net_details)
  }
})

test('fault priority temporarily supersedes offline last', () => {
  const rows = [0, 1, 3, 2].map(severity => ({ _metrics: { severity }, is_online: severity !== 3 }))
  assert.deepEqual(sortServers(rows, { faultsFirst: true }).map(s => s._metrics.severity), [3, 2, 1, 0])
})

test('all solid light/dark semantic pairs meet the specified rounded contrast floors', () => {
  const css = readFileSync(new URL('../src/frontend/styles/main.css', import.meta.url), 'utf8')
  const luminance = hex => hex.match(/../g).reduce((sum, part, i) => {
    const n = parseInt(part, 16) / 255
    return sum + [.2126, .7152, .0722][i] * (n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
  }, 0)
  for (const selector of ['body.light', 'body:not(.light)']) {
    const block = css.split(selector + ' {')[1].split('}')[0]
    for (const tone of ['ok', 'warn', 'danger', 'neutral']) {
      const l = k => luminance(block.match(new RegExp('--cf-' + tone + '-' + k + ': #([0-9a-f]{6});'))[1])
      for (const bg of ['bg', 'badge', 'hover']) {
        for (const [fg, floor] of [['text', 7.11], ['border', 4.20]]) {
          const ratio = (Math.max(l(bg), l(fg)) + .05) / (Math.min(l(bg), l(fg)) + .05)
          assert.ok(Number(ratio.toFixed(2)) >= floor, [selector, tone, bg, fg, ratio].join(' '))
        }
      }
    }
  }
})
