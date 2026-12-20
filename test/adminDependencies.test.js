import assert from 'node:assert/strict'
import test from 'node:test'
import { hasEnabledNotificationChannel, checkChannelDraft, hasExternalResource, validThrottle } from '../src/frontend/components/admin/dependencies.js'

import { NOTIFICATION_SECRET_MASK, resolveNotificationChannels } from '../src/shared/notificationChannels.js'
import { setupSteps } from '../src/frontend/utils/onboarding.js'
import { changedSettings } from '../src/frontend/components/admin/securitySettings.js'

test('并行渠道只需一个有效目标，独立校验 SMTP 端口和 Telegram 收件人', () => {
  const telegram = { type: 'telegram', enabled: true, config: { bot_token: NOTIFICATION_SECRET_MASK, chat_id: '' } }
  const webhook = { type: 'webhook', enabled: false, config: { url: 'https://example.com' } }
  const form = { notification_channels: [telegram, webhook] }
  assert.equal(hasEnabledNotificationChannel(form), false)
  webhook.enabled = true
  assert.equal(hasEnabledNotificationChannel(form), true)
  webhook.config.url = 'invalid'
  assert.equal(hasEnabledNotificationChannel(form), false)
  telegram.config.chat_id = 'room'
  assert.equal(hasEnabledNotificationChannel(form), true)
  assert.equal(checkChannelDraft({ type: 'smtp', config: { host: 'smtp.example.com', port: 25 } }).valid, false)
})

test('旧配置合成、掩码回填与局部保存不丢失草稿', () => {
  const channels = resolveNotificationChannels({ notification_webhook_enabled: true, notification_webhook_url: NOTIFICATION_SECRET_MASK })
  const before = { notification_channels: channels }
  const after = structuredClone(before)
  assert.equal(hasEnabledNotificationChannel(after), true)
  assert.deepEqual(changedSettings(before, after), {})
  const onboarding = () => setupSteps({ ...after, cloudflare_account_id: true, cloudflare_token: true }, [], false)
  assert.equal(onboarding().at(-1), true)
  after.notification_channels[0].config.headers = '{'
  assert.equal(onboarding().at(-1), false)
  assert.equal(hasEnabledNotificationChannel(after), false)
  after.notification_channels[0].enabled = false
  const patch = changedSettings(before, after)
  assert.equal(patch.notification_channels[0].config.url, NOTIFICATION_SECRET_MASK)
  assert.deepEqual(changedSettings(before, { notification_channels: [] }), { notification_channels: [] })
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
