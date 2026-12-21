import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { createServer } from 'vite'
import { h, nextTick, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { adminTabs, settingsSections } from '../src/frontend/components/admin/navigation.js'
import { settingsCatalog } from '../src/frontend/components/admin/settingsCatalog.js'
import { changedSettings, isPanelHost, reportLock, securityForm, tokenMask } from '../src/frontend/components/admin/securitySettings.js'
import { areAdminRouteQueriesEqual, buildAdminRouteQuery, parseDdnsDomains, resolveAdminTab } from '../src/frontend/utils/adminApi.js'
import { jumpToSetting, settingErrorTarget, useSettingFocus } from '../src/frontend/components/admin/settingFocus.js'
import { useAdminSession } from '../src/frontend/composables/useAdminSession.js'
import { zh, en } from '../src/frontend/components/admin/i18n.js'
import settingsZh from '../src/frontend/components/admin/locales/zh.js'
import settingsEn from '../src/frontend/components/admin/locales/en.js'

const read = file => readFileSync(new URL('../src/frontend/' + file, import.meta.url), 'utf8')
const component = name => read('components/admin/' + name + '.vue')
let server
async function render(name, props, slots) {
  server ??= await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom'
  })
  const { default: view } = await server.ssrLoadModule('/src/frontend/components/admin/' + name + '.vue')
  return renderToString(h(view, props, slots))
}
after(async () => server?.close())

test('后台一级菜单、设置分组、命令索引和 URL 白名单一致', () => {
  assert.deepEqual(Object.keys(adminTabs), ['servers', 'settings', 'account', 'apiMcp', 'database', 'themeStore'])
  assert.deepEqual(Object.keys(settingsSections), ['display', 'notifications', 'cloudflare', 'security', 'ping'])
  for (const tab of Object.keys(adminTabs)) {
    assert.equal(resolveAdminTab(tab), tab)
    assert.ok(settingsCatalog.some(entry => entry.tab === tab && entry.badgeType === 'page'))
  }
  for (const section of Object.keys(settingsSections)) {
    const query = { tab: 'settings', section }
    assert.ok(areAdminRouteQueriesEqual(query, buildAdminRouteQuery({}, query)))
    assert.ok(settingsCatalog.some(entry => entry.section === section && entry.badgeType === 'page'))
  }
  const previous = { tab: 'settings', section: 'security', apiIndex: '2' }
  const account = buildAdminRouteQuery(previous, { tab: 'account', apiIndex: 2 })
  assert.deepEqual(account, { tab: 'account', apiIndex: '2' })
  assert.deepEqual(buildAdminRouteQuery(account, account), account)
  assert.deepEqual(buildAdminRouteQuery(account, previous), previous)
  assert.equal(resolveAdminTab('api_tokens'), 'apiMcp')
  assert.equal(resolveAdminTab('__proto__'), null)
})

test('访客操作与后台搜索互斥，折叠侧栏和面包屑共享菜单', () => {
  const header = read('components/AppHeader.vue')
  const sidebar = component('AdminSidebar')
  const admin = header.slice(header.indexOf('<template>'), header.indexOf('<template v-else>'))
  assert.match(admin, /<AdminBreadcrumb v-if="showAdminChrome"/)
  assert.match(admin, /@click="openSettingsPalette"/)
  assert.doesNotMatch(admin, /toggleVisitorPreview|PerformancePopover|toggleLanguage|cycleThemeMode|ThemeOptionsModal|logout/)
  for (const entry of ['toggleVisitorPreview', 'PerformancePopover', 'toggleLanguage', 'cycleThemeMode', 'ThemeOptionsModal', 'logout']) {
    assert.ok(sidebar.includes(entry), entry)
  }
  assert.match(sidebar, /<Teleport[^>]+flyout/)
  assert.match(component('AdminBreadcrumb'), /aria-current="page"/)
  assert.match(component('AdminBreadcrumb'), /adminTabs, settingsSections/)
  assert.match(read('views/AdminConsole.vue'), /activeAdminTab === 'account'/)
})

