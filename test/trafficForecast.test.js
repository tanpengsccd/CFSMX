import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeTrafficCycle,
  computeTrafficForecast,
  formatTrafficInlineSummary,
  GB,
  getTrafficUsedBytes,
  parseTrafficLimitBytes
} from '../src/frontend/utils/trafficForecast.js'

test('parseTrafficLimitBytes handles numeric GB and unit strings', () => {
  assert.equal(parseTrafficLimitBytes('1000'), 1000 * GB)
  assert.equal(parseTrafficLimitBytes(500), 500 * GB)
  assert.equal(parseTrafficLimitBytes('1TB'), 1024 * GB)
  assert.equal(parseTrafficLimitBytes('512MB'), 512 * 1024 * 1024)
  assert.equal(parseTrafficLimitBytes(''), 0)
  assert.equal(parseTrafficLimitBytes('0'), 0)
})

test('getTrafficUsedBytes matches total / ul / dl / max rules', () => {
  const base = { net_rx_monthly: 300 * GB, net_tx_monthly: 100 * GB }
  assert.equal(getTrafficUsedBytes({ ...base, traffic_calc_type: 'total' }), 400 * GB)
  assert.equal(getTrafficUsedBytes({ ...base, traffic_calc_type: 'dl' }), 300 * GB)
  assert.equal(getTrafficUsedBytes({ ...base, traffic_calc_type: 'ul' }), 100 * GB)
  assert.equal(getTrafficUsedBytes({ ...base, traffic_calc_type: 'max' }), 300 * GB)
})

test('computeTrafficCycle clamps reset_day=31 in short months (e.g., Feb)', () => {
  const now = new Date(2026, 1, 20, 12, 0, 0).getTime() // Feb 20, 2026
  const cycle = computeTrafficCycle(31, now)
  assert.equal(cycle.resetDay, 31)
  // Last reset: Jan 31, Next reset: Feb 28
  assert.equal(new Date(cycle.lastResetAt).getDate(), 31)
  assert.equal(new Date(cycle.nextResetAt).getMonth(), 1)
  assert.equal(new Date(cycle.nextResetAt).getDate(), 28)
  assert.ok(cycle.elapsedDaysRaw > 20)
  assert.ok(cycle.daysUntilReset > 7 && cycle.daysUntilReset < 8)
})

test('computeTrafficForecast applies 1-day smoothing floor on reset day', () => {
  // 2 hours after reset on 1st of month
  const now = new Date(2026, 4, 1, 2, 0, 0).getTime()
  const fc = computeTrafficForecast({
    traffic_limit: '1000',
    traffic_calc_type: 'total',
    reset_day: 1,
    net_rx_monthly: 20 * GB,
    net_tx_monthly: 0
  }, now)

  assert.equal(fc.isResetDaySmoothed, true)
  assert.equal(fc.elapsedDaysSmoothed, 1)
  assert.equal(fc.dailyAvgBytes, 20 * GB)
  assert.equal(fc.estimatedUsableDays, 49) // 980 / 20 = 49 days (enough for 31-day month!)
  assert.equal(fc.willExceedBeforeReset, false)
  assert.equal(fc.status, 'ok')
})

test('computeTrafficForecast flags warning/danger when projected to exhaust before reset', () => {
  // 10 days into cycle, 20 days until reset; used 600/1000GB => daily 60GB, remaining 400GB => 6.67 days left (< 20 * 0.6)
  const now = new Date(2026, 4, 11, 0, 0, 0).getTime()
  const fc = computeTrafficForecast({
    traffic_limit: '1000',
    traffic_calc_type: 'total',
    reset_day: 1,
    net_rx_monthly: 400 * GB,
    net_tx_monthly: 200 * GB
  }, now)

  assert.equal(fc.hasLimit, true)
  assert.equal(fc.usagePercent, 60)
  assert.equal(fc.willExceedBeforeReset, true)
  assert.equal(fc.status, 'danger')
  assert.ok(Math.abs(fc.estimatedUsableDays - (400 / 60)) < 0.05)

  const summary = formatTrafficInlineSummary(fc, 'zh')
  assert.match(summary.forecastBadge, /耗尽/)
})

test('computeTrafficForecast handles unlimited and exhausted states cleanly', () => {
  const unlimited = computeTrafficForecast({
    traffic_limit: '',
    reset_day: 15,
    net_rx_monthly: 50 * GB,
    net_tx_monthly: 25 * GB
  }, new Date(2026, 4, 20, 0, 0, 0).getTime())
  assert.equal(unlimited.hasLimit, false)
  assert.equal(unlimited.status, 'unlimited')
  assert.equal(unlimited.remainingBytes, null)
  const unlimitedSummary = formatTrafficInlineSummary(unlimited, 'zh')
  assert.equal(unlimitedSummary.remainText, '∞')
  assert.equal(unlimitedSummary.resetText, '15日')
  assert.equal(unlimitedSummary.forecastBadge, '不限')

  const exhausted = computeTrafficForecast({
    traffic_limit: '100',
    reset_day: 1,
    net_rx_monthly: 120 * GB,
    net_tx_monthly: 0
  }, new Date(2026, 4, 15, 0, 0, 0).getTime())
  assert.equal(exhausted.status, 'exhausted')
  assert.equal(exhausted.remainingBytes, 0)
  assert.equal(exhausted.estimatedUsableDays, 0)
})
