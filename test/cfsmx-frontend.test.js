import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { computed, ref } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { STORAGE } from '../src/frontend/utils/constants.js'
import { readPreference } from '../src/frontend/utils/storage.js'
import { normalizeEmbedMessage, postToEmbedParent, readEmbedParentMessage } from '../src/frontend/utils/embed.js'
import { createLiveSocket } from '../src/frontend/utils/api.js'
import { setStoredTurnstileVerified } from '../src/frontend/utils/turnstile.js'
import { legacyThemePatch } from '../src/frontend/utils/themeOptions.js'
import { LEGACY_BUILTIN_EMERALD_OWNER, LEGACY_BUILTIN_EMERALD_REPO } from '../src/shared/themeFallback.js'
import zh from '../src/frontend/components/admin/locales/zh.js'
import en from '../src/frontend/components/admin/locales/en.js'

const component = name => readFileSync(new URL('../src/frontend/components/admin/' + name + '.vue', import.meta.url), 'utf8')

test('旧偏好逐键迁移，保留布局、列宽、币种、侧栏与会话刷新时间', () => {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
  const keys = Object.values(STORAGE).filter(key => key.startsWith('cfsmx_'))
  keys.push(STORAGE.VIEW_PREFIX + ':dashboard', 'cfsmx_chunk_reload_at')
  assert.equal(STORAGE.VIEW_PREFIX, 'cfsmx:view:v2')
  for (const key of ['CLIENT_HIDDEN_COLS', 'FINANCE_CURRENCY', 'ADMIN_SIDEBAR_EXPANDED', 'CLIENT_LATENCY_WINDOW']) {
    assert.ok(keys.includes(STORAGE[key]), key)
  }
  assert.ok(!keys.some(key => /pinned_cols|offline_last/.test(key)))
  assert.ok(keys.includes(STORAGE.CLIENT_COL_WIDTHS))
  assert.ok(!keys.some(key => /detail_mode|row_density/.test(key)))
  for (const key of keys) {
    const old = key.replace('cfsmx', 'cfsm')
    values.set(old, '0')
    assert.equal(readPreference(key, storage), '0')
    assert.equal(values.get(key), '0')
    assert.equal(values.has(old), false)
    values.set(old, 'legacy')
    values.set(key, '')
    assert.equal(readPreference(key, storage), '')
    values.delete(key)
    assert.equal(readPreference(key, { ...storage, setItem() { throw Error('只读') } }), 'legacy')
    assert.equal(values.get(old), 'legacy')
  }
})

test('iframe 四类事件双轨收发，限制目标来源与事件类型', t => {
  const previous = globalThis.window
  t.after(() => { globalThis.window = previous })
  const received = []
  const origin = 'https://host.example.com'
  globalThis.window = {
    location: new URL('https://monitor.example.com'), top: {}, self: {},
    parent: { postMessage: (payload, target) => received.push([payload, target]) }
  }
  for (const event of ['ready', 'theme', 'ping', 'close']) {
    const type = 'cfsmx:' + event
    const old = 'cfsm:' + event
    assert.equal(normalizeEmbedMessage(type), type)
    assert.equal(normalizeEmbedMessage(old), type)
    for (const incoming of [type, old]) {
      const event = { origin, source: window.parent, data: { type: incoming, theme: 'dark' } }
      assert.deepEqual(readEmbedParentMessage(event, [origin]), { type, theme: 'dark' })
      assert.equal(readEmbedParentMessage(event, []), null)
      assert.equal(readEmbedParentMessage({ ...event, source: {} }, [origin]), null)
    }
    assert.ok(postToEmbedParent({ type, theme: 'dark' }, [origin]))
    assert.deepEqual(received.splice(0), [
      [{ type, theme: 'dark' }, origin],
      [{ type: old, theme: 'dark' }, origin]
    ])
  }
  assert.equal(postToEmbedParent({ type: 'cfsm:unknown' }, [origin]), false)
  assert.equal(postToEmbedParent({ type: 'cfsm:ping' }, []), false)
  assert.deepEqual(received, [])
})