test('全部折叠区都有唯一双语命令和正确的路由归属', () => {
  assert.deepEqual(Object.keys(settingsZh).sort(), Object.keys(settingsEn).sort())
  const entries = new Map(settingsCatalog.map(item => [item.id, item]))
  assert.equal(entries.size, settingsCatalog.length)
  for (const item of entries.values()) {
    assert.ok(item.titleZh && item.titleEn && item.keywords && item.pathZh && item.pathEn)
  }
  for (const [name, section] of Object.entries({
    AdminAccountView: 'account', SecurityCenter: 'security', SurgeShield: 'security',
    EdgeProtection: 'cloudflare', ResourceAlertRules: 'notifications', AdminSettingsView: ''
  })) {
    const source = component(name)
    for (const [, id] of source.matchAll(/<CollapsibleSection id="([^"]+)"/g)) {
      const item = entries.get(id)
      assert.ok(item, id)
      if (section) assert.equal(item.section || item.tab, section, id)
    }
    for (const [, key] of source.matchAll(/<FieldHelpTip :text="t\('([A-Za-z]+)'\)"/g)) {
      assert.ok(zh[key] && en[key], key)
    }
  }
  assert.equal(entries.get('cf_dns_notify').section, 'cloudflare')
  assert.equal(entries.get('sec_turnstile').section, 'cloudflare')
  assert.equal(entries.get('sec_credentials').tab, 'account')
  assert.equal(entries.get('ua').section, 'security')
  assert.doesNotMatch(component('SecurityCenter'), /<EdgeProtection|passkey_list|jwt_secret/)
})

test('折叠区默认关闭，可指定默认或受控展开，保留可定位 DOM', async () => {
  for (const [props, open] of [[{}, false], [{ defaultOpen: true }, true], [{ open: true }, true], [{ defaultOpen: true, open: false }, false]]) {
    const html = await render('CollapsibleSection', { id: 'demo', title: 'Demo', ...props }, { default: () => h('input') })
    assert.ok(html.includes('aria-expanded="' + open + '"'))
    assert.match(html, /aria-controls="body-demo"/)
    assert.match(html, /id="body-demo"/)
    assert.ok(html.includes('data-open="' + open + '"'))
    assert.equal(html.includes(' inert'), !open)
    assert.match(html, /cf-collapse-grid.*cf-collapse-inner/s)
    assert.match(html, /<input/)
  }
})

test('命令与解锁跳转等到设置就绪，再展开、聚焦、滚动并高亮', async t => {
  const events = []
  const el = {
    dispatchEvent(e) { assert.ok(e.bubbles); events.push(e.type) },
    matches: selector => selector.includes('input'),
    isConnected: true,
    focus() { events.push('focus') },
    scrollIntoView(options) { events.push(options.block) },
    classList: { add(cls) { events.push(cls) }, remove() {} }
  }
  t.mock.method(globalThis, 'setTimeout', () => 1)
  for (const [key, value] of Object.entries({
    document: { querySelector: selector => selector.includes('agent_report_host') && el },
    CSS: { escape: value => value },
    matchMedia: () => ({ matches: true })
  })) {
    globalThis[key] = value
    t.after(() => { delete globalThis[key] })
  }
  const loading = ref(true)
  useSettingFocus(loading)
  jumpToSetting('agent_report_host', 'security')
  await nextTick()
  assert.deepEqual(events, [])
  assert.equal(useAdminSession().activeSettingsSection.value, 'security')
  loading.value = false
  await nextTick()
  await nextTick()
  await nextTick()
  assert.deepEqual(events, ['reveal-setting', 'focus', 'center', 'setting-highlight'])
})

test('锁定控件同时使用 fieldset disabled 和 inert，解锁入口独立可操作', async () => {
  for (const locked of [false, true]) {
    const html = await render('LockedControlGuard', { locked, reason: 'Missing', actionLabel: 'Resolve', action: () => {} }, { default: () => h('input') })
    assert.equal(/<fieldset[^>]*disabled[^>]*inert/.test(html), locked)
    assert.equal(html.includes('aria-label="Missing"'), locked)
    assert.equal(html.includes('Resolve'), locked)
    if (locked) assert.ok(html.indexOf('Resolve') > html.indexOf('</fieldset>'))
  }
})

test('保存校验失败时两种接口能定位到同一配置区', () => {
  for (const [error, code, target] of [
    ['invalidAppPassword', 'invalid_app_password', ['app_password', '', 'account']],
    ['invalidUserAgent', 'invalid_user_agent', ['ua', 'security']],
    ['invalidPingNodeFormat', 'invalid_ping_node', ['ping_nodes', 'ping']],
    ['turnstileSecretKeyRequired', 'turnstile_secret_key_required', ['turnstile_secret_key', 'cloudflare']],
    ['notificationWebhookUrlRequired', 'webhook_url_required', ['notif_channels', 'notifications']]
  ]) {
    assert.deepEqual(settingErrorTarget({ code: 400, error }), target)
    assert.deepEqual(settingErrorTarget({ code }), target)
  }
  assert.equal(settingErrorTarget({ code: 503 }), null)
})

