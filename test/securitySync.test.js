import assert from 'node:assert/strict'
import test from 'node:test'
import { createLiveSocket, fetchHistoryAll, fetchServerDetail, fetchServersAll, loadSiteConfigsOnce, resetConfigCache } from '../src/frontend/utils/api.js'
import { saveChangedSettings } from '../src/frontend/utils/adminApi.js'
import { monitorSite, observeShield, shields } from '../src/frontend/utils/shieldMonitor.js'
import { buildAutoDiscoveryInstallCommand, buildCustomInstallCommand } from '../src/shared/installCommand.js'
import { buildReportUrl } from '../src/shared/agentReport.js'
import { changedSettings, diffRules, generateReportPath, ranges, securityForm } from '../src/frontend/components/admin/securitySettings.js'

const host = 'https://panel.example.com'
const privateHost = 'ingest.example.com'
const path = '/u/Example_Path-ABC'
const panel = new URL(host).hostname
const mask = '***configured***'

for (const build of [buildCustomInstallCommand, buildAutoDiscoveryInstallCommand]) {
  test(build.name + ' separates panel bootstrap, reporting and PowerShell arguments', () => {
    for (const [settings, expected] of [
      [{ agent_report_host: privateHost }, 'https://' + privateHost + '/update'],
      [{ agent_report_path: path }, host + path],
      [{ agent_report_host: privateHost, agent_report_path: path }, 'https://' + privateHost + path]
    ]) {
      for (const targetOs of ['linux', 'mac', 'windows']) {
        const cmd = build({ host, reportUrl: buildReportUrl(host, settings), targetOs, serverId: 'example' })
        assert.ok(cmd.includes(host + '/install-agent.' + (targetOs === 'windows' ? 'ps1' : 'sh')))
        assert.ok(cmd.includes('-url=' + (targetOs === 'windows' ? "'" + expected + "'" : expected)))
        assert.ok(!cmd.includes(host + '/update'))
      }
      const wrapped = build({ host, reportUrl: buildReportUrl(host, settings), installMode: 'cfsm-user' })
      assert.ok(wrapped.includes('-url=' + expected))
      if (build === buildCustomInstallCommand) {
        assert.ok(build({ host, reportUrl: buildReportUrl(host, settings), targetOs: 'docker' }).includes("WORKER_URL='" + expected + "'"))
      }
    }
  })
}

test('partial saves exclude unchanged, missing and masked values, retaining explicit clears', () => {
  const before = { ...securityForm({ cf_waf_token: mask, agent_report_host: privateHost, agent_report_host_only: 'true' }), ua: 'cfsm', appearance_options: { theme_options: {} } }
  assert.equal(Object.keys(securityForm({})).length, 18)
  assert.equal(before.agent_report_host_only, true)
  assert.equal(securityForm({ cf_waf_token: 'example' }).cf_waf_token, mask)
  assert.deepEqual(changedSettings(before, structuredClone(before), panel), {})
  assert.deepEqual(changedSettings(before, { ...before, cf_waf_rate_limit_10s: 80 }, panel), { cf_waf_rate_limit_10s: '80' })
  assert.deepEqual(changedSettings(before, { ua: 'example', cf_waf_token: ' ' + mask, agent_report_host: undefined }, panel), { ua: 'example' })
  assert.deepEqual(changedSettings(before, { agent_report_host: '', cf_waf_token: '', agent_report_host_only: false }, panel),
    { agent_report_host: '', cf_waf_token: '', agent_report_host_only: 'false' })
  assert.deepEqual(changedSettings({}, { cf_waf_token: mask, agent_report_path: mask, agent_report_host: mask }, panel), {})
})

test('report paths are 144 random bits and reject reserved names and panel collisions', () => {
  const generated = new Set(Array.from({ length: 32 }, generateReportPath))
  assert.equal(generated.size, 32)
  for (const value of generated) assert.match(value, /^\/u\/[A-Za-z0-9_-]{24}$/)
  for (const value of ['https://PANEL.example.com:443/', 'localhost', 'a..com', 'foo.example.com:65536', '127.example.123', '*.example.com']) {
    assert.throws(() => changedSettings({}, { agent_report_host: value }, panel))
  }
  for (const value of ['/a', '/API/example', '///Admin/abc', '/InstallFoo', '/u/abc?def', '/oauth/example', 'a'.repeat(128)]) {
    assert.throws(() => changedSettings({}, { agent_report_path: value }, panel))
  }
  assert.deepEqual(changedSettings({}, { agent_report_host: 'https://INGEST.example.com:443/', agent_report_path: '//' + path }, panel),
    { agent_report_host: privateHost, agent_report_path: path, agent_report_host_block_web: 'true' })
})

