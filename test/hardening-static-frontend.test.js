import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRouter, createMemoryHistory } from 'vue-router'
import { syncAssets, staticError, activationLink } from '../src/frontend/components/admin/staticVisitor.js'
import { upgradeFeatures, optionalPermissions } from '../src/frontend/components/admin/cloudflare.js'
import { changedSettings } from '../src/frontend/components/admin/securitySettings.js'
import { maskSecretPreview } from '../src/shared/secretMask.js'
import zh from '../src/frontend/components/admin/locales/zh.js'
import en from '../src/frontend/components/admin/locales/en.js'

const meta = {
  'cfsmx-static-visitor': '1',
  'cfsmx-snapshot-base': '/data/snapshot///',
  apiBase: 'https://panel.example.com'
}
globalThis.document = { querySelector: (key) => ({ getAttribute: () => meta[key.split('"')[1]] }) }
globalThis.location = { origin: 'https://status.example.com' }
globalThis.window = { location }
const mode = await import('../src/frontend/utils/staticMode.js')
const api = await import('../src/frontend/utils/api.js')
const { initConfig } = await import('../src/frontend/utils/config.js')
const { buildCloudflareTokenTemplateUrl } = await import('../src/frontend/utils/adminApi.js')
const source = (path) => readFileSync(new URL('../src/frontend/' + path, import.meta.url), 'utf8')

test('静态站只读同源 JSON，保留三网样本，单机复用列表', async (t) => {
  assert.equal(mode.staticMode, true)
  assert.equal(mode.snapshotBase, '/data/snapshot')
  assert.deepEqual(initConfig(), [location.origin])
  assert.deepEqual(
    [undefined, 12, 600].map((static_refresh_sec) => mode.refreshMs({ static_refresh_sec })),
    [120000, 30000, 300000]
  )
  const requests = []
  const samples = Array.from({ length: 20 }, (_, ct) => ({ ct }))
  const now = Date.now()
  const points = Array.from({ length: 145 }, (_, i) => ({ timestamp: now - i * 600000 }))
  let enabled = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(url)
    assert.equal(init.headers, undefined)
    assert.equal(init.credentials, 'omit')
    if (url.endsWith('config.json'))
      return Response.json({ authorization: true, turnstile_enabled: true, static_history_enabled: enabled })
    if (url.endsWith('servers.json'))
      return Response.json({
        generatedAt: new Date().toISOString(),
        servers: [
          { id: 'a/b', ping: samples, loss: samples },
          { id: 'one', historyShard: 0 },
          { id: 'two', historyShard: 0 }
        ],
        sysConfig: { show_tf: true }
      })
    if (url.endsWith('/s0.json')) return Response.json({ servers: { one: points, two: points.slice(0, 1) } })
    if (url.endsWith('/a%2Fb.json')) return Response.json({ points })
    return new Response(null, { status: 404 })
  })
  const [{ data }] = await api.loadSiteConfigsOnce()
  assert.equal(data.authorization, false)
  assert.equal(data.visitor_only, true)
  assert.equal(data.turnstile_enabled, false)
  const list = await api.fetchServersAll()
  assert.deepEqual(list.servers[0].ping, samples)
  assert.deepEqual(list.servers[0].loss, samples)
  const server = await api.fetchServerDetail('a/b')
  assert.equal(server.server.id, 'a/b')
  assert.deepEqual(server.latestReportUpdates, [])
  assert.equal(server.sysConfig.show_tf, true)
  await assert.rejects(api.fetchServerDetail('absent'))
  const ranges = await Promise.all(
    [1 / 6, 0.5, 1, 6, 12, 24].map((hours) => api.fetchHistoryAll('a/b', hours))
  )
  assert.deepEqual(
    ranges.map((r) => r.rows.length),
    [2, 4, 7, 37, 73, 145]
  )
  assert.equal((await api.fetchHistoryAll('missing', 1)).staticHistoryPending, true)
  assert.equal(api.createLiveSocket('all').isConnected, false)
  assert.deepEqual(
    requests,
    ['config', 'servers', 'history/a%2Fb', 'history/missing'].map((key) => '/data/snapshot/' + key + '.json')
  )
  assert.equal((await api.fetchHistoryAll('one', 1)).rows.length, 7)
  assert.equal((await api.fetchHistoryAll('two', 1)).rows.length, 1)
  assert.equal(requests.filter((path) => path.endsWith('/s0.json')).length, 1)
  enabled = false
  api.resetConfigCache()
  await api.loadSiteConfigsOnce()
  assert.equal((await api.fetchHistoryAll('off', 1)).staticHistoryDisabled, true)
  assert.equal(requests.length, 6)
})

