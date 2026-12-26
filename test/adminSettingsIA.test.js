import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { after, test } from 'node:test'
import { createServer } from 'vite'
import { createSSRApp, h, nextTick, ref, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import { adminTabs, settingsSections, adminIcons } from '../src/frontend/components/admin/navigation.js'
import { settingsCatalog } from '../src/frontend/components/admin/settingsCatalog.js'
import { changedSettings, createSessionSecret, isPanelHost, reportLock, securityForm, shieldPresets, tokenMask } from '../src/frontend/components/admin/securitySettings.js'
import { areAdminRouteQueriesEqual, buildAdminRouteQuery, parseDdnsDomains, resolveAdminRoute, resolveAdminTab } from '../src/frontend/utils/adminApi.js'
import { jumpToSetting, settingErrorTarget, useSettingFocus } from '../src/frontend/components/admin/settingFocus.js'
import { useAdminSession } from '../src/frontend/composables/useAdminSession.js'
import { zh, en } from '../src/frontend/components/admin/i18n.js'
import settingsZh from '../src/frontend/components/admin/locales/zh.js'
import settingsEn from '../src/frontend/components/admin/locales/en.js'

import { batchPatch, setBatchFlag } from '../src/frontend/components/admin/dependencies.js'
import { normalizeSecuritySettings } from '../src/shared/securitySettings.js'

const read = file => readFileSync(new URL('../src/frontend/' + file, import.meta.url), 'utf8')
const component = name => read('components/admin/' + name + '.vue')
let server
async function loadView(name) {
  server ??= await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom'
  })
  const { default: view } = await server.ssrLoadModule('/src/frontend/components/admin/' + name + '.vue')
  return view
}
async function render(name, props, slots) {
  return renderToString(h(await loadView(name), props, slots))
}
after(async () => server?.close())

test('后台一级菜单、设置分组、命令索引和 URL 白名单一致', () => {
  assert.deepEqual(Object.keys(adminTabs), ['servers', 'settings', 'account', 'apiMcp', 'database', 'themeStore'])
  assert.deepEqual(Object.keys(settingsSections), ['display', 'notifications', 'cloudflare', 'ping'])
  for (const tab of Object.keys(adminTabs)) {
    assert.equal(resolveAdminTab(tab), tab)
    assert.ok(settingsCatalog.some(entry => entry.tab === tab && entry.badgeType === 'page'))
  }
  for (const section of Object.keys(settingsSections)) {
    const query = { tab: 'settings', section }
    assert.ok(areAdminRouteQueriesEqual(query, buildAdminRouteQuery({}, query)))
    assert.ok(settingsCatalog.some(entry => entry.section === section && entry.badgeType === 'page'))
  }
  const previous = { tab: 'settings', section: 'cloudflare', apiIndex: '2' }
  const account = buildAdminRouteQuery(previous, { tab: 'account', apiIndex: 2 })
  assert.deepEqual(account, { tab: 'account', apiIndex: '2' })
  assert.deepEqual(buildAdminRouteQuery(account, account), account)
  assert.deepEqual(buildAdminRouteQuery(account, previous), previous)
  assert.equal(resolveAdminTab('api_tokens'), 'apiMcp')
  assert.equal(resolveAdminTab('__proto__'), null)
})

test('历史导航与刷新使用相同的默认实例、页签与旧安全锚点', () => {
  assert.deepEqual(resolveAdminRoute({ query: {} }), { tab: 'servers', section: 'display', apiIndex: 0, legacy: '' })
  assert.equal(resolveAdminRoute({ query: { tab: 'settings', edit: 'demo' } }).tab, 'servers')
  assert.deepEqual(resolveAdminRoute({ query: { apiIndex: '1' }, hash: '#security' }),
    { tab: 'settings', section: 'cloudflare', apiIndex: 1, legacy: 'sec_report' })
})

test('访客操作与后台搜索互斥，折叠侧栏和面包屑共享菜单', () => {
  const header = read('components/AppHeader.vue')
  const sidebar = component('AdminSidebar')
  const admin = header.slice(header.indexOf('<template>'), header.indexOf('<template v-else>'))
  assert.match(admin, /<AdminBreadcrumb v-if="showAdminChrome"/)
  assert.match(admin, /@click="openSettingsPalette"/)
  assert.doesNotMatch(admin, /toggleVisitorPreview|PerformancePopover|toggleLanguage|cycleThemeMode|ThemeOptionsModal|logout/)
  for (const entry of ['toggleVisitorPreview', 'toggleLanguage', 'cycleThemeMode', 'logout']) {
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
    AdminAccountView: 'account', SecurityCenter: 'cloudflare', SurgeShield: 'cloudflare',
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
  assert.equal(entries.get('ua').section, 'cloudflare')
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
  assert.equal(useAdminSession().activeSettingsSection.value, 'cloudflare')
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
    assert.equal(html.includes('pr-7'), locked)
    if (locked) assert.ok(html.indexOf('Resolve') > html.indexOf('</fieldset>'))
  }
})

