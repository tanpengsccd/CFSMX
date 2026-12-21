import test from 'node:test'
import assert from 'node:assert/strict'
import { behind, matchesServer, serverKey } from '../src/frontend/utils/fleet.js'
import { computeExpireSummary, parseExpireDate } from '../src/frontend/utils/server.js'
import { readFileSync } from 'node:fs'
import { usageRows, usageBreakdown } from '../src/frontend/utils/usage.js'
import { appendLiveLatencyPoint, mergeServerSample } from '../src/frontend/utils/sampleMerge.js'
import { hasEnabledNotificationChannel } from '../src/frontend/components/admin/dependencies.js'

const read = path => readFileSync(new URL('../src/frontend/' + path, import.meta.url), 'utf8')

test('Safari 严格解析下，到期摘要和七天筛选共用 ISO 时间，保留时区与纯日期', t => {
  const parse = Date.parse
  t.mock.method(Date, 'parse', value => value.includes(' ') ? NaN : parse(value))
  const date = '2026-05-10 12:00:00'
  const iso = '2026-05-10T12:00:00'
  const now = parse(iso) - 7 * 86400000
  assert.equal(parseExpireDate(date), parse(iso))
  assert.equal(parseExpireDate(date + '+08:00'), parse(iso + '+08:00'))
  assert.equal(parseExpireDate('2026-05-10'), Date.UTC(2026, 4, 10))
  assert.deepEqual(computeExpireSummary(date, 'zh', now), computeExpireSummary(iso, 'zh', now))
  assert.equal(matchesServer({ expire_date: date }, '', 'expiry', true, now), true)
  assert.equal(matchesServer({ expire_date: date }, '', 'expiry', true, now - 1), false)
  assert.equal(matchesServer({ expire_date: 'invalid' }, '', 'expiry', true, now), false)
})

test('same host IDs on two sites remain independent and filters compare versions numerically', () => {
  const rows = ['alpha', 'beta'].map(source => ({ source, id: '1', tags: 'db,edge', agent_version: 'v2.9' }))
  const index = new Map(rows.map(row => [serverKey(row), row]))
  assert.equal(index.size, 2)
  assert.equal(index.get('beta:1'), rows[1])
  assert.ok(matchesServer(rows[0], 'DB', 'behind', false, Date.now(), '2.10'))
  assert.equal(behind('2.11', '2.10'), false)
  assert.equal(matchesServer(rows[0], '', 'offline', true), false)
})

test('legacy quota keeps zero distinct from missing, uses UTC and projects conservative range', () => {
  const at = new Date('2026-01-01T12:00:00Z')
  const legacy = usageRows({ workersRequests: 0 }, at, true)
  assert.equal(legacy[2].used, 0)
  assert.equal(legacy[2].forecast, 0)
  assert.equal(legacy[2].remaining, 100000)
  assert.equal(legacy[0].used, null)
  const day = {
    durableObjectsRequests: 1, estimated: { durableObjectsRequests: { low: 10, high: 20 } },
    raw: { durableObjects: { invocations: 0 } }, scope: { project: { durableObjectsRequests: 0 } }
  }
  const estimate = usageRows(day, at, true)[3]
  assert.equal(estimate.low, 10)
  assert.equal(estimate.forecast, 40)
  assert.equal(estimate.project, 0)
  assert.equal(usageBreakdown(day)[0][1], 0)
})

test('详情页实时序列按时间去重并保留最近 300 个桶，区分停用、超时和零值', () => {
  const base = Date.UTC(2026, 0, 1)
  let server = {}
  for (let i = 0; i < 301; ++i) {
    const timestamp = base + 24000 * i
    server = appendLiveLatencyPoint(server, { ping_ct: i }, timestamp, 300)
    server = appendLiveLatencyPoint(server, { ping_ct: i + 1 }, timestamp, 300)
  }
  assert.equal(server.ping.length, 300)
  assert.equal(server.ping[0].ct, 2)
  assert.equal(server.ping.at(-1).ct, 301)
  const metrics = mergeServerSample({ id: 'a', cpu: 30 }, { id: 'b', ping_ct: false, ping_cu: null, ping_cm: 0 })
  assert.deepEqual([metrics.id, metrics.cpu, metrics.ping_ct, metrics.ping_cu, metrics.ping_cm], ['a', 30, false, null, 0])
})

test('切换站点、进入防护或离开详情时取消旧样本刷新', () => {
  const detail = read('views/ServerDetail.vue')
  assert.match(detail, /closeSocket = [\s\S]*?clearTimeout\(flushTimer\)[\s\S]*?pendingSample = null/)
  assert.match(detail, /onPause\(\)[\s\S]*?clearTimeout\(flushTimer\)[\s\S]*?pendingSample = null/)
  assert.match(detail, /if \(String\(incomingId\) !== serverId.value\) return/)
  assert.match(detail, /if \(!flushTimer\)[\s\S]*?setTimeout\(flushSample, delay\)/)
})

test('通知状态只返回布尔值，折叠头不泄露凭据或目标', () => {
  const ch = { type: 'telegram', enabled: true, config: { bot_token: 'demo_token_placeholder', chat_id: 'room' } }
  assert.equal(hasEnabledNotificationChannel({ notification_channels: [ch] }), true)
  ch.config.chat_id = ''
  assert.equal(hasEnabledNotificationChannel({ notification_channels: [ch] }), false)
  const view = read('components/admin/AdminSettingsView.vue')
  assert.match(read('components/admin/NotificationChannelFields.vue'), /secret\(key\) && !visible\[key\] \? 'password'/)
  assert.doesNotMatch(view, /:badge="[^"]*form\.(tg_bot_token|tg_chat_id|notification_webhook_url)/)
})