test('跨源 WS 按站点携带 Turnstile 子协议，票据不进入 URL', t => {
  const { window, WebSocket } = globalThis
  const base = 'https://api.example.com'
  const seen = []
  globalThis.window = { location: new URL('https://panel.example.com'), __APP_API_BASES__: [base, 'https://other.example.com'] }
  globalThis.WebSocket = class extends EventTarget {
    constructor(url, protocols) {
      super()
      seen.push([new URL(url), protocols])
    }
    close() {}
  }
  t.after(() => {
    setStoredTurnstileVerified('', base)
    globalThis.window = window
    globalThis.WebSocket = WebSocket
  })
  setStoredTurnstileVerified('demo_token_placeholder', base)
  for (const index of [0, 1]) createLiveSocket('all', {}, index).close()
  assert.equal(seen[0][0].href, 'wss://api.example.com/api/ws?subscribe=all')
  assert.deepEqual(seen[0][1], ['cfsmx-v1', 'cfsmx-ts.demo_token_placeholder'])
  assert.equal(seen[1][1], undefined)
})

const legacy = 'https://github.com/' + LEGACY_BUILTIN_EMERALD_OWNER + '/' + LEGACY_BUILTIN_EMERALD_REPO + '/tree/dist'
const thirdParty = 'https://github.com/example/theme/tree/main'
const snapshot = (fields, settings = {}) => ({
  settings: { theme_url: legacy, admin_theme: legacy, password_configured: true, ...settings },
  legacy_emerald_theme_detected: true,
  legacy_emerald_theme_fields: fields
})

test('旧主题清理只提交后端标记且仍为旧版的字段', () => {
  const data = snapshot(['theme_url', 'admin_theme', 'site_title'])
  assert.deepEqual(legacyThemePatch(data), { theme_url: '', admin_theme: 'builtin' })
  assert.deepEqual(legacyThemePatch(snapshot(['admin_theme'])), { admin_theme: 'builtin' })
  assert.deepEqual(legacyThemePatch(snapshot(['theme_url'])), { theme_url: '' })
  assert.deepEqual(legacyThemePatch(snapshot(['theme_url'], { theme_url: thirdParty })), {})
  assert.deepEqual(legacyThemePatch({ ...data, legacy_emerald_theme_detected: 'true' }), {})
  assert.deepEqual(legacyThemePatch({ ...data, legacy_emerald_theme_fields: null }), {})
})

// 编译真实 setup，模拟请求和生命周期以覆盖确认前的二次读取。
const themeSource = component('AdminThemeStoreView')
const script = compileScript(parse(themeSource).descriptor, { id: 'legacy-theme' }).content
const createTheme = new Function('deps', `
  const { computed, ref, adminPost, legacyThemePatch } = deps
  const Icon = {}, CollapsibleSection = {}, LockedControlGuard = {}, currentLang = ref('zh'), t = key => key
  const useSettingFocus = () => {}, useAdminSession = () => ({}), onMounted = () => {}, watch = () => {}, showAdminToast = () => {}
  const fetchThemeStoreCatalog = async () => [], isAdminThemeBypassRequested = () => false
  const normalizeGithubTreeUrl = String, themeCacheLabel = String
  ${script.replace(/^import .* from ['"].*['"]\s*$/gm, '').replace('export default', 'return')}
`)