test('R2 已绑定时跟随管理侧 Host 和切回 Worker SSR 均提示先回退，保留原域名和模式', async t => {
  const view = await loadView('AdminSettingsView')
  const { useAdminSession } = await server.ssrLoadModule('/src/frontend/composables/useAdminSession.js')
  const { toastState } = useAdminSession()
  let state
  const app = createSSRApp({
    ...view,
    setup(props, ctx) {
      state = view.setup(props, ctx)
      return state
    }
  })
  app.use(createRouter({ history: createMemoryHistory(), routes: [] })).provide('appState', {})
  await renderToString(app)
  const lang = state.currentLang.value
  const toast = toastState.value
  t.after(() => {
    state.currentLang.value = lang
    toastState.value = toast
  })
  t.mock.method(globalThis, 'setTimeout', () => 0)
  state.applyPublicationMode(true)
  state.security.visitor_host_mode = 'dedicated'
  state.form.visitor_only_hosts = 'status.example.com'
  toastState.value = {}
  state.changeVisitorMode('static')
  assert.equal(toastState.value.message, undefined)
  for (const [code, locale] of Object.entries({ zh: settingsZh, en: settingsEn })) {
    state.currentLang.value = code
    for (const [change, value] of [[state.changeVisitor, 'follow_admin'], [state.changeVisitorMode, 'worker']]) {
      toastState.value = {}
      change(value)
      assert.equal(toastState.value.type, 'error')
      assert.equal(toastState.value.message, locale.svRollbackRequired)
      assert.ok(toastState.value.message.includes(code === 'zh' ? `「${locale.svRollback}」` : `“${locale.svRollback}”`))
      assert.match(toastState.value.message, code === 'zh' ? /R2.*解除绑定.*切换/ : /switching.*remove the R2 binding/)
      assert.notEqual(toastState.value.message, locale.svBinding)
      assert.equal(state.security.visitor_host_mode, 'dedicated')
      assert.equal(state.form.visitor_only_hosts, 'status.example.com')
      assert.equal(state.mode.value, 'static')
    }
  }
  state.applyPublicationMode(false)
  state.changeVisitorMode('static')
  state.changeVisitor('follow_admin')
  assert.equal(state.security.visitor_host_mode, 'follow_admin')
  assert.equal(state.mode.value, 'worker')
})