test('WAF domains, token, zones, mode and threshold boundaries match the settings contract', () => {
  assert.deepEqual(changedSettings({}, { cf_waf_panel_hosts: 'Panel.example.com., panel.example.com' }, panel), { cf_waf_panel_hosts: panel })
  for (const invalid of [
    { cf_waf_token: 'two words' }, { cf_waf_zone_id: 'bad/id' }, { cf_waf_panel_hosts: privateHost },
    { cf_waf_panel_hosts: panel + ',' }, { cf_waf_panel_hosts: host }, { surge_shield_mode: 'manual' }
  ]) assert.throws(() => changedSettings({ agent_report_host: privateHost }, invalid, panel))
  for (const [key, [min, max]] of Object.entries(ranges)) {
    for (const value of [min, max]) assert.equal(changedSettings({}, { [key]: value }, panel)[key], String(value))
    for (const value of [min - 1, max + 1, '1e2', '30.5', '']) assert.throws(() => changedSettings({}, { [key]: value }, panel))
  }
})

test('WAF diff aligns updates, additions and removals by ref', () => {
  const before = [{ ref: 'old' }, { ref: 'keep', expression: 'a' }]
  const after = [{ ref: 'keep', expression: 'b' }, { ref: 'new' }]
  const rows = diffRules({ before, after })
  assert.equal(rows[0].after, undefined)
  assert.equal(rows[1].before.expression, 'a')
  assert.equal(rows[1].after.expression, 'b')
  assert.equal(rows[2].before, undefined)
})

