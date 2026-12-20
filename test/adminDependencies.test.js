import assert from 'node:assert/strict'
import test from 'node:test'
import { channelReady, requiresChatId, hasExternalResource, validThrottle } from '../src/frontend/components/admin/dependencies.js'

test('Webhook 独占投递，缺少 URL 时不回退内置通道', () => {
  const form = { tg_bot_token: 'demo_token_placeholder', tg_chat_id: 'demo', notification_webhook_url: '' }
  assert.ok(channelReady(form, true))
  assert.ok(!channelReady(form, false))
  form.notification_webhook_enabled = true
  assert.ok(!channelReady(form, true))
  form.notification_webhook_url = 'https://example.com'
  assert.ok(channelReady(form, false))
})

test('内置渠道按后端协议判定目标 ID', () => {
  for (const token of ['smtp://example.com', 'bark:demo', 'server:demo', 'sctp-demo', 'scx-demo',
    ...[['open','feishu','cn'], ['oapi','dingtalk','com'], ['api','dingtalk','com'], ['api','day','app'],
      ['qyapi','weixin','qq','com'], ['sctapi','ftqq','com']].map(parts => 'https://' + parts.join('.') + '/')]) {
    assert.equal(requiresChatId(token), false)
    assert.equal(channelReady({ tg_bot_token: token, tg_chat_id: '' }, true), true)
  }
  for (const token of ['demo_token_placeholder', 'onebot:https://example.com']) {
    assert.equal(channelReady({ tg_bot_token: token, tg_chat_id: '' }, true), false)
  }
})

test('外链提示识别背景、图标与脚本内的 HTTPS 资源', () => {
  for (const field of ['custom_bg', 'custom_bg_mobile', 'favicon', 'custom_script']) {
    assert.ok(hasExternalResource({ [field]: 'https://example.com/a' }))
    assert.ok(!hasExternalResource({ [field]: '/a' }))
  }
})

test('批量限速仅允许后端范围内的正整数', () => {
  for (const value of [1, '10000000', '10']) assert.ok(validThrottle(value))
  for (const value of ['', 0, -1, 0.6, 'abc', 10000001]) assert.ok(!validThrottle(value))
})

test('批量更新只发送勾选字段，限速与动作成对提交', async () => {
  const { batchPatch } = await import('../src/frontend/components/admin/dependencies.js')
  const values = { is_hidden: false, tags: 'demo', traffic_overage_action: 'throttle', traffic_throttle_kbps: '1250' }
  assert.deepEqual(batchPatch({ tags: false, is_hidden: true }, values), { is_hidden: 0 })
  const enabled = { traffic_overage_action: true }
  assert.deepEqual(batchPatch(enabled, values), { traffic_overage_action: 'throttle', traffic_throttle_kbps: 1250 })
  assert.throws(() => batchPatch(enabled, { ...values, traffic_throttle_kbps: '' }), RangeError)
  assert.deepEqual(batchPatch(enabled, { ...values, traffic_overage_action: 'none' }),
    { traffic_overage_action: 'none', traffic_throttle_kbps: null })
})

test('节点同步依赖全局 DDNS、主 Token 和实际地址，双栈允许只上报一族', async () => {
  const { ddnsIssue, matchesDdnsAddress, adminSettingUrl } = await import('../src/frontend/utils/adminApi.js')
  const saved = { cf_dns_enabled: 'true', cloudflare_token: 'demo_token_placeholder' }
  assert.equal(ddnsIssue(saved), '')
  assert.equal(ddnsIssue({ ...saved, cf_dns_enabled: false }), 'globalDdnsOff')
  assert.equal(ddnsIssue({ ...saved, cloudflare_token: '' }), 'globalTokenOff')
  assert.equal(ddnsIssue({ ...saved, cf_dns_reuse_cf_token: 'false' }), 'globalSplit')
  assert.equal(matchesDdnsAddress({ ip_v4: '1', ip_v6: true }), false)
  const server = { ddns: { current_ipv4: '192.0.2.8' } }
  assert.equal(matchesDdnsAddress(server), true)
  assert.equal(matchesDdnsAddress(server, { aaaa: true }), false)
  assert.equal(matchesDdnsAddress({ ip_v6_address: '2001:db8::10' }, { aaaa: true }), true)
  assert.match(adminSettingUrl(0, 'display', 'display_switches'), /tab=settings&section=display&focus=display_switches/)
})