test('上报域与路径依赖逐项拦截', () => {
  for (const key of ['agent_report_host_only', 'agent_report_host_block_web', 'agent_allow_legacy_update']) {
    const field = key === 'agent_allow_legacy_update' ? 'agent_report_path' : 'agent_report_host'
    assert.equal(reportLock(key, securityForm({})), field)
    assert.equal(reportLock(key, securityForm({ [field]: 'configured' })), '')
  }
})

test('面板域名多分隔符去重并序列化，局部保存不回传掩码或其他配置', () => {
  const hosts = parseDdnsDomains('A.example.com., a.example.com；B.example.com，c.example.com\nC.example.com')
  assert.deepEqual(hosts, ['a.example.com', 'b.example.com', 'c.example.com'])
  assert.ok(hosts.every(isPanelHost))
  for (const value of ['*.example.com', 'example.com:443', 'https://example.com', '192.0.2.1']) assert.equal(isPanelHost(value), false)
  const base = { ...securityForm({ cf_waf_token: tokenMask }), wss_report_hours: [1, 2], username: 'demo' }
  const patch = { ...base, cf_waf_panel_hosts: hosts.join(','), jwt_secret: tokenMask, password: tokenMask }
  assert.deepEqual(changedSettings(base, patch, 'example.com'), { cf_waf_panel_hosts: 'a.example.com,b.example.com,c.example.com' })
  assert.deepEqual(changedSettings(base, { ...base, wss_report_hours: [] }, 'example.com'), { wss_report_hours: [] })
  assert.throws(() => changedSettings(base, { surge_shield_req_10s: '10' }, 'example.com'), { field: 'surge_shield_req_10s' })
  assert.match(component('DdnsDomainTagInput'), /e.isComposing/)
})

test('保存刷新不卸载已展开折叠区，宽屏吸底保存栏满宽且移动面包屑垂直居中', () => {
  const settingsView = component('AdminSettingsView')
  assert.match(settingsView, /v-if="loading && !baseline"/)
  assert.match(settingsView, /:inert="saving \|\| loading"/)
  assert.match(settingsView, /hover:bg-emerald-800/)
  assert.match(read('views/AdminConsole.vue'), /'max-w-\[1200px\] px-4 py-5': !\['settings', 'account'\]\.includes\(activeAdminTab\)/)
  const breadcrumb = component('AdminBreadcrumb')
  assert.match(breadcrumb, /class="inline-flex min-w-0 items-center" aria-current="page"/)
})

test('锁门压过默认展开和受控展开，补权按钮不嵌套，原因始终可见', async () => {
  const html = await render('CollapsibleSection', {
    id: 'demo', title: 'Demo', locked: true, open: true, defaultOpen: true,
    depChips: [{ label: 'Zone WAF', ok: false }], lockReason: 'Denied', lockActionLabel: 'Upgrade'
  })
  assert.match(html, /aria-disabled="true"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /Zone WAF.*Denied.*<\/button>.*<button.*Upgrade/s)
  assert.match(html, /inert/)
})

test('通知与资源告警共用折叠门禁，浏览器超时独立于 WSS 时段', () => {
  const source = component('AdminSettingsView')
  assert.match(source, /<NotificationChannelsEditor v-model="form.notification_channels"/)
  assert.match(source, /id="alert_policy" v-bind="channelGate"/)
  assert.match(source, /<ResourceAlertRules[^>]+:gate="channelGate"/)
  assert.match(source, /:locked="!form.wss_report_enabled".*form.wss_report_hours.*<\/LockedControlGuard>.*frontend_ws_timeout_minutes/s)
  assert.doesNotMatch(source, /:disabled="!form.wss_report_enabled"/)
  for (const condition of ['!hasCfToken', '!hasTurnstileKeys',
    '!hasConfiguredNotificationChannel', 'hasConfiguredNotificationChannel && !expireReminderEnabled']) {
    assert.ok(source.includes(':locked="' + condition + '"'), condition)
  }
})

test('永久静态模式仅快照周期可编辑，临时覆盖锁定', async () => {
  const html = await render('SurgeShield', { form: securityForm({ surge_shield_mode: 'always_static' }), isPublic: false })
  const fields = [...html.matchAll(/<fieldset([^>]*)>(.*?)<\/fieldset>/gs)]
  assert.equal(fields.length, 3)
  assert.match(fields[0][1], /disabled/)
  assert.match(fields[1][1], /disabled/)
  assert.equal(fields[1][2].match(/<input/g).length, 4)
  assert.doesNotMatch(fields[2][1], /disabled/)
  assert.match(fields[2][2], /surge_shield_snapshot_ttl_sec/)
})

