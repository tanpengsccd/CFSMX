import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCloudflareTokenTemplateUrl } from '../src/frontend/utils/adminApi.js'
import { allPermissions, features, permissions, permissionMatrix, upgradeFeatures, hasSplitCredentials, unifyCredentials } from '../src/frontend/components/admin/cloudflare.js'
import { changedSettings, tokenMask } from '../src/frontend/components/admin/securitySettings.js'

const options = { token: true, accountId: 'b'.repeat(32), host: 'ingest.example.com' }
const report = (denied = []) => ({
  success: true, tokenConfigured: true,
  capabilities: Object.fromEntries(features.map(key => [key, { status: denied.includes(key) ? 'denied' : 'ok' }])),
  missingKeys: denied.map(key => permissions[key])
})
const gates = (data, overrides = {}) => permissionMatrix(data, { ...options, ...overrides }, key => key).gates

test('按功能创建用户级模板固定 Zone Read，叠加权限去重并限定用户级入口', () => {
  const template = params => {
    const url = new URL(buildCloudflareTokenTemplateUrl(params))
    assert.equal(url.origin, 'https://dash.cloudflare.com')
    assert.equal(url.pathname, '/profile/api-tokens')
    assert.equal(url.searchParams.get('zoneId'), 'all')
    assert.equal(url.searchParams.get('accountId'), '*')
    assert.equal(url.searchParams.get('name'), 'CFSMX')
    return JSON.parse(url.searchParams.get('permissionGroupKeys')).map(({ key, type }) => key + ':' + type)
  }
  assert.deepEqual(template(), Object.values(allPermissions))
  assert.deepEqual(template({}), Object.values(allPermissions))
  assert.deepEqual(template({ features: [], accountId: 'bad' }), ['zone:read'])
  assert.deepEqual(template({ features: ['workers_routes', 'dns'], permissions: ['dns:edit'], accountId: options.accountId }),
    ['zone:read', 'dns:edit', 'workers_routes:edit'])
  assert.deepEqual(template({ permissions: [{ key: 'zone_waf', type: 'edit' }] }), ['zone:read', 'zone_waf:edit'])
  assert.deepEqual(template({ permissions: ['turnstile:edit'] }), ['zone:read', 'challenge_widgets:edit'])
  assert.deepEqual(template({ permissions: ['challenge_widgets:edit'] }), ['zone:read', 'challenge_widgets:edit'])
  assert.ok(template().includes('challenge_widgets:edit'))
  assert.ok(template().includes('zone_waf:edit'))
  assert.equal(template().includes('turnstile:edit'), false)
})

test('每项权限单独控制折叠头，未检测默认锁门，已有密钥不能绕过权限', () => {
  const affected = { zones: ['dns','waf','workers_routes'], dns: ['dns','workers_routes'], analytics: ['analytics'],
    turnstile: ['turnstile'], waf: ['waf'], workers_routes: ['workers_routes'] }
  for (const gate of Object.values(gates(null))) assert.equal(gate.locked, true)
  for (const key of features) {
    const data = report([key])
    const entries = Object.entries(gates(data))
    assert.deepEqual(entries.filter(([, g]) => g.locked).map(([name]) => name), affected[key])
    for (const [, g] of entries.filter(([, g]) => g.locked)) {
      assert.equal(g.action, 'upgrade')
      assert.ok(g.depChips.some(item => item.label === 'dep_' + key && !item.ok))
    }
  }
  assert.equal(gates(report(), { host: '' }).workers_routes.action, 'host')
  assert.equal(gates(report(), { accountId: '' }).analytics.action, 'account')
  for (const override of [{ keys: true }, { manual: true }]) {
    const g = gates(null, override).turnstile
    assert.equal(g.locked, true)
    assert.equal(g.ready, false)
  }
})

test('缺权补齐预选目标功能、所有已通和缺失能力，阻断、无效 Zone 和错误不当作缺权', () => {
  const data = report(['turnstile','waf','workers_routes'])
  data.capabilities.analytics.status = 'error'
  assert.deepEqual(upgradeFeatures(data, 'turnstile'), ['zones','dns','turnstile','waf','workers_routes'])
  assert.deepEqual(upgradeFeatures(data), ['zones','dns','turnstile','waf','workers_routes'])
  data.capabilities.zones.status = 'invalid_zone'
  data.capabilities.dns.status = 'blocked_by_zone'
  assert.equal(gates(data).dns.action, 'zone')
  assert.equal(gates(data).analytics.action, 'check')
})