test('保存校验失败时两种接口能定位到同一配置区', () => {
  for (const [error, code, target] of [
    ['invalidAppPassword', 'invalid_app_password', ['app_password', '', 'account']],
    ['invalidUserAgent', 'invalid_user_agent', ['ua', 'cloudflare']],
    ['invalidPingNodeFormat', 'invalid_ping_node', ['ping_nodes', 'ping']],
    ['turnstileSecretKeyRequired', 'turnstile_secret_key_required', ['sec_turnstile', 'cloudflare']],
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
  assert.doesNotMatch(source, /wss_report_hours|long_history_points/)
  assert.match(source, /frontend_ws_timeout_minutes/)
  assert.doesNotMatch(source, /:disabled="!form.wss_report_enabled"/)
  for (const condition of ['locked', '!savedChannel',
    '!hasConfiguredNotificationChannel', 'hasConfiguredNotificationChannel && !expireReminderEnabled']) {
    assert.ok(source.includes(':locked="' + condition + '"'), condition)
  }
})

test('永久静态模式仅快照周期可编辑，临时覆盖锁定', async () => {
  const html = await render('SurgeShield', { form: securityForm({ surge_shield_mode: 'always_static' }), isPublic: false })
  const fields = [...html.matchAll(/<fieldset([^>]*)>(.*?)<\/fieldset>/gs)]
  assert.equal(fields.length, 1)
  assert.match(fields[0][1], /disabled/)
  assert.match(html, /30s.*45s.*60s/s)
  assert.doesNotMatch(html, /type="number"/)
  const auto = await render('SurgeShield', { form: securityForm({}), isPublic: true })
  assert.match(auto, /data-setting-id="surge_thresholds"/)
  assert.equal(auto.match(/role="radiogroup"/g).length, 2)
  assert.doesNotMatch(auto, /type="number"/)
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

test('内嵌向导仅保留用户级外链，12 项模板键含 challenge_widgets:edit 与 zone_waf:edit 且无误导性补勾徽标', async () => {
  const extractPerms = markup => {
    const rawHref = markup.match(/href="([^"]+)"/)?.[1]?.replace(/&amp;/g, '&') || ''
    return JSON.parse(new URL(rawHref).searchParams.get('permissionGroupKeys'))
  }
  const html = await render('TokenWizard', { target: 'turnstile', report: { missingKeys: ['dns:edit'] } })
  assert.equal(html.match(/<a /g).length, 1)
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/profile\/api-tokens\?permissionGroupKeys=.*&amp;accountId=%2A&amp;zoneId=all&amp;name=CFSMX"/)
  const targetedPerms = extractPerms(html)
  assert.ok(targetedPerms.some(p => p.key === 'challenge_widgets' && p.type === 'edit'))
  assert.equal(targetedPerms.some(p => p.key === 'turnstile'), false)
  assert.doesNotMatch(html, /role="radiogroup"/)
  assert.doesNotMatch(html, /to=\/:account\/api-tokens/)
  assert.equal(html.match(/<td /g).length, 36)
  assert.match(html, /Account<\/td>.*Turnstile Sites \(Turnstile\)<\/td>.*Edit<\/td>/s)
  assert.doesNotMatch(html, /data-manual-verify-badge|data-manual-verify-tip/)
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /cf-collapse-grid.*cf-collapse-inner/s)

  // Default all-6-features render prefills all 6 keys (including challenge_widgets:edit & zone_waf:edit) without manual-verify badges
  const fullHtml = await render('TokenWizard', { target: '' })
  const fullPerms = extractPerms(fullHtml)
  assert.ok(fullPerms.some(p => p.key === 'challenge_widgets' && p.type === 'edit'))
  assert.ok(fullPerms.some(p => p.key === 'zone_waf' && p.type === 'edit'))
  assert.equal(fullPerms.some(p => p.key === 'turnstile'), false)
  assert.equal(fullHtml.match(/<td /g).length, 36)
  assert.doesNotMatch(fullHtml, /data-manual-verify-badge|data-manual-verify-tip/)

  const css = read('styles/main.css')
  assert.match(css, /grid-template-rows 240ms cubic-bezier\(0.23, 1, 0.32, 1\)/)
  assert.match(css, /prefers-reduced-motion: reduce[^}]*cf-chevron[^}]*transition: none/)
  assert.doesNotMatch(component('CollapsibleSection'), /scale\(/)
})

test('强制退出须确认后随机轮换，仅提交 256 位密钥，成功后登出', () => {
  const secrets = new Set(Array.from({ length: 20 }, createSessionSecret))
  assert.equal(secrets.size, 20)
  for (const key of secrets) assert.match(key, /^[a-f0-9]{64}$/)
  const settings = component('AdminSettingsView')
  assert.doesNotMatch(component('AdminAccountView'), /form\.jwt_secret/)
  assert.match(settings, /confirm\(t\('forceLogout'\).*'LOGOUT'[\s\S]*saveChangedSettings\(\{ jwt_secret: createSessionSecret\(\) \}, site\)[\s\S]*onAdminLogout\(\)/)
  assert.doesNotMatch(settings, /v-model="form.csp_admin_frame_ancestors"/)
  assert.match(settings, /if \(customCode\) settings.csp_admin_frame_ancestors = ''/)
})

test('三态批量只提交显式选择，关闭传 0，恢复不变剔除键', () => {
  for (const key of ['auto_update', 'auto_renewal', 'is_hidden']) {
    const enabled = {}, values = {}
    for (const choice of ['keep', true, false, 'keep']) {
      setBatchFlag(enabled, values, key, choice)
      assert.deepEqual(batchPatch(enabled, values), choice === 'keep' ? {} : { [key]: Number(choice) })
    }
  }
  assert.doesNotMatch(component('BatchEditModal'), /v-model="enabled\.(auto_update|auto_renewal|is_hidden)"/)
})

test('防护三档采用后端范围，标准档沿用五项原始默认值，保留旧自定义设置', () => {
  const fields = Object.keys(securityForm({})).filter(key => key.startsWith('surge_shield_') && !key.endsWith('_mode'))
  assert.deepEqual(shieldPresets.standard, fields.map(key => securityForm({})[key]))
  assert.equal(Object.keys(shieldPresets).length, 3)
  for (const values of Object.values(shieldPresets)) {
    const patch = Object.fromEntries(fields.map((key, i) => [key, values[i]]))
    assert.deepEqual(normalizeSecuritySettings(patch), patch)
  }
  const custom = securityForm({ surge_shield_req_10s: 101, cf_waf_rate_limit_10s: 77 })
  assert.deepEqual(changedSettings(custom, securityForm(custom), 'example.com'), {})
  const edge = component('AdminSettingsView') + component('RulesSummaryPanel')
  assert.match(edge, /'30'.*'60'.*'120'/)
  assert.match(edge, /id="waf_manual"/)
  const surge = component('SurgeShield')
  assert.doesNotMatch(surge, /\[15, 30, 60\]/)
  assert.match(surge, /<div class="grid grid-cols-2 [^"]*">\s*<button[^>]*override\(30\)/)
  const settings = component('AdminSettingsView')
  assert.match(settings, /data-setting-id="notif_rules"[\s\S]*?items-end/)
  assert.match(settings, /hasExternalTheme && form\.theme_options !== '\{\}'/)
})

test('默认用户令牌、低频高级项和单层管理入口', async () => {
  const wizard = await render('TokenWizard', { target: null })
  assert.match(wizard, /<a .*permissionGroupKeys=.*aria-expanded="false".*inert/s)
  assert.equal(wizard.match(/<td /g).length, 36)
  const dashboard = read('views/Dashboard.vue')
  assert.doesNotMatch(dashboard, /AutoDiscoveryModal|refreshCacheBtn|viewMode = null|toggleColumnPin|@filter=/)
  assert.match(dashboard, /offlineLast: !canReorder.value/)
  assert.match(component('AddServerModal'), /<AutoDiscoveryPanel/)
  assert.match(component('AutoDiscoveryPanel'), /'cloudflare', 'auto_discovery'/)
  assert.match(component('AdminSettingsView'), /=== 'cloudflare'">.*id="visitor_only_hosts".*<SecurityCenter.*id="auto_discovery"/s)
  assert.match(component('AdminThemeStoreView'), /themeVisitorTitle.*<CollapsibleSection id="advanced_admin_theme"/s)
  for (const [name, ids] of Object.entries({
    EditServerModal: ['node_probes', 'node_agent', 'node_extra', 'node_overage'],
    BatchEditModal: ['batch_advanced'], DeleteServerModal: ['uninstall_advanced'], QuickDdnsModal: ['ddns_advanced']
  })) {
    for (const id of ids) assert.ok(component(name).includes('<CollapsibleSection id="' + id + '"'))
  }
  for (const file of ['components/ServerDetailModal.vue', 'views/ServerDetail.vue']) {
    assert.doesNotMatch(read(file), /ddnsStatusDotClass|copyCmdTitle|editNodeTip/)
  }
  assert.match(component('ServerDetailAdminPanel'), /emit\('copy-cmd', server\)/)
  assert.match(component('AdminRowActions'), /v-if="compact"/)
  assert.doesNotMatch(read('components/ColumnManagerPopover.vue'), /toggle-pin|tabler:pin/)
})

test('统一菜单归属和命令类型一致，凭据卡只在无账户时提供手填兜底', () => {
  for (const [section, ids] of Object.entries({
    cloudflare: ['cf_quota_test', 'cf_dns_enabled', 'sec_turnstile', 'cf_ingest_route', 'cf_visitor_route', 'sec_edge', 'visitor_only_hosts', 'sec_report', 'sec_surge', 'auto_discovery']
  })) {
    for (const id of ids) assert.equal(settingsCatalog.find(item => item.id === id)?.section, section)
  }
  for (const id of ['cf_dns_enabled', 'cf_dns_notify', 'sec_turnstile']) {
    assert.equal(settingsCatalog.find(item => item.id === id).badgeType, 'switch')
  }
  const source = component('AdminSettingsView')
  assert.match(source, /v-if="manual" id="manual_account"[\s\S]*v-model.trim="manualId"/)
  assert.doesNotMatch(source, /v-model(?:\.trim)?="form\.(?:cloudflare_account_id|cf_dns_zone_id|turnstile_secret_key)"/)
  assert.doesNotMatch(source, /<LockedControlGuard :locked="locked"/)
  assert.match(source, /<CloudflareArchitectureDiagram.*<RulesSummaryPanel.*<CloudflareQuotaPanel.*id="cf_dns_enabled"/s)
  assert.match(component('RulesSummaryPanel'), /zones\.value\.every/)
  assert.match(component('RulesSummaryPanel'), /visitorZones/)
})

test('大容器锁只有一层可聚焦触发器，子项开关始终处于禁用的 fieldset 内', async () => {
  const props = { locked: true, reason: 'token', hideLockIcon: true }
  await render('LockedControlGuard', props)
  const { default: toggle } = await server.ssrLoadModule('/src/frontend/components/admin/IntegrationSwitch.vue')
  const html = await render('LockedControlGuard', props, { default: () => h(toggle, {
    id: 'sec_turnstile', title: 'Turnstile', icon: 'tabler:shield-check', show: true,
    gate: { locked: true, lockReason: 'permission', depChips: [] }
  }) })
  assert.doesNotMatch(html, /pr-7|bg-amber-500\/10/)
  assert.equal(html.match(/data-lock-trigger/g)?.length, 1)
  assert.match(html, /<fieldset disabled inert[\s\S]*role="switch"[\s\S]*<\/fieldset>/)
  assert.equal(html.match(/role="switch"/g)?.length, 1)
})

test('游客域标签拆分和去重，防自锁错误定位到本地域名页，访客导航先检查配置', async () => {
  const { normalizeFqdnHost, validateVisitorHostPolicy } = await import('../src/shared/visitorHost.js')
  const tags = parseDdnsDomains('A.example.com; b.example.com,A.example.com')
  assert.deepEqual(tags, ['a.example.com', 'b.example.com'])
  assert.ok(tags.every(normalizeFqdnHost))
  assert.ok(!normalizeFqdnHost('bad/path'))
  assert.match(component('DdnsDomainTagInput'), /e\.isComposing \|\| composing\.value/)
  assert.match(component('DdnsDomainTagInput'), /@paste="handlePaste"/)
  const policy = { currentHost: 'admin.example.com', visitorHostsRaw: tags.join(','), isPublic: true }
  for (const [code, overrides] of Object.entries({
    invalid_visitor_only_host: { visitorHostsRaw: 'bad/path' },
    visitor_host_self_lockout: { currentHost: tags[0] },
    visitor_host_conflict: { agentReportHost: tags[1] },
    visitor_host_requires_public: { isPublic: false }
  })) {
    assert.equal(validateVisitorHostPolicy({ ...policy, ...overrides }).code, code)
    assert.deepEqual(settingErrorTarget({ code }), ['visitor_only_hosts', 'cloudflare'])
  }
  const router = read('router/index.js')
  assert.match(router, /router\.beforeEach[\s\S]*admin\|login[\s\S]*await loadSiteConfigsOnce\(\)[\s\S]*visitor_only === true[\s\S]*path: '\/', replace: true/)
  assert.match(read('components/AppHeader.vue'), /!visitorOnly && !isLoggedIn/)
  assert.match(read('App.vue'), /:visitor-only="!configLoaded \|\| visitorOnly"/)
})

test('游客专用域在熔断横幅及节点历史中也不展示后台入口，普通访客保留登录引导', async t => {
  const banner = await loadView('../ShieldBanner')
  const detail = await loadView('../ServerDetailContent')
  const { shields } = await server.ssrLoadModule('/src/frontend/utils/shieldMonitor.js')
  shields.set(0, { active: true, snapshotTtlSec: 45 })
  t.after(() => shields.delete(0))
  const renderPublic = (view, visitorOnly, props = {}) => {
    const app = createSSRApp(view, props)
    app.provide('appState', { visitorOnly: ref(visitorOnly) })
    return renderToString(app)
  }
  const props = { server: {}, pingOnly: true }
  assert.match(await renderPublic(banner, false), /href="[^"]*admin/)
  assert.match(await renderPublic(detail, false, props), /aria-label="7d - /)
  const shield = await renderPublic(banner, true)
  const history = await renderPublic(detail, true, props)
  assert.match(shield, /45/)
  assert.match(history, /aria-label="24h"/)
  assert.doesNotMatch(shield + history, /href=|登录|sign in|admin login|aria-label="(?:3d|7d)/i)
})

test('已存密钥只读，重新输入可核对和取消，通知渠道所有敏感字段均使用服务端掩码', async () => {
  const { NOTIFICATION_CHANNEL_SECRET_FIELDS, maskNotificationChannel } = await import('../src/shared/notificationChannels.js')
  const { checkChannelDraft } = await import('../src/frontend/utils/notificationDraft.js')
  const mask = 'demo••••lder'
  const stored = await render('SecretField', { saved: mask, modelValue: mask })
  assert.match(stored, /readonly/)
  assert.doesNotMatch(stored, /aria-pressed/)
  const fresh = await render('SecretField', { saved: mask, modelValue: 'demo_token_placeholder' })
  assert.match(fresh, /type="password"/)
  assert.match(fresh, /aria-pressed="false"/)
  assert.match(component('SecretField'), /value\.value = props\.saved/)
  assert.deepEqual(changedSettings({}, { cloudflare_token: mask, turnstile_secret_key: mask }), {})
  for (const [type, keys] of Object.entries(NOTIFICATION_CHANNEL_SECRET_FIELDS)) {
    const config = Object.fromEntries(keys.map(key => [key, 'demo_token_placeholder']))
    const channel = maskNotificationChannel({ id: type, type, config })
    const html = await render('NotificationChannelFields', { channel, saved: channel.config })
    assert.equal(html.match(/readonly/g)?.length, keys.length, type)
    assert.doesNotMatch(html, /demo_token_placeholder|aria-pressed/)
  }
  assert.equal(checkChannelDraft({ type: 'webhook', config: {
    url: 'https://••••hook', headers: '{"Au••••de"}', method: 'POST', format: 'json', body: '{}'
  } }).valid, true)
})

test('后台表单无问号，保留侧栏、依赖锁和看板提示，探针命令统一按需生成', () => {
  for (const file of readdirSync(new URL('../src/frontend/components/admin/', import.meta.url))) {
    if (!file.endsWith('.vue')) continue
    const text = read('components/admin/' + file)
    if (['AdminSidebar.vue', 'LockedControlGuard.vue'].includes(file)) assert.match(text, /<FieldHelpTip[^>]*\bblock\b/)
    else assert.doesNotMatch(text, /<FieldHelpTip\b/, file)
    assert.doesNotMatch(text, /\bapi_secret\b|\bapiSecret\b/, file)
  }
  assert.match(read('components/NodeList.vue'), /<HoverTooltip/)
  for (const name of ['CopyCommandModal', 'AutoDiscoveryPanel', 'DeleteServerModal']) {
    assert.match(component(name), /useAgentCommand\(props/)
  }
  for (const page of ['Dashboard', 'ServerDetail']) assert.doesNotMatch(read('views/' + page + '.vue'), /\bapi_secret\b|\bapiSecret\b/)
})

test('导航所有图标由管理端离线包提供', async () => {
  const { localIcons } = await import('../scripts/local-icons.js')
  const plugin = localIcons()
  const id = plugin.resolveId('@iconify/vue', '/src/frontend/components/admin/AdminSidebar.vue')
  const bundle = plugin.load.call({ addWatchFile() {}, error(message) { throw new Error(message) } }, id)
  for (const key of Object.keys({ ...adminTabs, ...settingsSections })) {
    const name = adminIcons[key].split(':')[1]
    assert.ok(bundle.includes(JSON.stringify(name) + ':'), key)
  }
})

test('域名绑定与 Access 写操作均挂载危险确认弹窗', async () => {
  for (const props of [{side: 'visitor'}, {enabled: true, managed: true}]) {
    const html = await render('CloudflareAction', props)
    assert.match(html, /<dialog\b/)
    assert.match(html, /<button\b/)
  }
})

test('防护命令关键词直达功能，避免误选页面或子字段', () => {
  for (const [term, id] of [['规则备份', 'waf_backups'], ['ddns', 'cf_dns_enabled'], ['zero trust', 'cf_access_enabled']]) {
    const first = settingsCatalog.find(item => [item.titleZh, item.titleEn, item.keywords].join(' ').toLowerCase().includes(term))
    assert.equal(first?.id, id)
  }
})

test('吸顶定位在首帧直接读取页头高度，滚动整个目标卡片', () => {
  const code = readFileSync(new URL('../src/frontend/components/admin/settingFocus.js', import.meta.url), 'utf8')
  assert.match(code, /header\?\.getBoundingClientRect\(\)\.height/)
  assert.match(code, /el\.style\.scrollMarginTop/)
  assert.match(code, /scrollTarget = bar \? el : anchor/)
})

test('防护确认和额度异常使用可读名称，未知指标不泄露内部键', async () => {
  for (const key of ['cf_worker_domain_bind', 'cf_access_sync', 'cf_access_remove', 'cf_waf_apply', 'cf_waf_remove', 'cf_waf_restore']) {
    assert.match(settingsZh[key], /[\u4e00-\u9fff]/)
    assert.match(settingsEn[key], /^[A-Z][^_]+$/)
  }
  const keys = ['workersRequests', 'rowsRead', 'rowsWritten', 'd1Bytes', 'durableObjectsRequests', 'durableObjectsDuration', 'classA', 'futureMetric']
  const html = await render('CloudflareQuotaPanel', { draft: {}, usage: { actualServerCount: 7, anomalies: keys.map(key => ({ key, ratio: 3 })) } })
  for (const key of keys) assert.ok(!html.includes(key))
  assert.match(html, /Workers 请求|Workers requests/)
  assert.match(html, /资源用量|Resource usage/)
})

test('已填邮箱继续使用邮箱提示，备份上传隐藏原生文件框', async () => {
  const tags = await render('DdnsDomainTagInput', { modelValue: 'demo@example.com', morePlaceholder: 'Add admin email…' })
  assert.match(tags, /placeholder="Add admin email…"/)
  const rules = await render('RulesSummaryPanel')
  assert.match(rules, /上传本地 JSON 恢复|Upload backup JSON/)
  assert.match(rules, /type="file"[^>]*hidden/)
  assert.doesNotMatch(component('SecurityCenter'), /t\('go(?:Edge|Route)'\)/)
})

test('额度面板统一九条轨道，未查时只有正预估绘制虚线标尺', async () => {
  const html = await render('CloudflareQuotaPanel', { draft: {}, counts: { actualServerCount: 10 } })
  assert.equal(html.match(/role="img"/g)?.length, 9)
  assert.equal(html.match(/z-20/g)?.length, 6)
  assert.doesNotMatch(html, /z-10|md:grid-cols-2/)
  assert.match(html, /未查|Unchecked/)
  assert.match(html, /预估 —|Est\. —/)
  assert.match(html, /9,536\.7 MiB/)
})

test('实际进度与预估标尺叠加，项目和桶用量留在对应行', async () => {
  const html = await render('CloudflareQuotaPanel', { draft: {}, usage: {
    actualServerCount: 10, dailyReports: 10000,
    workers: { requests: 5000 }, workersProject: { scriptName: 'demo', requests: 1250 },
    today: { rowsRead: 50000, rowsWritten: 85000, durableObjectsRequests: 0 },
    r2: { classB: 7000000, bucket: { classB: 123 } }
  } })
  const rows = html.match(/<li\b.*?<\/li>/gs)
  assert.equal(rows.length, 9)
  for (const row of rows.slice(0, 3)) assert.match(row, /quota-dash.*z-20.*z-10/s)
  assert.match(rows[0], /width:10%.*width:5%.*bg-emerald-500.*demo.*25\.0%/s)
  // 低于 15 万行噪声下限，超过估算两倍也应保持正常。
  assert.match(rows[1], /bg-emerald-500/)
  assert.doesNotMatch(rows[1], /bg-amber-500|Warning|预警/)
  assert.match(rows[2], /bg-rose-500/)
  assert.match(rows[3], /width:0%/)
  assert.match(rows[7], /bg-amber-500.*123/s)
  assert.doesNotMatch(rows[7], /quota-dash/)
  assert.doesNotMatch(html, /workersRequests|rowsRead|rowsWritten|d1Bytes|durableObjectsRequests|durableObjectsDuration|classA|classB|r2Bytes|futureMetric/)
})

test('被依赖的大容器复用平滑折叠，登记双语导航', () => {
  const groups = {
    AdminSettingsView: ['cf_integrations', 'admin_side', 'cf_access_enabled', 'sec_turnstile', 'visitor_host_mode', 'agent_host_mode', 'cf_dns_enabled'],
    StaticVisitorPanel: ['cf_static'], RulesSummaryPanel: ['sec_edge'], CloudflareQuotaPanel: ['cf_quota_test'],
    ArchiveMaintenance: ['archive'], AdminDatabaseView: ['db_backup', 'db_maintenance'],
    AdminApiMcpView: ['api_quick', 'api_tokens', 'api_issue', 'api_audit'],
    AdminThemeStoreView: ['visitor_theme'], ServerDetailAdminPanel: ['server_ddns', 'server_config']
  }
  for (const [name, ids] of Object.entries(groups)) {
    const source = component(name)
    assert.doesNotMatch(source, /<details\b/)
    for (const id of ids) {
      assert.ok(source.includes(`<CollapsibleSection id="${id}"`), id)
      const item = settingsCatalog.find(entry => entry.id === id)
      assert.ok(item?.titleZh && item.titleEn && item.keywords && item.pathZh && item.pathEn, id)
    }
  }
  assert.match(component('CollapsibleSection'), /@reveal-setting="setOpen\(true\)"/)
  assert.match(component('CloudflareQuotaPanel'), /<template #actions>.*\$emit\('refresh'\).*<\/template>/s)
})

test('DDNS 通知从双层 inert 区域冒泡，等待两层动画后再聚焦', async t => {
  const events = []
  const grids = ['cf_dns_enabled', 'cf_integrations'].map(id => ({
    id, inert: true, contains: node => node === field,
    getAnimations: () => [{ finished: Promise.resolve().then(() => events.push(id)) }]
  }))
  const field = {
    dispatchEvent(event) {
      assert.equal(event.type, 'reveal-setting')
      assert.ok(event.bubbles)
      for (const grid of grids) grid.inert = false
    },
    isConnected: true, matches: selector => selector.includes('input'),
    closest: selector => selector.includes('inert') && grids.find(grid => grid.inert) || null,
    focus: () => events.push('focus'), scrollIntoView: () => events.push('scroll'),
    classList: { add: cls => events.push(cls), remove() {} }
  }
  for (const [key, value] of Object.entries({
    document: {
      querySelector: selector => selector.includes('cf_dns_notify') ? field : null,
      querySelectorAll: () => grids.filter(grid => !grid.inert)
    },
    CSS: { escape: value => value }, matchMedia: () => ({ matches: true })
  })) {
    globalThis[key] = value
    t.after(() => { delete globalThis[key] })
  }
  t.mock.method(globalThis, 'setTimeout', () => 1)
  useSettingFocus(ref(false))
  jumpToSetting('cf_dns_notify', 'cloudflare')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['cf_dns_enabled', 'cf_integrations', 'focus', 'scroll', 'setting-highlight'])
})

test('托管能力容器沿圆角裁切内容，背景不渗入半透明边框', () => {
  const source = readFileSync(new URL('../src/frontend/components/admin/AdminSettingsView.vue', import.meta.url), 'utf8')
  assert.match(source, /\.routing\.setting-section\s*\{[^}]*overflow-clip[^}]*bg-clip-padding/)
})

async function setupView(name, props = {}) {
  const view = await loadView(name)
  let state
  const app = createSSRApp({
    ...view,
    setup(props, ctx) {
      state = view.setup(props, ctx)
      return state
    }
  }, props)
  app.use(createRouter({ history: createMemoryHistory(), routes: [] })).provide('appState', {})
  await renderToString(app)
  return state
}

test('设置保护所有已发布标签，三处图片统一校验并移除上传，冲突须显式重载', async () => {
  const state = await setupView('AdminSettingsView')
  const hosts = ['one.example.com', 'two.example.com']
  state.binding.value = { status: { publishedHosts: hosts } }
  assert.equal(state.bound.value, true)
  const html = await render('DdnsDomainTagInput', {
    protectedHosts: state.publishedHosts.value, lockReason: 'Locked', modelValue: hosts[0] + ',draft.example.com'
  })
  assert.equal(html.match(/ · Locked/g)?.length, 2)
  assert.match(html, /Remove draft.example.com/)
  assert.doesNotMatch(html, /Remove (one|two)/)
  state.binding.value = { status: { publishedHosts: [] } }
  assert.equal(state.bound.value, false)
  for (const key of ['favicon', 'custom_bg', 'custom_bg_mobile']) {
    for (const [value, invalid] of [['', false], ['/site.png', false], ['https://example.com/bg.jpg', false],
      ['data:bad', true], ['//example.com/image', true], ['javascript:void(0)', true]]) {
      state.form[key] = value
      assert.equal(state.invalidImage(key), invalid)
    }
  }
  const source = component('AdminSettingsView')
  assert.match(source, /settings_conflict[\s\S]*rollback_required[\s\S]*invalid_image_url/)
  assert.match(source, /v-if="conflict"[^]*@click="loadSettings"/)
  assert.doesNotMatch(source + read('utils/adminApi.js'), /adminUploadImage|handleUpload|\/api\/upload|type="file"/)
})

test('只有指定 403 启动复验，重试保留原实例和原请求，密码只在顶层', async t => {
  const { adminPost, registerPasswordPrompt } = await import('../src/frontend/utils/adminApi.js')
  const { http } = await import('../src/frontend/utils/http.js')
  let response, prompts = 0
  const payload = { action: 'save_settings', settings: { site_title: 'Before' } }
  const calls = []
  t.mock.method(http, 'postByIndex', async (path, body, index) => {
    assert.equal(path, '/admin/api')
    assert.equal(index, 2)
    calls.push(body)
    return body.verify_admin_password ? { status: 200 } : response
  })
  t.after(registerPasswordPrompt((site, send) => {
    prompts++
    assert.equal(site, 2)
    payload.settings.site_title = 'After'
    return send('demo_token_placeholder')
  }))
  for (response of [{ status: 403, error: 'full_scope_required' }, { status: 401, error: 'password_verification_required' }]) {
    assert.equal(await adminPost(payload, 2), response)
  }
  assert.equal(prompts, 0)
  response = { status: 403, error: 'password_verification_required' }
  assert.equal((await adminPost(payload, 2)).status, 200)
  assert.equal(prompts, 1)
  assert.equal(calls.length, 4)
  assert.deepEqual(calls[3], { action: 'save_settings', settings: { site_title: 'Before' }, verify_admin_password: 'demo_token_placeholder' })
  assert.equal(payload.verify_admin_password, undefined)
  // 嵌入后台会隐藏导航，但密码复验不能随导航一起卸载。
  assert.match(read('App.vue'), /<AdminSessionDialogs v-if="showApp && isLoggedIn && !visitorPreviewMode"/)
  assert.doesNotMatch(component('AdminSessionDialogs'), /localStorage|sessionStorage|console\.|v-model/)
})

test('回退按最新状态同步访客域与表单基线，不覆盖在途本地编辑', async () => {
  const state = await setupView('AdminSettingsView')
  const published = 'one.example.com,two.example.com'
  const hosts = published + ',draft.example.com'
  state.form.visitor_only_hosts = published
  state.applyPublicationMode(true)
  state.baseline.value = state.serializeSettings()
  state.binding.value = { hosts, status: { publishedHosts: [] } }
  state.applyPublicationMode(false)
  assert.equal(state.form.visitor_only_hosts, hosts)
  assert.equal(state.baseline.value.visitor_only_hosts, hosts)
  assert.equal(state.mode.value, 'worker')
  assert.equal(state.bound.value, false)
  assert.equal(state.dirty.value, false)
  state.applyPublicationMode(true)
  state.form.visitor_only_hosts = published + ',local.example.com'
  state.binding.value = { hosts: published, status: { publishedHosts: [] } }
  state.applyPublicationMode(false)
  assert.equal(state.form.visitor_only_hosts, published + ',local.example.com')
  assert.equal(state.baseline.value.visitor_only_hosts, published)
  assert.equal(state.dirty.value, true)
})

test('设置与账号共用草稿，取消不切页，确认后路由同步前已清脏且只询问一次', async t => {
  const { registerLeavePrompt } = await import('../src/frontend/composables/useAdminSession.js')
  const { settingsDirty, navigateAdmin, activeAdminTab, canLeaveSettings } = useAdminSession()
  const start = activeAdminTab.value
  t.after(() => { settingsDirty.value = false; activeAdminTab.value = start })
  let allow = false, prompts = 0
  t.after(registerLeavePrompt(() => { prompts++; return allow }))
  activeAdminTab.value = 'settings'
  settingsDirty.value = true
  assert.equal(await navigateAdmin('account'), true)
  assert.equal(prompts, 0)
  assert.equal(settingsDirty.value, true)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin', component: {} }] })
  await router.push('/admin?tab=account')
  router.beforeEach(() => canLeaveSettings())
  let sync
  const stop = watch(activeAdminTab, tab => {
    assert.equal(settingsDirty.value, false)
    sync = router.replace({ path: '/admin', query: buildAdminRouteQuery({}, { tab }) })
  }, { flush: 'sync' })
  t.after(stop)
  for (const tab of ['database', 'themeStore', 'servers', 'apiMcp']) {
    await navigateAdmin('account')
    await sync
    settingsDirty.value = true
    const before = prompts
    allow = false
    assert.equal(await navigateAdmin(tab), false)
    assert.equal(settingsDirty.value, true)
    assert.equal(activeAdminTab.value, 'account')
    assert.equal(router.currentRoute.value.query.tab, 'account')
    assert.equal(prompts, before + 1)
    allow = true
    assert.equal(await navigateAdmin(tab), true)
    await sync
    assert.equal(router.currentRoute.value.query.tab, tab)
    assert.equal(prompts, before + 2)
  }
  stop()
  assert.match(component('AdminSettingsView'), /addEventListener\('beforeunload'[^]*onBeforeUnmount\([^]*removeEventListener\('beforeunload'/)
  assert.match(component('AdminSidebar'), /await canLeaveSettings\(\)/)
  assert.match(read('App.vue'), /onAdminLogout[^]*await canLeaveSettings\(\)/)
})

test('WAF 槽位溢出仅禁应用，全部区域须预检通过，恢复不限 5 条', async () => {
  const state = await setupView('RulesSummaryPanel')
  const zone = { success: true, zoneName: 'example.com', preflight: { zone: true, custom: true, rate: true },
    custom: { diff: {} }, rate: { diff: {} }, slotStatus: { overflow: true, used: 6, limit: 5 } }
  state.result.value = zone
  state.reviewed.value = true
  assert.equal(state.canRemove.value, true)
  assert.equal(state.canApply.value, false)
  state.result.value.visitorZones = [{ ...zone, success: false }]
  assert.equal(state.canRemove.value, false)
  state.result.value = { ...zone, slotStatus: { used: 9, limit: null, overflow: false }, visitorZones: [] }
  state.restore.value = { dryRun: true }
  assert.equal(state.canApply.value, true)
  assert.match(component('RulesSummaryPanel'), /slotStatus\?\.limit == null/)
})

test('R2 开关、回退预览、恢复明细与桶名校验遵循共享契约', async () => {
  const { validBucket, visitorSettings, staticError } = await import('../src/frontend/components/admin/staticVisitor.js')
  const { estimateQuota } = await import('../src/shared/quotaEstimator.js')
  for (const value of ['', '-abc', 'ab', 'Aaa', 'aa-', 'a'.repeat(64)]) assert.equal(validBucket(value), false)
  for (const value of ['a-1', 'a'.repeat(63)]) assert.equal(validBucket(value), true)
  const config = visitorSettings({ static_visitor_mode: 'static', static_visitor_enabled: 'false' })
  const form = { visitor_only_hosts: 'status.example.com', is_public: true }
  const state = await setupView('StaticVisitorPanel', { config, form, info: {}, serverCount: 50 })
  assert.equal(state.restore.value, true)
  assert.equal(state.writes.value.classA, 0)
  assert.equal(staticError('binding_changed'), 'svChanged')
  state.problem.value = { details: { recoveryIncomplete: true, recoveryFailures: [{ resource: 'DNS' }] } }
  assert.equal(state.incomplete.value, true)
  assert.equal(state.failures.value[0].resource, 'DNS')
  const panel = component('StaticVisitorPanel')
  assert.match(panel, /dryRun: true, restoreWorkerMode: choice/)
  assert.match(panel, /plan\?\.choice === restore.value[^]*run\('rollback', plan.choice\)/)
  assert.match(panel, /dryRun: false, restoreWorkerMode: rollbackChoice/)
  assert.match(panel, /invalid_handoff_meta/)
  assert.match(component('AdminSettingsView'), /jumpToSetting\('static_visitor_r2_bucket', 'cloudflare'\)/)
  const quota = await setupView('CloudflareQuotaPanel', { draft: { ...config, ...form }, counts: { actualServerCount: 50 } })
  assert.equal(quota.estimate.value.classA, 0)
  const account = await setupView('CloudflareQuotaPanel', {
    draft: {}, usage: { actualServerCount: 1, workers: { requests: 90000 }, workersProject: { requests: 100 } }
  })
  assert.equal(account.rows.value[0].critical, true)
  assert.equal((await setupView('ArchiveMaintenance')).archiveMiB, (estimateQuota({}, 50).archiveGrowthBytes / 1048576).toFixed(2))
})

test('拓扑紧凑展示完整短域名，自填团队域名免查组织，主题预览直用返回地址', async () => {
  const { routePlan } = await import('../src/frontend/components/admin/cloudflare.js')
  const { themeCacheLabel } = await import('../src/frontend/utils/themeOptions.js')
  const draft = { cf_access_enabled: true, cf_access_team_domain: 'team.example.com', visitor_only_hosts: 'status.example.com', agent_report_hosts: 'ingest.example.com' }
  assert.equal(routePlan(draft).required.includes('accessOrg'), false)
  assert.equal(routePlan({ ...draft, cf_access_team_domain: '' }).required.includes('accessOrg'), true)
  const state = await setupView('CloudflareArchitectureDiagram', { draft, saved: draft })
  assert.equal(state.open.value, false)
  for (const host of [draft.visitor_only_hosts, draft.agent_report_hosts]) assert.ok(state.graph.value.nodes.some(n => n.sub === host))
  assert.match(themeCacheLabel('builtin', 'en'), /cache/)
  const theme = component('AdminThemeStoreView')
  assert.match(theme, /window.open\(res.data.preview_url,/)
  assert.doesNotMatch(theme, /JWT_TOKEN|bg-emerald-600\b/)
  assert.equal(theme.match(/border-emerald-600\/50 bg-emerald-50/g)?.length, 4)
})

test('双语词典对齐，备份告警、日期、窄屏徽章、Toast 和预加载满足界面约定', async () => {
  const baseZh = (await import('../src/frontend/locales/zh.js')).default
  const baseEn = (await import('../src/frontend/locales/en.js')).default
  for (const [a, b] of [[baseZh, baseEn], [settingsZh, settingsEn], [zh, en]]) {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort())
  }
  for (const locale of [zh, en]) {
    assert.match(locale.dbBackupDesc, /Telegram.*Webhook/)
    assert.ok(locale.importSkipped && locale.importTrust && locale.trafficNextResetDate)
    assert.match(locale.archiveSize, /\{size\}.*70–80 MiB/)
  }
  const detail = read('components/ServerDetailContent.vue')
  assert.match(detail, /forecast.value.hasLimit && forecast.value.willExceedBeforeReset/)
  assert.match(detail, /showExhaustion \? 'trafficExhaustDate' : 'trafficNextResetDate'/)
  assert.match(detail, /onBeforeUnmount\(\(\) => clearTimeout\(copyResetTimer\)\)/)
  assert.match(read('App.vue'), /<BottomStack\b/)
  assert.match(read('components/ui/BottomStack.vue'), /bg-rose-50 text-rose-900[^]*bg-emerald-50 text-emerald-900/)
  assert.match(await render('CloudflareQuotaPanel', { draft: {}, counts: { actualServerCount: 50 } }), /whitespace-nowrap shrink-0[^>]*>50 (nodes|台节点)/)
  const { resolveDependencies } = (await import('../vite.config.js')).default.build.modulePreload
  const deps = ['static/index-demo.js', 'static/vue-vendor-demo.js', 'static/index-demo.css']
  assert.deepEqual(resolveDependencies('', deps, { hostType: 'js' }), deps.slice(1))
  assert.deepEqual(resolveDependencies('', deps, { hostType: 'html' }), deps)
})
