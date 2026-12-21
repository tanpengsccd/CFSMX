import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCloudflareTokenTemplateUrl } from '../src/frontend/utils/adminApi.js'
import { features, permissions, permissionMatrix, upgradeFeatures, hasSplitCredentials, unifyCredentials } from '../src/frontend/components/admin/cloudflare.js'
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
  assert.deepEqual(template(), Object.values(permissions))
  assert.deepEqual(template({}), Object.values(permissions))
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

test('每项权限单独控制折叠头，未检测默认锁门，已有密钥仅允许手动配置', () => {
  const affected = { zones: ['dns','waf'], dns: ['dns','workers_routes'], analytics: ['analytics'],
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
    assert.equal(g.locked, false)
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

test('体检使用草稿和面板域名，省略掩码，配置变更后丢弃迟到响应', async t => {
  const { effectScope, ref, reactive, nextTick } = await import('vue')
  const { useCloudflarePermissions } = await import('../src/frontend/components/admin/useCloudflarePermissions.js')
  const form = reactive({ cloudflare_token: tokenMask, cloudflare_account_id: options.accountId, cf_dns_zone_id: '' })
  const security = reactive({ cf_waf_panel_hosts: 'panel.example.com', agent_report_host: '' })
  const scope = effectScope()
  t.after(() => scope.stop())
  const loading = ref(true)
  const active = ref(true)
  const calls = []
  let finish
  const ready = new Promise(resolve => { finish = resolve })
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body))
    if (calls.length === 1) await ready
    return Response.json(report())
  })
  const cf = scope.run(() => useCloudflarePermissions(form, security, ref(false), active, loading, 0))
  loading.value = false
  await nextTick()
  assert.deepEqual(calls, [{ action: 'cf_token_check', cloudflare_account_id: options.accountId,
    cf_dns_zone_id: '', cf_waf_panel_hosts: 'panel.example.com' }])
  form.cloudflare_token = 'demo_token_placeholder'
  finish()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cf.stale.value, true)
  assert.equal(cf.report.value, null)
  assert.equal(cf.gate('dns').locked, true)
  await cf.checkToken()
  assert.equal(calls[1].cloudflare_token, form.cloudflare_token)
  assert.equal(cf.gate('dns').locked, false)
  for (const [source, field] of [[form, 'cloudflare_account_id'], [form, 'cf_dns_zone_id'], [security, 'cf_waf_panel_hosts']]) {
    source[field] = 'demo'
    assert.equal(cf.report.value, null)
    assert.equal(cf.gate('waf').locked, true)
    await cf.checkToken()
  }

  // Passive diagnosis: when backend detects cfat_ account token, step 2 Turnstile gate prompts switching to User Token
  form.cloudflare_account_id = options.accountId
  const accountReport = {
    ...report(['turnstile']),
    tokenKind: 'account'
  }
  accountReport.capabilities.turnstile.unsupportedByAccountToken = true
  cf.report.value = accountReport
  const tsGate = cf.gate('turnstile')
  assert.equal(tsGate.locked, true)
  assert.match(tsGate.lockReason, /账号级 Token 不支持 Turnstile|Account Token does not support Turnstile/)
  assert.match(tsGate.lockActionLabel, /用户级 Token|User Token/)
  await tsGate.onLockAction()
  assert.equal(cf.wizard.value, 'turnstile')
})