test('被动诊断 cfat_ 账号级 Token 不支持 Turnstile 并透出 HTTP 400 细节引导补权', () => {
  const accountReport = {
    ...report(['turnstile']),
    tokenKind: 'account'
  }
  accountReport.capabilities.turnstile.unsupportedByAccountToken = true
  const { gates: accountGates, matrix } = permissionMatrix(accountReport, options, key => key)
  const turnstileChip = matrix.find(item => item.label.startsWith('cap_turnstile'))
  assert.equal(turnstileChip.ok, false)
  assert.equal(turnstileChip.tone, 'error')
  assert.equal(turnstileChip.label, 'cap_turnstile · status_account_token_unsupported')
  assert.equal(accountGates.turnstile.locked, true)
  assert.equal(accountGates.turnstile.action, 'upgrade')
  assert.equal(accountGates.turnstile.actionLabelKey, 'resolve_switch_user_token')
  assert.equal(accountGates.turnstile.lockReason, 'turnstileAccountTokenUnsupported')

  // HTTP 400 non-permission Turnstile error is surfaced clearly and triggers upgrade guidance
  const badReqReport = report()
  badReqReport.capabilities.turnstile = {
    status: 'error',
    ok: false,
    httpStatus: 400,
    requiredKey: 'challenge_widgets:edit',
    message: 'Cloudflare Turnstile 检测失败（HTTP 400：Invalid pagination）'
  }
  const { gates: badReqGates, matrix: badReqMatrix } = permissionMatrix(badReqReport, options, key => key)
  assert.match(badReqMatrix.find(item => item.label.startsWith('cap_turnstile')).label, /HTTP 400/)
  assert.equal(badReqGates.turnstile.action, 'upgrade')
  assert.match(badReqGates.turnstile.lockReason, /HTTP 400.*Invalid pagination/)
  assert.ok(upgradeFeatures(badReqReport).includes('turnstile'))
})

test('主凭据保存或明确清理时才对齐旧配置，局部保存不泄漏掩码', () => {
  const cleared = { cf_dns_reuse_cf_token: 'true', cf_dns_token: '', cf_waf_reuse_cf_token: 'true', cf_waf_token: '', cf_waf_zone_id: '' }
  for (const field of Object.keys(cleared)) {
    const legacy = hasSplitCredentials({ [field]: field.includes('reuse') ? 'false' : tokenMask })
    assert.ok(legacy)
    const patch = changedSettings({}, { cloudflare_token: tokenMask, site_title: 'Demo' })
    assert.deepEqual(unifyCredentials(patch, { legacy, hasToken: true }), { site_title: 'Demo' })
    assert.deepEqual(unifyCredentials({}, { legacy, hasToken: true, cleanup: true }), cleared)
  }
  const token = { cloudflare_token: 'demo_token_placeholder' }
  assert.deepEqual(unifyCredentials({ ...token }, {}), { ...token, ...cleared })
  assert.deepEqual(unifyCredentials({ cf_dns_enabled: 'true' }, { hasToken: true }), { cf_dns_enabled: 'true', ...cleared })
  assert.deepEqual(unifyCredentials({ cf_dns_notify: 'false' }, { hasToken: true }), { cf_dns_notify: 'false' })
})