test('主题商店复查后保留刚换的第三方主题，未设置密码时锁定且不写入', async () => {
  const saves = []
  let data = snapshot(['theme_url', 'admin_theme'])
  const adminPost = async (payload, index) => {
    assert.equal(index, 2)
    if (payload.action === 'get_settings') return { data }
    saves.push(payload)
    return { data: { success: true } }
  }
  const view = createTheme({ computed, ref, adminPost, legacyThemePatch }).setup({ apiIndex: 2 }, { expose() {} })
  await view.load()
  data = snapshot(['theme_url', 'admin_theme'], { admin_theme: thirdParty })
  await view.clearLegacy()
  assert.deepEqual(saves, [{ action: 'save_settings', settings: { theme_url: '' } }])
  data = snapshot(['theme_url'], { password_configured: false })
  await view.clearLegacy()
  assert.ok(view.passwordMissing.value)
  assert.equal(saves.length, 1)
  assert.match(themeSource, /<LockedControlGuard :locked="passwordMissing"[\s\S]*?@click="clearLegacy"/)
})

test('批量限速标注中英必填，DDNS 再次打开沿用最新配置且保留节点草稿', () => {
  const batch = component('BatchEditModal')
  assert.match(batch, /for="batch-throttle".*batchThrottleRequired/)
  assert.match(batch, /id="batch-throttle" required/)
  assert.match(zh.batchThrottleRequired, /必填/)
  assert.match(en.batchThrottleRequired, /required/)
  const edit = component('EditServerModal')
  assert.doesNotMatch(edit, /ddnsForm|ddns_save|DdnsDependencies/)
  assert.match(edit, /<QuickDdnsModal v-if="configuringDdns && open" open :server="configuringDdns"/)
  assert.match(edit, /\.\.\.props\.server\?\.ddns, \.\.\.updatedDdns\.value/)
  assert.match(edit, /\[\(\) => props.open, \(\) => props.server\?\.id, \(\) => props.apiIndex\]/)
})

test('Webhook 模板仅在各自的渠道卡片中编辑', () => {
  const settings = component('AdminSettingsView')
  assert.doesNotMatch(settings, /webhook_template|notification_webhook_|tg_bot_token/)
  assert.match(settings, /NotificationChannelsEditor v-model="form.notification_channels"/)
  const editor = component('NotificationChannelsEditor')
  assert.match(editor, /channel: single/)
  assert.match(editor, /notification_channels: targets/)
  assert.match(editor, /results\?\.find/)
  assert.match(component('NotificationChannelFields'), /settingsWebhookHeaders.*settingsWebhookBody/)
})

test('备份导入按风险确认，取消、切站和未知格式均不写入', async t => {
  const { parseServerBackup, formatServerBackup, buildServerBackupFilename } = await import('../src/shared/backup.js')
  const previous = globalThis.window
  globalThis.window = { location: new URL('https://panel.example.com') }
  t.after(() => { globalThis.window = previous })
  const saves = []
  const props = { apiIndex: 0 }
  const script = compileScript(parse(component('AdminDatabaseView')).descriptor, { id: 'import-test' }).content
  const createView = new Function('deps', `
    const { ref, parseServerBackup, formatServerBackup, buildServerBackupFilename, adminPost } = deps
    const useSettingFocus = () => {}, CollapsibleSection = {}, Icon = {}, Switch = {}, ArchiveMaintenance = {}, DangerConfirmModal = {}, t = key => key, adminDbAction = () => {}
    const getApiBaseByIndex = () => window.location.origin, showAdminToast = () => {}
    ${script.replace(/^import .* from ['"].*['"]\s*$/gm, '').replace('export default', 'return')}
  `)
  const view = createView({
    ref, parseServerBackup, formatServerBackup, buildServerBackupFilename,
    adminPost: async (body, index) => { saves.push([body, index]); return { data: { success: true } } }
  }).setup(props, { expose() {} })
  const load = async (payload, confirm) => {
    view.confirmDialog.value = { confirm }
    await view.handleImportFile({ target: { files: [{ text: async () => JSON.stringify(payload) }] } })
  }
  const confirmations = []
  const backup = { format: 'cfsmx-backup', servers: [], settings: { site: { site_title: 'CFSMX' } } }
  await load(backup, (...args) => { confirmations.push(args); return false })
  assert.deepEqual(confirmations[0], ['dbImportBtn', 'panel.example.com', 'importWithSettings', 'IMPORT'])
  await load({ ...backup, format: 'invalid' }, (...args) => { confirmations.push(args); return true })
  assert.equal(confirmations.length, 1)
  await load(backup, () => { props.apiIndex = 1; return true })
  assert.equal(saves.length, 0)
  await load({ ...backup, format: 'cfsm-backup', includeCustomCode: true }, () => true)
  view.includeCustomCode.value = true
  await load(backup, () => true)
  assert.equal(view.includeCustomCode.value, false)
  await load([{ id: 'demo' }], (...args) => { confirmations.push(args); return true })
  assert.deepEqual(confirmations[1], ['dbImportBtn', 'panel.example.com', 'importServersOnly', ''])
  assert.deepEqual(saves, [
    [{ action: 'import_servers', servers: [], settings: backup.settings }, 1],
    [{ action: 'import_servers', servers: [], settings: backup.settings, includeCustomCode: true }, 1],
    [{ action: 'import_servers', servers: [{ id: 'demo' }], settings: null }, 1]
  ])
})