test('路由守卫在异步分包解析前拦截管理与登录路径', async () => {
  let loads = 0
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: {} },
      {
        path: '/:pathMatch(.*)*',
        component: async () => {
          loads++
          return {}
        }
      }
    ]
  })
  router.beforeEach((to) => (mode.staticRedirect(to.path) ? { path: '/', replace: true } : undefined))
  for (const path of ['/admin', '/login', '/ADMIN/a', '/login-test']) {
    await router.push(path)
    assert.equal(router.currentRoute.value.path, '/')
  }
  assert.equal(loads, 0)
  assert.match(source('router/index.js'), /beforeEach[\s\S]*staticRedirect\(to.path\)/)
})

test('十二项默认权限、R2 开通引导、错误处理和凭据只写', () => {
  const keys = (features) =>
    JSON.parse(
      new URL(buildCloudflareTokenTemplateUrl({ features })).searchParams.get('permissionGroupKeys')
    ).map((x) => x.key + ':' + x.type)
  assert.equal(keys().length, 12)
  assert.deepEqual(keys(upgradeFeatures({}, 'static')), keys())
  for (const locale of [zh, en]) {
    assert.match(locale.svPayment, /PayPal/)
    assert.match(locale.svPrice, /10 GB/)
    assert.ok(locale[staticError('r2_not_enabled')])
  }
  assert.match(activationLink(''), /\?to=\/:account\/r2\/overview$/)
  const secret = 'demo_token_placeholder'
  const saved = {
    cloudflare_token: maskSecretPreview(secret)
  }
  for (const value of Object.values(saved)) assert.equal(value, 'demo••••lder')
  assert.deepEqual(changedSettings({}, saved), {})
  assert.match(source('components/admin/SecretField.vue'), /!stored && value && !writeOnly/)
  const extras = ['workers_r2:edit', 'cache_settings:edit', 'zone_transform_rules:edit']
  assert.deepEqual(keys(upgradeFeatures({}, 'static')).slice(-3), extras)
  const legacy = buildCloudflareTokenTemplateUrl({
    permissions: ['workers_r2_storage:edit', 'cache_rules:edit']
  })
  assert.deepEqual(
    JSON.parse(new URL(legacy).searchParams.get('permissionGroupKeys'))
      .slice(-2)
      .map((p) => p.key + ':' + p.type),
    extras.slice(0, 2)
  )
  const view = source('components/admin/AdminSettingsView.vue')
  const cf = view
    .split("activeSettingsSection === 'cloudflare'")[1]
    .split("activeSettingsSection === 'security'")[0]
  assert.match(
    cf,
    /<CloudflareArchitectureDiagram[\s\S]*<StaticVisitorPanel[\s\S]*<RulesSummaryPanel/
  )
  assert.equal(view.match(/v-model="form.visitor_only_hosts"/g).length, 1)
  assert.doesNotMatch(view + source('components/admin/StaticVisitorPanel.vue'), /FieldHelpTip/)
  const diagram = source('components/admin/CloudflareArchitectureDiagram.vue')
  assert.match(diagram, /<svg/)
  assert.doesNotMatch(diagram, /https?:|href=/)
})

test('R2 需先解绑、域名未启用和桶缺失分别提示，字段锁定引用实际回退按钮', () => {
  assert.equal(staticError('rollback_required'), 'svRollbackRequired')
  assert.equal(staticError('domain_disabled'), 'svBinding')
  assert.equal(staticError('bucket_not_found'), 'svMissingBucket')
  for (const locale of [zh, en]) {
    assert.match(locale.svBinding, /R2.*桶.*自定义域名.*启用|R2 bucket.*custom domain.*enabled/)
    assert.match(locale.svMissingBucket, /未找到 R2 存储桶|R2 bucket is missing/)
    assert.ok(locale.svBucketLocked.includes(locale.svRollback))
    assert.match(locale.svBucketLocked, /桶名.*管辖区|bucket name.*jurisdiction/)
    assert.notEqual(locale.svBucketLocked, locale.svBinding)
  }
  const panel = source('components/admin/StaticVisitorPanel.vue')
  assert.match(panel, /<LockedControlGuard :locked="bound" :reason="t\('svBucketLocked'\)"/)
  assert.doesNotMatch(panel, /svBinding/)
})