test('D1 缓存恢复无请求，重测省略掩码，仅用户提交时持久化，多账户未选锁定', async t => {
  const { effectScope, reactive, nextTick } = await import('vue')
  const { useCloudflarePermissions } = await import('../src/frontend/components/admin/useCloudflarePermissions.js')
  const form = reactive({ cloudflare_token: '', cloudflare_account_id: '', visitor_only_hosts: 'status.example.com' })
  const security = reactive({ agent_report_host: '' })
  const scope = effectScope()
  t.after(() => scope.stop())
  const cf = scope.run(() => useCloudflarePermissions(form, security, 0))
  const mask = 'demo••••lder'
  const accounts = [{ id: options.accountId }, { id: 'c'.repeat(32) }]
  const cache = { capabilities: report(['waf']).capabilities, discoveredAccounts: accounts,
    accountId: options.accountId, checkedAt: new Date().toISOString(), stale: false }
  const saved = { cloudflare_token: mask, cloudflare_account_id: options.accountId, cf_token_check_cache: cache }
  const calls = []
  let response = { success: true, persisted: true, cloudflare_token_masked: mask, cf_token_check_cache: cache }
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body))
    return Response.json(response)
  })
  cf.hydrate({ ...saved, cf_token_check_cache: { ...cache, stale: true } })
  assert.equal(cf.locked.value, true)
  assert.equal(cf.gate('dns').locked, false)
  cf.hydrate(saved)
  await nextTick()
  assert.equal(calls.length, 0)
  assert.equal(cf.locked.value, false)
  assert.equal(cf.report.value.checkedAt, cache.checkedAt)
  assert.equal(cf.gate('waf').locked, true)
  assert.equal(cf.gate('workers_routes').locked, false)
  await cf.gate('waf').onLockAction()
  assert.equal(cf.wizard.value, 'waf')
  await cf.checkToken()
  assert.deepEqual(calls, [{ action: 'cf_token_check', persist: true }])
  form.cloudflare_token = 'demo_token_placeholder'
  assert.equal(cf.locked.value, true)
  form.cloudflare_token = mask
  assert.equal(cf.locked.value, false)
  form.cloudflare_token = 'demo_token_placeholder'
  response.cf_token_check_cache = { ...cache, accountId: '' }
  await cf.checkToken()
  assert.equal(calls[1].cloudflare_token, 'demo_token_placeholder')
  assert.equal(cf.locked.value, true)
  assert.equal(cf.selection.value, true)
  assert.equal(form.cloudflare_token, mask)
  response.cf_token_check_cache = cache
  await cf.checkToken(options.accountId)
  assert.deepEqual(calls[2], { action: 'cf_token_check', persist: true, cloudflare_account_id: options.accountId })
  assert.equal(cf.locked.value, false)
  response = { success: true, persisted: false, tokenInvalid: true }
  await cf.checkToken()
  assert.equal(cf.locked.value, true)
  assert.equal(cf.report.value, null)
  cf.hydrate(saved)
  assert.equal(cf.locked.value, true, '已判定失效的令牌不可因重新加载旧缓存解锁')
  assert.equal(calls.length, 4)
  response = { success: true, persisted: true, cloudflare_token_masked: mask, cf_token_check_cache: cache }
  await cf.checkToken()
  assert.equal(cf.locked.value, false)
  cf.hydrate({ ...saved, cloudflare_account_id: '', cf_token_check_cache: { ...cache, accountId: '', discoveredAccounts: [] } })
  assert.equal(cf.manual.value, true)
  const pending = cf.checkToken()
  form.cloudflare_token = ''
  await pending
  assert.equal(cf.report.value, null)
})

