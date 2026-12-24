import test from 'node:test'
import { restoreReport } from '../src/frontend/components/admin/useCloudflarePermissions.js'
import assert from 'node:assert/strict'
import { routePlan, templateKeys } from '../src/frontend/components/admin/cloudflare.js'
import { legacySecurity } from '../src/frontend/components/admin/navigation.js'
import { securityForm } from '../src/frontend/components/admin/securitySettings.js'
import { parseOverride } from '../src/frontend/components/admin/wafOverride.js'
import { estimateQuota } from '../src/shared/quotaEstimator.js'

test('三侧按草稿推导，无凭据也可规划，切换跟随隐藏静态与独立域', () => {
  const s = securityForm({ visitor_only_hosts: 'status.example.com', agent_report_host: 'agent.example.com' })
  assert.equal(s.agent_report_hosts, 'agent.example.com')
  Object.assign(s, { static_visitor_mode: 'static', cf_access_enabled: true, login: true })
  assert.equal(templateKeys({ features: routePlan(s).required }).length, 12)
  assert.equal(estimateQuota(s, 3, 2).workersRequests, 4320)
  assert.equal(estimateQuota(s, 3, 2).classA, 0)
  s.static_visitor_enabled = 'true'
  assert.ok(estimateQuota(s, 3, 2).classA > 0)
  s.visitor_host_mode = s.agent_host_mode = 'follow_admin'
  assert.equal(estimateQuota(s, 3, 2).classA, 0)
  assert.deepEqual(routePlan(s), {
    visitor: false,
    agent: false,
    r2: false,
    required: ['zones', 'analytics', 'waf', 'access', 'accessOrg', 'turnstile']
  })
})
test('旧安全链接可定位，其他分区保持原样', () => {
  assert.equal(legacySecurity('security#auto_discovery'), 'auto_discovery')
  assert.equal(legacySecurity('security', '#sec_report'), 'sec_report')
  assert.equal(legacySecurity('', '#security'), 'sec_report')
  assert.equal(legacySecurity('display'), '')
})
test('全量规则覆盖初检拒绝重复 ref、非法动作、控制字符与超长表达式', () => {
  const rule = { ref: 'demo', action: 'block', description: 'example', expression: 'true' }
  assert.deepEqual(parseOverride(JSON.stringify([rule])), [rule])
  for (const input of [
    [rule, rule],
    [],
    [{ ...rule, action: 'bad' }],
    [{ ...rule, expression: 'x\ny' }],
    [{ ...rule, expression: 'x'.repeat(4097) }]
  ])
    assert.equal(parseOverride(JSON.stringify(input)), undefined)
})

test('旧体检缓存中的 Access 合并拒绝只提示重查，不误报应用缺权', () => {
  const cache = { capabilities: { access: { status: 'denied' } }, missingKeys: ['access:edit', 'dns:edit'] }
  const report = restoreReport(cache)
  assert.equal(report.capabilities.access.status, 'unchecked')
  assert.deepEqual(report.missingKeys, ['dns:edit'])
  cache.capabilities.accessOrg = { status: 'ok' }
  assert.equal(restoreReport(cache).capabilities.access.status, 'denied')
})

test('恢复权限体检时保留跨区游客授权提示', () => {
  const missingVisitorZones = ['example.org']
  assert.deepEqual(restoreReport({ capabilities: {}, missingVisitorZones }).missingVisitorZones, missingVisitorZones)
})