test('主题商店使用中徽标在 320px 窄屏保持单行不折断', () => {
  const badges = [...themeSource.matchAll(/<span[^>]*>\s*\{\{\s*t\('themeActiveBadge'\)\s*\}\}\s*<\/span>/g)]
  assert.equal(badges.length, 2)
  for (const [tag] of badges) {
    assert.match(tag, /\bshrink-0\b/)
    assert.match(tag, /\bwhitespace-nowrap\b/)
  }
})

import { normalizeThemeOptions } from '../src/frontend/composables/useThemeOptions.js'
import { applyServerPerfDefaults, usePerformanceSettings } from '../src/frontend/composables/usePerformanceSettings.js'

test('访客默认值单一保存，兼容旧地图字段，本机地图与省电独立', () => {
  const settings = component('AdminSettingsView')
  assert.doesNotMatch(settings, /form\.display_mode|turnstileMode|wss_report_hours|long_history_points/)
  assert.doesNotMatch(settings.split('v-model="form.default_language"')[1].split('/>')[0], /zh-TW|日本語/)
  assert.match(readFileSync(new URL('../src/frontend/components/admin/useCloudflareActions.js', import.meta.url), 'utf8'), /mode: 'managed'/)
  assert.match(settings, /appearance\.defaultViewMode/)
  assert.match(settings, /v-if="hasExternalTheme".*theme_extra/)
  assert.match(settings, /theme_options: \{ ...extensions, ...fields/)
  assert.equal(normalizeThemeOptions({ defaultShowWorldMap: true }).showWorldMap, true)
  assert.equal(normalizeThemeOptions({ defaultShowWorldMap: true, showWorldMap: false }).showWorldMap, false)
  const { perf, isLightweightMode } = usePerformanceSettings()
  applyServerPerfDefaults({ defaultShowWorldMap: true })
  assert.equal(perf.showWorldMap, true)
  isLightweightMode.value = true
  assert.equal(perf.showWorldMap, true)
  assert.equal(perf.enableAnimations, false)
  assert.equal(perf.enableChartAnimation, false)
  isLightweightMode.value = false
  assert.doesNotMatch(component('AdminSidebar'), /PerformancePopover|ThemeOptionsModal|adminPerf/)
  assert.doesNotMatch(component('AdminSidebar'), /<FieldHelpTip[^>]*>\s*<\/FieldHelpTip>/)
  assert.doesNotMatch(component('../AppHeader'), /ThemeOptionsModal/)
  const dashboard = component('../../views/Dashboard')
  assert.equal(dashboard.match(/data-latency-window-select/g)?.length, 1)
  assert.match(dashboard, /perf.showWorldMap = !perf.showWorldMap/)
  assert.doesNotMatch(component('../NodeList'), /change-latency-window|<select/)
})

test('Docker 切换清理不受支持参数，编辑节点仅跳转 DDNS', () => {
  const copy = component('CopyCommandModal')
  assert.match(copy, /if \(os === 'docker'\) ghProxy.value = pingSource.value = instance.value = ''/)
  for (const key of ['ghProxy', 'pingSource']) {
    assert.ok(copy.includes((key === 'ghProxy' ? 'proxyUrl' : 'probeSource') + ": targetOs.value === 'docker' ? ''"))
    assert.match(copy, new RegExp('v-if="targetOs !== .docker."[^>]*>\\s*(?:<label[^>]*>)?\\s*{{ t...?' + key))
  }
  assert.match(copy, /<CollapsibleSection id="install_options"/)
  assert.doesNotMatch(component('EditServerModal'), /ddns_save|ddns_sync/)
})

test('旧口令仅提供清除，管理端移除重复入口', () => {
  const account = component('AdminAccountView')
  assert.match(account, /v-if="hasLegacyPassword"/)
  assert.doesNotMatch(account, /form\.app_password/)
  assert.match(component('AdminSettingsView'), /saveChangedSettings\(\{ app_password: '' \}/)
  assert.doesNotMatch(component('SecurityCenter'), /agent_report_host_block_web/)
  assert.match(component('SecurityCenter'), /<CollapsibleSection id="ua"/)
  const api = component('AdminApiMcpView')
  assert.doesNotMatch(api, /stdio|envKeyConfigured/)
  assert.equal(api.match(/in addresses/g)?.length, 1)
  assert.doesNotMatch(component('AdminDatabaseView'), /upgrade-db|upgradeDb/)
})

test('历史六档、整点提醒与消息变量使用现有通知契约，规则列表隐藏 UUID', () => {
  const detail = component('../ServerDetailContent')
  assert.deepEqual([...detail.matchAll(/hours: ([\d.]+), label: '([^']+)'/g)].map(m => [+m[1], m[2]]),
    [[0.5, '30m'], [1, '1h'], [6, '6h'], [24, '24h'], [72, '3d'], [168, '7d']])
  const settings = component('AdminSettingsView')
  assert.match(settings, /<select v-model="form.expire_notification_time"[\s\S]*?v-for="n in 24"[\s\S]*?:value="String\(n - 1\)"/)
  const message = settings.match(/<CollapsibleSection id="notif_lang_template"[\s\S]*?<\/CollapsibleSection>/)[0]
  assert.doesNotMatch(message, /default-open/)
  assert.match(message, /form.notification_language[\s\S]*form.notification_template/)
  for (const key of ['event', 'message', 'time', 'client', 'clients', 'count', 'title', 'emoji']) assert.ok(message.includes('{{' + key + '}}'))
  assert.match(component('ResourceAlertRules'), /t\('allNodes'\)/)
  assert.doesNotMatch(component('ResourceAlertRules'), /rule\.servers\.join/)
})

test('安装命令不再跳转编辑，移除编辑打开偏好并兼容旧加入时间排序', () => {
  assert.doesNotMatch(component('CopyCommandModal'), /open-edit|editBtn/)
  assert.doesNotMatch(component('../../views/Dashboard'), /open-edit|'joinTime'/)
  assert.doesNotMatch(component('../../views/ServerDetail'), /open-edit/)
  const prefs = readFileSync(new URL('../src/frontend/composables/useClientPreferences.js', import.meta.url), 'utf8')
  assert.match(prefs, /storedSortKey !== 'joinTime'/)
  assert.doesNotMatch(prefs, /EditOpenMode|openEditUrl/i)
  assert.ok(!Object.hasOwn(STORAGE, 'CLIENT_EDIT_OPEN_MODE'))
  for (const lang of ['zh', 'en']) {
    const labels = readFileSync(new URL('../src/frontend/locales/' + lang + '.js', import.meta.url), 'utf8')
    assert.doesNotMatch(labels, /editMode(Same|New|Switch)|sortJoinTime|settingsExpireTime:.*HH:mm/)
  }
})