test('主题地址不合法时保留草稿，重置只能显式触发，清空历史需要输入确认词', () => {
  const themes = component('AdminThemeStoreView')
  assert.match(themes, /:locked="!currentThemeUrl"/)
  assert.match(themes, /if \(!reset && !themeUrl\) return/)
  assert.match(themes, /invalidVisitor.*role="alert"/)
  assert.match(themes, /saveVisitorTheme\('', true\)/)
  assert.doesNotMatch(themes, /saveVisitorTheme\(normalizeGithubTreeUrl/)
  const db = component('AdminDatabaseView')
  assert.doesNotMatch(db, /window.confirm/)
  assert.match(db, /<DangerConfirmModal/)
  assert.match(db, /await confirmDialog.value.confirm\(.*'CLEAR'\)/)
})

test('渠道选择器展示全部 11 种离线图标，草稿字段保持单列', async () => {
  const { NOTIFICATION_CHANNEL_TYPES, normalizeNotificationChannel } = await import('../src/shared/notificationChannels.js')
  const modelValue = NOTIFICATION_CHANNEL_TYPES.map((type, i) => normalizeNotificationChannel({ type, enabled: false }, i))
  const html = await render('NotificationChannelsEditor', { modelValue })
  assert.equal(html.match(/<article/g).length, 11)
  assert.equal(html.match(/class="cf-collapse-grid"/g).length, 12)
  assert.doesNotMatch(html, /demo_token_placeholder|Webhook URL 或 SMTP/)
  for (const ch of modelValue) {
    for (const prefix of ['channel_', 'guide_', 'summary_']) assert.ok(en[prefix + ch.type] && zh[prefix + ch.type])
    for (const key in ch.config) assert.ok(html.includes(ch.id + '-' + key + '-label'))
  }
  assert.doesNotMatch(component('NotificationChannelFields'), /grid-cols-[2-9]/)
  const webhookHtml = await render('NotificationChannelFields', {
    channel: normalizeNotificationChannel({ id: 'ch_wh_1', type: 'webhook', enabled: false })
  })
  assert.equal((webhookHtml.match(/aria-label="[^"]*帮助|aria-label="[^"]*help/gi) || []).length <= 3, true)
  assert.match(component('NotificationChannelFields'), /channel\.type === 'webhook' && key === 'body'/)
})

test('内嵌向导仅保留用户级外链，三栏清单对 Turnstile 与 Edge WAF 标出核对提示并支持减弱动效', async () => {
  const html = await render('TokenWizard', { target: 'turnstile', report: { missingKeys: ['dns:edit'] } })
  assert.equal(html.match(/<a /g).length, 1)
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/profile\/api-tokens\?permissionGroupKeys=.*&amp;accountId=%2A&amp;zoneId=all&amp;name=CFSMX"/)
  assert.doesNotMatch(html, /role="radiogroup"/)
  assert.doesNotMatch(html, /to=\/:account\/api-tokens/)
  assert.equal(html.match(/<td /g).length, 9)
  assert.match(html, /Account<\/td>.*Turnstile.*Turnstile Sites.*<\/td>.*Edit.*data-manual-verify-badge/s)
  assert.equal((html.match(/data-manual-verify-badge/g) || []).length, 1)
  assert.match(html, /data-manual-verify-tip/)
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /cf-collapse-grid.*cf-collapse-inner/s)
  assert.equal(settingsZh.manualVerifyBadge, '请在 CF 页面核对/补勾')

  // Default all-6-features render marks exactly Turnstile & Edge WAF for manual verification
  const fullHtml = await render('TokenWizard', { target: '' })
  assert.equal(fullHtml.match(/<td /g).length, 18)
  assert.equal((fullHtml.match(/data-manual-verify-badge/g) || []).length, 2)
  assert.match(fullHtml, /Zone WAF<\/span>.*<\/td>.*Edit.*data-manual-verify-badge/s)

  const css = read('styles/main.css')
  assert.match(css, /grid-template-rows 240ms cubic-bezier\(0.23, 1, 0.32, 1\)/)
  assert.match(css, /prefers-reduced-motion: reduce[^}]*cf-chevron[^}]*transition: none/)
  assert.doesNotMatch(component('CollapsibleSection'), /scale\(/)
})