test('分批同步固定 force 和构建，游标停滞或构建漂移立即停止', async () => {
  const calls = []
  await syncAssets(
    async (name, args) => {
      calls.push([name, args])
      return { nextOffset: args.offset + 1, buildHash: 'demo', total: 3, done: args.offset === 2 }
    },
    true,
    () => {}
  )
  assert.deepEqual(
    calls,
    [0, 1, 2].map((offset) => [
      'sync_assets',
      { offset, force: true, buildHash: offset ? 'demo' : undefined }
    ])
  )
  await assert.rejects(
    syncAssets(
      async () => ({ nextOffset: 0, buildHash: 'demo', total: 2, done: false }),
      false,
      () => {}
    ),
    /invalid_cursor/
  )
  await assert.rejects(
    syncAssets(
      async (_, args) => ({
        nextOffset: args.offset + 1,
        buildHash: 'build' + args.offset,
        total: 2,
        done: args.offset === 1
      }),
      false,
      () => {}
    ),
    /build_changed/
  )
})

test('静态时钟固定于六分钟前的快照，长期归档复用同片', async t => {
  api.resetConfigCache()
  const now = Date.now()
  const generatedAt = new Date(now - 360000).toISOString()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('servers.json')) return Response.json({generatedAt,servers:[{id:'a',historyShard:2},{id:'b',historyShard:2}]})
    assert.equal(url, '/data/snapshot/archive/s2.json')
    calls++
    const rows = [[generatedAt.slice(0,10),1,{ct:[15,20,10]}]]
    return Response.json({servers:{a:rows,b:rows}})
  })
  await mode.snapshot('servers')
  const {sourceClock} = await import('../src/frontend/composables/useFleetConnection.js')
  assert.equal(sourceClock({connected:true}, now), now-360000)
  const { hostState } = await import('../src/frontend/utils/metricCatalog.js')
  const server = { last_updated: now - 365000 }
  assert.equal(hostState(server, now), 'offline')
  assert.equal(hostState(server, sourceClock({}, now)), 'online')
  for(const id of ['a','b']) assert.equal((await api.fetchHistoryAll(id,720)).rows[0].ping_ct_max,20)
  assert.equal(calls,1)
})

test('开通前隐藏运维操作，确认后全量同步，错误不显示原始码', () => {
  const panel = source('components/admin/StaticVisitorPanel.vue')
  assert.match(panel, /<template v-if="bound">\s*<button[^>]+sync_assets[^]*?push_now[^]*?<\/template>/)
  assert.match(panel, /<label v-if="bound"[^>]*>\s*<StitchCheckbox v-model="force"/)
  assert.match(panel, /detach_worker_domain/)
  assert.match(panel, /syncAssets\(call, name === 'provision' \|\| force.value/)
  assert.match(panel, /wafBackups.*forEach\(download\)/)
  assert.match(zh.svConfirm, /确认开通并自动建桶切换/)
  assert.doesNotMatch(panel, /{{\s*(problem.code|status.lastErrorCode)\s*}}/)
  for (const code of ['bucket_not_found', 'static_not_provisioned', 'worker_domain_permission_required',
    'worker_domain_conflict', 'slots', 'zone_account_mismatch', 'zone_unavailable'])
    for (const lang of [zh, en]) assert.ok(lang[staticError(code)] && !lang[staticError(code)].startsWith(code))
})

test('任一静态快照关闭历史即中止在途分片，恢复时重新取数并丢弃旧曲线', async t => {
  api.resetConfigCache()
  t.after(api.resetConfigCache)
  let config = true, list = true, reads = 0, signal, releaseConfig
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('config.json')) {
      if (!list) await new Promise(resolve => { releaseConfig = resolve })
      return Response.json({ static_history_enabled: config })
    }
    if (url.endsWith('servers.json')) {
      return Response.json({ historyEnabled: list, servers: [{ id: 'one', historyShard: 0 }] })
    }
    assert.match(url, /history\/s0\.json$/)
    if (++reads === 2) {
      signal = init.signal
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    }
    return Response.json({ servers: { one: [{ timestamp: Date.now(), cpu: reads }] } })
  })
  await api.loadSiteConfigsOnce()
  await api.fetchServersAll()
  assert.equal((await api.fetchHistoryAll('one')).rows[0].cpu, 1)
  const pending = api.fetchHistoryAll('one', 1, 0, { force: true })
  list = false
  const refresh = api.fetchServersAll()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(signal.aborted, true)
  assert.equal((await pending).staticHistoryDisabled, true)
  releaseConfig()
  await refresh
  assert.equal((await api.fetchHistoryAll('one', 720)).staticHistoryDisabled, true)
  list = true
  config = false
  await api.fetchServerDetail('one', 0, { refresh: true })
  assert.equal((await api.fetchHistoryAll('one')).staticHistoryDisabled, true)
  assert.equal(reads, 2)
  config = true
  await api.fetchServersAll()
  assert.equal((await api.fetchHistoryAll('one')).rows[0].cpu, 3)
})