const active = { active: true, snapshotTtlSec: 10, mode: 'auto' }
const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture(t) {
  const sockets = []
  class Socket extends EventTarget {
    constructor() { super(); sockets.push(this) }
    send() {}
    close() { this.closed = true }
    fire(type, data) { this.dispatchEvent(Object.assign(new Event(type), data)) }
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  for (const [key, value] of Object.entries({
    WebSocket: Socket, window: { __APP_API_BASES__: [host, 'https://second.example.com'] },
    document: { hidden: false }, localStorage: { getItem: key => key === 'jwt_token' ? 'example' : null }
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => {
    resetConfigCache()
    for (const index of shields.keys()) observeShield(index, null)
  })
  const start = (read, extra = {}) => {
    const monitor = monitorSite(0, {
      read, onSnapshot() {}, onPause() {},
      connect: handlers => createLiveSocket('all', { ...handlers, ...extra })
    })
    t.after(() => monitor.close())
    return monitor
  }
  return { sockets, start, tick: async ms => { t.mock.timers.tick(ms); await flush() } }
}

test('shield frame cancels lifetime and replay, pauses one site, retries failures, then resumes once', async t => {
  const { sockets, start, tick } = fixture(t)
  let reads = 0
  let timeouts = 0
  const controller = start(async () => {
    if (++reads === 1) throw new Error('offline')
    return reads === 2 ? { shield: active } : { servers: [] }
  }, { timeoutMinutes: 1, onTimeout: () => timeouts++ })
  sockets[0].fire('open')
  sockets[0].fire('message', { data: JSON.stringify({ ...active, type: 'shield_mode' }) })
  sockets[0].fire('close', { code: 4008 })
  assert.ok(sockets[0].closed)
  assert.ok(shields.has(0) && !shields.has(1))
  await tick(9999)
  assert.equal(reads, 0)
  await tick(1)
  assert.equal(sockets.length, 1)
  assert.ok(shields.has(0))
  await tick(10000)
  assert.equal(reads, 2)
  await tick(10000)
  assert.equal(shields.has(0), false)
  assert.equal(sockets.length, 2)
  controller.close()
  await tick(60000)
  assert.equal(timeouts, 0)
})

test('4008 defaults to 45 seconds and hidden or disposed routes do not poll', async t => {
  const { sockets, start, tick } = fixture(t)
  let reads = 0
  const c = start(async () => { reads++; return { shield: { active: true } } })
  sockets[0].fire('close', { code: 4008 })
  await tick(44999)
  assert.equal(reads, 0)
  await tick(1)
  assert.equal(reads, 1)
  document.hidden = true
  await tick(45000)
  c.close()
  document.hidden = false
  await tick(45000)
  assert.equal(reads, 1)
})

test('1006 requires an authenticated business probe and 4002 remains terminal', async t => {
  const { sockets, start, tick } = fixture(t)
  let timeouts = 0
  fetch.mock.mockImplementation(async () => Response.json({ id: 'example', shield: active }))
  start(() => fetchServerDetail('example'), { onTimeout: () => timeouts++ })
  sockets[0].fire('close', { code: 1006 })
  await tick(1000)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, host + '/api/server?id=example')
  assert.equal(init.credentials, 'include')
  assert.equal(init.headers.Authorization, 'Bearer example')
  assert.ok(shields.has(0))
  assert.equal(sockets.length, 1)
  fetch.mock.mockImplementation(async () => Response.json({ success: false }))
  await tick(10000)
  assert.equal(sockets.length, 1)
  fetch.mock.mockImplementation(async () => Response.json({ id: 'example' }))
  await tick(10000)
  sockets[1].fire('close', { code: 4002 })
  await tick(60000)
  assert.equal(timeouts, 1)
  assert.equal(sockets.length, 2)
})

test('config and per-site list isolate protection, late reads cannot resurrect a closed route', async t => {
  const { sockets, start, tick } = fixture(t)
  fetch.mock.mockImplementation(async url => Response.json(url.startsWith(host) ? { shield: active, servers: [] } : { servers: [] }))
  await loadSiteConfigsOnce()
  const data = await fetchServersAll(0)
  assert.deepEqual([...data.shields.keys()], [0])
  assert.equal(shields.size, 1)
  let done
  const c = start(() => new Promise(resolve => { done = resolve }))
  await tick(10000)
  c.close()
  done({ servers: [] })
  await flush()
  assert.ok(shields.has(0))
  assert.equal(sockets.length, 0)
})

test('history caches deferred responses, accepts hot object rows, refetches arrays after recovery', async t => {
  fixture(t)
  const rows = [{ cpu: 4 }]
  fetch.mock.mockImplementationOnce(async () => Response.json({ shield: active, shieldDegraded: true, data: [] }), 0)
  fetch.mock.mockImplementationOnce(async () => Response.json({ shield: active, shieldDegraded: false, data: rows }), 1)
  fetch.mock.mockImplementationOnce(async () => Response.json(rows), 2)
  assert.equal((await fetchHistoryAll('example', 1)).degraded, true)
  assert.equal((await fetchHistoryAll('example', 1)).degraded, true)
  assert.deepEqual((await fetchHistoryAll('example', 6)).rows, rows)
  observeShield(0, null)
  assert.deepEqual((await fetchHistoryAll('example', 1)).rows, rows)
  assert.equal(fetch.mock.calls.length, 3)
})

test('security changes use admin POST and enabling Turnstile reuses existing keys through PATCH', async t => {
  fixture(t)
  const patch = { surge_shield_mode: 'always_static' }
  await saveChangedSettings(patch, 0)
  const [url, req] = fetch.mock.calls[0].arguments
  assert.equal(url, host + '/admin/api')
  assert.equal(req.method, 'POST')
  assert.deepEqual(JSON.parse(req.body), { action: 'save_settings', settings: patch })
  await saveChangedSettings({ turnstile_enabled: 'true' }, 0)
  const [endpoint, next] = fetch.mock.calls[1].arguments
  assert.equal(endpoint, host + '/api/v1/settings')
  assert.equal(next.method, 'PATCH')
  assert.deepEqual(JSON.parse(next.body), { settings: { turnstile_enabled: 'true' } })
})

test('REST v1 error envelopes normalize to readable strings and HTTP origins stay intact for path-only reporting', async t => {
  fixture(t)
  fetch.mock.mockImplementationOnce(async () =>
    Response.json({ ok: false, error: { code: 'confirmation_required', message: 'Destructive operation requires confirm=true' } }, { status: 400 })
  )
  const res = await saveChangedSettings({ turnstile_enabled: 'true' }, 0)
  assert.equal(res.error, 'Destructive operation requires confirm=true')
  assert.equal(res.code, 'confirmation_required')
  assert.equal(res.message, 'Destructive operation requires confirm=true')

  const httpCmd = buildCustomInstallCommand({
    host: 'http://192.0.2.10:8787',
    reportUrl: buildReportUrl('http://192.0.2.10:8787', { agent_report_path: path }),
    targetOs: 'linux',
    serverId: 'example'
  })
  assert.ok(httpCmd.includes(`-url=http://192.0.2.10:8787${path}`))
})

test('详情三天窗口复用四天接口，兼容秒与毫秒且不污染缓存', async t => {
  fixture(t)
  const now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const start = now - 72 * 3600_000
  const rows = [{ timestamp: start - 1 }, { timestamp: start / 1000 }, { timestamp: now }]
  fetch.mock.mockImplementation(async url => {
    assert.equal(new URL(url).searchParams.get('hours'), '96')
    return Response.json(rows)
  })
  assert.deepEqual((await fetchHistoryAll('detail', 72)).rows, rows.slice(1))
  assert.deepEqual((await fetchHistoryAll('detail', 96)).rows, rows)
  assert.equal(fetch.mock.calls.length, 1)
})