test('顶栏即时开关只交单字段，Turnstile 先检查共享域，取消不写入，删除失败再确认本地清空', async t => {
  const { effectScope, reactive, ref } = await import('vue')
  const { useCloudflareActions } = await import('../src/frontend/components/admin/useCloudflareActions.js')
  const scope = effectScope()
  t.after(() => scope.stop())
  const form = reactive({ cf_dns_enabled: false, turnstile_enabled: false, turnstile_login_enabled: false })
  const calls = [], dialogs = []
  const locked = ref(true), saving = ref(false)
  const matrix = ref({ gates: gates(report()) })
  let approve = false
  const confirmDialog = ref({ confirm(...args) { dialogs.push(args); return approve } })
  const baseline = ref({ visitor_only_hosts: 'status.example.com' })
  const actions = scope.run(() => useCloudflareActions({ form, locked, saving, matrix, baseline, confirmDialog, apiIndex: 0 }))
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const req = JSON.parse(init.body)
    calls.push(req)
    switch (req.action) {
      case 'save_settings': return Response.json({ success: true })
      case 'turnstile_auto_setup': return Response.json({
        success: true, persisted: true, sitekey: 'demo', secretMasked: 'demo••••lder', scope: req.scope,
        domains: ['status.example.com']
      })
      case 'turnstile_inspect_widget': return Response.json({
        success: true, remoteChecked: true, sitekey: 'demo', domains: ['status.example.com', 'blog.example.com'],
        otherDomains: ['blog.example.com']
      })
      case 'turnstile_disable_and_delete': return req.forceLocalOnly ? Response.json({ success: true })
        : Response.json({ success: false, remoteDeleteFailed: true, canForceLocalOnly: true })
      default: throw new Error(req.action)
    }
  })
  await actions.setDns('cf_dns_enabled', true)
  locked.value = false
  matrix.value.gates = gates(report(['dns']))
  await actions.setDns('cf_dns_enabled', true)
  assert.equal(calls.length, 0)
  matrix.value.gates = gates(report())
  await actions.setDns('cf_dns_enabled', true)
  assert.deepEqual(calls[0], { action: 'save_settings', settings: { cf_dns_enabled: 'true' } })
  assert.equal(form.cf_dns_enabled, true)
  await actions.toggleTurnstile(true)
  assert.deepEqual(calls[1], {
    action: 'turnstile_auto_setup', mode: 'managed', persist: true, scope: 'login', includeVisitorHosts: true
  })
  assert.equal(form.turnstile_secret_key, 'demo••••lder')
  assert.equal(actions.turnstileOn.value, true)
  await actions.changeScope('global')
  assert.equal(form.turnstile_enabled, true)
  await actions.toggleTurnstile(false)
  assert.equal(calls.at(-1).action, 'turnstile_inspect_widget')
  assert.match(dialogs[0][1], /demo\nstatus\.example\.com/)
  assert.equal(dialogs[0][3], 'DELETE')
  assert.match(dialogs[0][4], /blog\.example\.com/)
  assert.equal(actions.turnstileOn.value, true)
  approve = true
  await actions.toggleTurnstile(false)
  assert.deepEqual(calls.slice(-2).map(item => item.forceLocalOnly), [false, true])
  assert.equal(dialogs.length, 3)
  assert.equal(form.turnstile_secret_key, '')
  assert.equal(actions.turnstileOn.value, false)
  assert.equal(saving.value, false)
})

test('探针预览防抖并丢弃旧响应，复制仅揭示一次，组件始终保留脱敏值', async t => {
  const { effectScope, ref } = await import('vue')
  const { useAgentCommand } = await import('../src/frontend/components/admin/useAgentCommand.js')
  const scope = effectScope()
  const calls = [], writes = []
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: {
    writeText: async value => writes.push(value)
  } } })
  t.after(() => {
    scope.stop()
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator)
    else delete globalThis.navigator
  })
  const first = Promise.withResolvers()
  const started = Promise.withResolvers()
  const masked = 'demo••••lder'
  const os = ref('linux')
  const blocked = ref('')
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const req = JSON.parse(init.body)
    calls.push(req)
    if (calls.length === 1) {
      started.resolve()
      await first.promise
    }
    return Response.json({
      success: true, masked: !req.reveal, command: req.os + ' ' + (req.reveal ? 'demo_token_placeholder' : masked)
    })
  })
  const cmd = scope.run(() => useAgentCommand({ apiIndex: 0 }, () => ({ os: os.value }), blocked))
  await started.promise
  os.value = 'docker'
  os.value = 'windows'
  await new Promise(resolve => setTimeout(resolve, 250))
  first.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.map(item => [item.os, item.reveal]), [['linux', false], ['windows', false]])
  assert.equal(cmd.preview.value, 'windows ' + masked)
  await Promise.all([cmd.copyCmd(), cmd.copyCmd()])
  assert.deepEqual(writes, ['windows demo_token_placeholder'])
  assert.deepEqual(calls.map(item => item.reveal), [false, false, true])
  assert.ok(calls.every(item => item.action === 'get_agent_install_command'))
  assert.equal(cmd.preview.value, 'windows ' + masked)
  const oldItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')
  t.after(() => {
    if (oldItem) Object.defineProperty(globalThis, 'ClipboardItem', oldItem)
    else delete globalThis.ClipboardItem
  })
  globalThis.ClipboardItem = class {
    constructor(parts) { this.text = parts['text/plain'] }
  }
  let startedWrite = false
  navigator.clipboard.write = async ([item]) => {
    startedWrite = true
    writes.push(await (await item.text).text())
  }
  const copying = cmd.copyCmd()
  assert.equal(startedWrite, true)
  await copying
  assert.equal(writes.at(-1), 'windows demo_token_placeholder')
  assert.equal(calls.length, 4)
  blocked.value = 'invalid'
  await cmd.copyCmd()
  assert.equal(calls.length, 4)
  assert.equal(cmd.preview.value, '')
})
