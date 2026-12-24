<script setup>
import { safeImageUrl, imageFields } from '../../../shared/appearanceUrl.js'
import StitchCheckbox from './StitchCheckbox.vue'
import CloudflareArchitectureDiagram from './CloudflareArchitectureDiagram.vue'
import StaticVisitorPanel from './StaticVisitorPanel.vue'
import { activationLink, visitorSettings, staticError, validBucket } from './staticVisitor.js'
import {routePlan,allPermissions} from './cloudflare.js'
import {normalizeSecuritySettings} from '../../../shared/securitySettings.js'
import CloudflareAction from './CloudflareAction.vue'
import RulesSummaryPanel from './RulesSummaryPanel.vue'
import CloudflareQuotaPanel from './CloudflareQuotaPanel.vue'
import SurgeShield from './SurgeShield.vue'
import { applyServerThemeOptions, normalizeThemeOptions } from '../../composables/useThemeOptions.js'
import { applyServerClientDefaults } from '../../composables/useClientPreferences.js'
import { applyServerPerfDefaults } from '../../composables/usePerformanceSettings.js'
import { updateCachedThemeOptions } from '../../utils/api.js'
import { useRoute, useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, watch, reactive, ref, shallowRef } from 'vue'
import { showAdminToast, useAdminSession } from '../../composables/useAdminSession.js'
import {
  adminPost,
  saveChangedSettings,
  cloudflareDashboard,
  buildCloudflareTurnstileDashboardUrl
} from '../../utils/adminApi.js'
import { hasEnabledNotificationChannel, checkChannelDraft, hasExternalResource } from './dependencies.js'
import { maskNotificationChannels, resolveNotificationChannels } from '../../../shared/notificationChannels.js'
import NotificationChannelsEditor from './NotificationChannelsEditor.vue'
import DependencyChips from './DependencyChips.vue'
import TokenWizard from './TokenWizard.vue'
import { useCloudflarePermissions } from './useCloudflarePermissions.js'
import { hasSplitCredentials, unifyCredentials } from './cloudflare.js'
import CollapsibleSection from './CollapsibleSection.vue'
import SecretField from './SecretField.vue'
import Switch from './Switch.vue'
import { useCloudflareActions } from './useCloudflareActions.js'
import DdnsDomainTagInput from './DdnsDomainTagInput.vue'
import { normalizeFqdnHost, validateVisitorHostPolicy } from '../../../shared/visitorHost.js'
import { normalizeReportSettings } from '../../../shared/agentReport.js'
import { maskSecretPreview } from '../../../shared/secretMask.js'
import AdminAccountView from './AdminAccountView.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import EdgeProtection from './EdgeProtection.vue'
import ResourceAlertRules from './ResourceAlertRules.vue'
import { settingsCatalog } from './settingsCatalog.js'
import { jumpToSetting, settingErrorTarget, useSettingFocus } from './settingFocus.js'
import SecurityCenter from './SecurityCenter.vue'
import { changedSettings, createSessionSecret, securityForm } from './securitySettings.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps({
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['go-servers', 'settings-loaded'])

const { activeAdminTab, activeSettingsSection, adminGlobalDdnsEnabled, settingsDirty, highlightedSettingId } = useAdminSession()

const baseline = shallowRef(null)
const binding = shallowRef(null)
const conflict = ref('')
let statusRevision = 0
const publishedHosts = computed(() => binding.value?.status?.publishedHosts ||
  (baseline.value?.static_visitor_mode === 'static' ? (baseline.value.visitor_only_hosts || '').split(',').filter(Boolean) : []))
async function refreshBinding() {
  const revision = ++statusRevision
  const result = await adminPost({ action: 'static_visitor_status' }, props.apiIndex)
  if (disposed || revision !== statusRevision) return
  if (Array.isArray(result.data?.status?.publishedHosts)) binding.value = result.data
  else {
    binding.value = null
    showAdminToast(t('svStatusUnavailable'), 'error')
  }
}
const publication = reactive(visitorSettings({}))
function applyPublicationMode(enabled) {
  const patch = { static_visitor_mode: enabled ? 'static' : 'worker', static_visitor_enabled: String(enabled) }
  mode.value = patch.static_visitor_mode
  Object.assign(publication, patch)
  // 回退后状态接口的 hosts 是完整配置，回退动作的 hosts 仅含已发布域。
  const hosts = binding.value?.hosts
  if (!enabled && typeof hosts === 'string') {
    if (form.visitor_only_hosts === baseline.value?.visitor_only_hosts) form.visitor_only_hosts = hosts
    patch.visitor_only_hosts = hosts
  }
  baseline.value = { ...baseline.value, ...patch }
}
const security = reactive(securityForm({}))
const panel = new URL(getApiBaseByIndex(props.apiIndex) || (typeof window !== 'undefined' ? window.location.origin : 'https://localhost')).hostname
let disposed = false
onBeforeUnmount(() => { disposed = true })
const loading = ref(true)
const saving = ref(false)
const confirmDialog = ref(null)
const appState = inject('appState')
const edge = ref(null)
const hostDraft = ref('')
const appearance = reactive(normalizeThemeOptions({}))
const hasExternalTheme = ref(false)
const hasLegacyPassword = ref(false)
useSettingFocus(loading)
const legacy = ref(false)
const cleanup = ref(false)
const visitorTags = ref(null)
const visitorDraft = ref('')
const visitorServerError = ref('')
const accountSearch = ref('')
const d1Loading = ref(false)
const d1Usage = ref(null) // { today: {...}, yesterday: {...} }
const changePassword = ref(false)

const form = reactive({
  site_title: '',
  preferred_theme: 'auto',
  default_language: 'auto',
  admin_theme: 'follow',
  custom_bg: '',
  custom_bg_mobile: '',
  favicon: '',
  custom_head: '',
  custom_script: '',
  theme_options: '{}',
  csp_static: '',
  csp_api: '',
  csp_frame_ancestors: '',
  is_public: true,
  auto_discovery: false,
  show_price: true,
  show_expire: true,
  show_tf: true,
  show_three_net_details: true,
  wss_report_enabled: true,
  resource_alert_rules: [],
  frontend_ws_timeout_minutes: 0,
  notification_timezone: 'Asia/Shanghai',
  // Notifications
  tg_notify: '0',
  notification_channels: [],
  notification_language: 'zh',
  expire_reminder: '0',
  expire_notification_time: '12',
  traffic_alert_threshold: 80,
  notification_template: '',
  // Cloudflare & Unified DDNS
  cloudflare_account_id: '',
  cloudflare_token: '',
  cf_dns_enabled: false,
  cf_dns_notify: true,
  visitor_only_hosts: '',
  turnstile_managed_widget: null,
  // Security & Login
  username: '',
  password_configured: false,
  password: '',
  confirm_password: '',
  turnstile_enabled: false,
  turnstile_login_enabled: false,
  turnstile_site_key: '',
  turnstile_secret_key: '',
  ua: 'cfsm',
  // Ping Nodes
  custom_ct_name: '电信', custom_ct: '',
  custom_cu_name: '联通', custom_cu: '',
  custom_cm_name: '移动', custom_cm: '',
  custom_bd_name: 'BGP', custom_bd: '',
  node_1_name: 'Node 1', node_1: '',
  node_2_name: 'Node 2', node_2: '',
  node_3_name: 'Node 3', node_3: '',
  node_4_name: 'Node 4', node_4: ''
})

// ==================== DEPENDENCY COMPUTEDS ====================
const cfTurnstileDashboardUrl = computed(() =>
  buildCloudflareTurnstileDashboardUrl(form.cloudflare_account_id)
)

const hasConfiguredNotificationChannel = computed(() => hasEnabledNotificationChannel(form))
const channelGate = computed(() => {
  const ready = hasConfiguredNotificationChannel.value
  return {
    locked: !ready, lockReason: t('notifLockNeedChannel'),
    depChips: [{ label: t(ready ? 'channelReady' : 'channelNeeded'), ok: ready }],
    lockActionLabel: t('goChannels'), onLockAction: () => jumpToSetting('notif_channels', 'notifications')
  }
})

const expireReminderEnabled = computed(() => Number(form.expire_reminder) > 0)
const { savedToken, report, checking, failure, wizard, openWizard, openStaticWizard, checkToken, matrix, gate, hydrate,
  locked, accounts, selection, manual, manualId } =
  useCloudflarePermissions(form, security, props.apiIndex)
const { visitorHosts, includeVisitorHosts, turnstileOn, setupError, setup, toggleTurnstile, resetActions } =
  useCloudflareActions({ form, baseline, apiIndex: props.apiIndex, saving, locked, matrix, confirmDialog })
const canQueryQuota = computed(() => !locked.value && matrix.value.gates.analytics.ready)
const savedChannel = computed(() => hasEnabledNotificationChannel(baseline.value || {}))
const accountLabel = id => id.slice(0, 4) + '…' + id.slice(-4)
const filteredAccounts = computed(() => accounts.value.filter(item =>
  (item.name + ' ' + item.id).toLowerCase().includes(accountSearch.value.trim().toLowerCase())))
const checkedTime = computed(() => {
  const date = new Date(report.value?.checkedAt)
  const pad = n => String(n).padStart(2, '0')
  return Number.isNaN(date.getTime()) ? '' : pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
})
watch(report, () => {
  d1Usage.value = null
  accountSearch.value = ''
})
async function verify(accountId) {
  if (checking.value || saving.value || loading.value) return
  const replacing = savedToken.value !== form.cloudflare_token
  const result = await checkToken(accountId)
  if (!result || disposed) return
  if (replacing) {
    legacy.value = !!security.cf_waf_zone_id
    if (!legacy.value) cleanup.value = false
  }
  showAdminToast(t(selection.value ? 'selectAccount' : 'settingsSavedToast'), 'success')
}
const visitorPolicy = computed(() => {
  let agentReportHost = security.agent_report_host
  try {
    agentReportHost = normalizeReportSettings({ agent_report_host: agentReportHost }).agent_report_host
  } catch { /* 上报域格式由保存校验处理 */ }
  return validateVisitorHostPolicy({
    visitorHostsRaw: form.visitor_only_hosts, currentHost: panel, agentReportHost,
    wafPanelHostsRaw: security.cf_waf_panel_hosts, isPublic: form.is_public
  })
})
const visitorError = computed(() => visitorPolicy.value.code || visitorServerError.value)
watch(visitorPolicy, () => { visitorServerError.value = '' })
const highlightRing = (id) =>
  highlightedSettingId.value === id
    ? 'ring-2 ring-emerald-500 ring-offset-2 ring-offset-background transition-shadow duration-300'
    : ''

const isTrue = (v) => v === true || v === 'true' || v === 1 || v === '1'

const loadSettings = async () => {
  if (disposed) return
  loading.value = true
  try {
    const [res] = await Promise.all([
      adminPost({ action: 'get_settings' }, props.apiIndex),
      refreshBinding()
    ])
    if (disposed) return
    if (res.error || !res.data?.settings) {
      showAdminToast(res.error || 'Failed to load settings', 'error')
      return
    }
    conflict.value = ''
    const s = res.data.settings
    Object.assign(publication, visitorSettings(s))
    mode.value=publication.static_visitor_mode
    Object.assign(security, securityForm(s))
    form.site_title = s.site_title || ''
    form.preferred_theme = s.preferred_theme || 'auto'
    form.default_language = ['zh', 'en'].includes(s.default_language) ? s.default_language : 'auto'
    form.admin_theme = s.admin_theme || 'builtin'
    form.custom_bg = s.custom_bg || ''
    form.custom_bg_mobile = s.custom_bg_mobile || ''
    form.favicon = s.favicon || ''
    form.custom_head = s.custom_head || ''
    form.custom_script = s.custom_script || ''
    hasExternalTheme.value = Boolean(s.theme_url?.trim())
    let options = {}
    if (typeof s.theme_options === 'string') {
      try {
        const parsed = JSON.parse(s.theme_options || '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) options = parsed
      } catch {
        options = {}
      }
    } else if (s.theme_options && typeof s.theme_options === 'object' && !Array.isArray(s.theme_options)) {
      options = s.theme_options
    }
    Object.assign(appearance, normalizeThemeOptions(options))
    const extra = Object.entries(options).filter(([key]) => !Object.hasOwn(appearance, key) && key !== 'defaultShowWorldMap')
    form.theme_options = JSON.stringify(Object.fromEntries(extra), null, 2)
    form.csp_static = s.csp_static || ''
    form.csp_api = s.csp_api || ''
    form.csp_frame_ancestors = s.csp_frame_ancestors || ''
    form.is_public = s.is_public !== 'false' && s.is_public !== false
    form.auto_discovery = isTrue(s.auto_discovery)
    form.show_price = s.show_price !== 'false' && s.show_price !== false
    form.show_expire = s.show_expire !== 'false' && s.show_expire !== false
    form.show_tf = s.show_tf !== 'false' && s.show_tf !== false
    form.show_three_net_details = isTrue(s.show_three_net_details)
    form.wss_report_enabled = isTrue(s.wss_report_enabled)
    form.resource_alert_rules = Array.isArray(s.resource_alert_rules) ? s.resource_alert_rules : []
    hostDraft.value = ''
    form.frontend_ws_timeout_minutes = Number(s.frontend_ws_timeout_minutes || 0)
    form.notification_timezone = s.notification_timezone || 'Asia/Shanghai'

    form.tg_notify = String(s.tg_notify ?? '0')
    form.notification_channels = maskNotificationChannels(resolveNotificationChannels(s))
    form.notification_language = s.notification_language || 'zh'
    form.expire_reminder = String(s.expire_reminder ?? '0')
    form.expire_notification_time = String(s.expire_notification_time ?? '12')
    form.traffic_alert_threshold = Number(s.traffic_alert_threshold ?? 80)
    form.notification_template = s.notification_template || ''

    form.visitor_only_hosts = s.visitor_only_hosts || ''
    visitorDraft.value = visitorServerError.value = ''
    hydrate(s)
    legacy.value = hasSplitCredentials(s)
    cleanup.value = false
    form.cf_dns_enabled = isTrue(s.cf_dns_enabled)
    form.cf_dns_notify = s.cf_dns_notify !== 'false' && s.cf_dns_notify !== false
    adminGlobalDdnsEnabled.value = form.cf_dns_enabled

    form.username = s.username || ''
    form.password_configured = isTrue(s.password_configured)
    form.password = ''
    form.confirm_password = ''
    form.turnstile_enabled = isTrue(s.turnstile_enabled)
    form.turnstile_login_enabled = isTrue(s.turnstile_login_enabled)
    form.turnstile_site_key = s.turnstile_site_key || ''
    form.turnstile_secret_key = maskSecretPreview(s.turnstile_secret_key)
    form.turnstile_managed_widget = s.turnstile_managed_widget
    resetActions()
    agentDraft.value=emailDraft.value=''
    login.value=turnstileOn.value
    globalShield.value=form.turnstile_enabled
    form.ua = s.ua || 'cfsm'
    hasLegacyPassword.value = Boolean(s.app_password)

    for (const k of ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
      form[k] = s[k] || ''
      form[`${k}_name`] = s[`${k}_name`] || form[`${k}_name`]
    }

    changePassword.value = !form.password_configured
    baseline.value = serializeSettings()
    emit('settings-loaded', { settings: s })
  } finally {
    loading.value = false
  }
}

const invalidImage = key => form[key] !== '' && !safeImageUrl(form[key])
function imageError(key) {
  jumpToSetting(key, 'display')
  showAdminToast(t('imageUrlError'), 'error')
}
function bucketError() {
  mode.value = 'static'
  jumpToSetting('static_visitor_r2_bucket', 'cloudflare')
  showAdminToast(t('svInvalidBucket'), 'error')
}

const queryD1 = async () => {
  if (d1Loading.value || !canQueryQuota.value) return
  const checked = report.value
  d1Loading.value = true
  try {
    const res = await adminPost({
      action: 'd1_usage'
    }, props.apiIndex)
    if (disposed || report.value !== checked) return
    if (res.error || !res.data?.usage) {
      d1Usage.value = null
      showAdminToast(zh.value ? '额度实查失败，请检查登录状态和网络后重试' : 'Usage query failed. Check your session and network, then retry.', 'error')
      return
    }
    d1Usage.value = res.data.usage
  } finally {
    d1Loading.value = false
  }
}

const serializeSettings = () => {
  const normalizedSecurity = Object.fromEntries(
    Object.entries(security).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v])
  )
  const settingsPayload = {
    ...normalizedSecurity,
    cf_dns_enabled:String(form.cf_dns_enabled),cf_dns_notify:String(form.cf_dns_notify),
    ...publication,
    site_title: form.site_title,
    preferred_theme: form.preferred_theme,
    default_language: form.default_language,
    admin_theme: form.admin_theme || 'builtin',
    custom_bg: form.custom_bg,
    custom_bg_mobile: form.custom_bg_mobile,
    favicon: form.favicon,
    custom_head: form.custom_head,
    custom_script: form.custom_script,
    csp_static: form.csp_static,
    csp_api: form.csp_api,
    csp_frame_ancestors: form.csp_frame_ancestors,
    theme_options: { fields: { ...appearance }, extra: form.theme_options },
    is_public: form.is_public ? 'true' : 'false',
    auto_discovery: form.auto_discovery ? 'true' : 'false',
    show_price: form.show_price ? 'true' : 'false',
    show_expire: form.show_expire ? 'true' : 'false',
    show_tf: form.show_tf ? 'true' : 'false',
    show_three_net_details: form.show_three_net_details ? 'true' : 'false',
    resource_alert_rules: JSON.parse(JSON.stringify(form.resource_alert_rules)),
    wss_report_enabled: form.wss_report_enabled ? 'true' : 'false',
    frontend_ws_timeout_minutes: String(Math.max(0, Number(form.frontend_ws_timeout_minutes) || 0)),
    notification_timezone: form.notification_timezone.trim() || 'Asia/Shanghai',
    tg_notify: String(form.tg_notify || '0'),
    notification_channels: form.notification_channels.map(ch => ({ ...ch, config: { ...ch.config } })),
    notification_language: form.notification_language,
    expire_reminder: String(form.expire_reminder || '0'),
    expire_notification_time: String(form.expire_notification_time || '12'),
    traffic_alert_threshold: String(Math.max(0, Math.min(100, Number(form.traffic_alert_threshold) || 0))),
    notification_template: form.notification_template,
    // Token 与 Turnstile 由独立动作持久化。
    visitor_only_hosts: form.visitor_only_hosts,
    username: form.username.trim(),
    ua: form.ua.trim() || 'cfsm',
    custom_ct_name: form.custom_ct_name, custom_ct: form.custom_ct,
    custom_cu_name: form.custom_cu_name, custom_cu: form.custom_cu,
    custom_cm_name: form.custom_cm_name, custom_cm: form.custom_cm,
    custom_bd_name: form.custom_bd_name, custom_bd: form.custom_bd,
    node_1_name: form.node_1_name, node_1: form.node_1,
    node_2_name: form.node_2_name, node_2: form.node_2,
    node_3_name: form.node_3_name, node_3: form.node_3,
    node_4_name: form.node_4_name, node_4: form.node_4
  }
  if (changePassword.value && form.password) settingsPayload.password = form.password
  return settingsPayload
}

const dirty = computed(() => Boolean(baseline.value && (cleanup.value || emailDraft.value || agentDraft.value || visitorDraft.value.trim() || hostDraft.value.trim() || JSON.stringify(serializeSettings()) !== JSON.stringify(baseline.value))))
function beforeUnload(event) {
  if (!settingsDirty.value) return
  event.preventDefault()
  event.returnValue = ''
}
watch(() => dirty.value || (baseline.value && (form.cloudflare_token !== savedToken.value || !!form.confirm_password)), value => {
  settingsDirty.value = !!value
  if (typeof window === 'undefined') return
  if (value) window.addEventListener('beforeunload', beforeUnload)
  else window.removeEventListener('beforeunload', beforeUnload)
}, { flush: 'sync' })
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload)
  settingsDirty.value = false
})
const accountError = (key, field) => {
  showAdminToast(t(key), 'error')
  jumpToSetting(field, '', 'account')
}
const errors = {
  invalidHost: ['请输入合法域名，面板列表仅支持逗号分隔的纯域名', 'Use valid hostnames and a comma-separated panel list'],
  sameHost: ['上报域不能与面板域相同', 'Report and panel hosts must differ'],
  invalidPath: ['路径须为 8–128 位字母、数字、斜杠、下划线或连字符，避开系统保留路径', 'Use 8–128 URL-safe characters outside reserved paths'],
  invalidZone: ['请检查 Zone ID 格式', 'Check the Zone ID format'],
  invalidToken: ['令牌须为 1–256 个可见 ASCII 字符且不含空格', 'Use up to 256 visible ASCII characters without spaces']
}
async function clearLegacyPassword() {
  if (!hasLegacyPassword.value || saving.value || loading.value) return
  const site = props.apiIndex
  if (!await confirmDialog.value.confirm(t('clearOld'), panel, t('oldWarning'))) return
  if (disposed || site !== props.apiIndex || saving.value || !hasLegacyPassword.value) return
  saving.value = true
  try {
    const res = await saveChangedSettings({ app_password: '' }, site)
    if (disposed || site !== props.apiIndex) return
    if (res.error || !res.data?.success) return showAdminToast(res.error || t('loadError'), 'error')
    hasLegacyPassword.value = false
    showAdminToast(t('settingsSavedToast'), 'success')
  } catch {
    showAdminToast(t('loadError'), 'error')
  } finally {
    saving.value = false
  }
}
async function signOutAll() {
  if (saving.value || loading.value || dirty.value || !form.password_configured) return
  const site = props.apiIndex
  if (!await confirmDialog.value.confirm(t('forceLogout'), panel, t('helpJWT'), 'LOGOUT')) return
  if (disposed || site !== props.apiIndex || dirty.value || saving.value) return
  saving.value = true
  try {
    const res = await saveChangedSettings({ jwt_secret: createSessionSecret() }, site)
    if (res.error || !res.data?.success) return showAdminToast(res.error || t('loadError'), 'error')
    if (!disposed) await appState.onAdminLogout()
  } catch {
    showAdminToast(t('loadError'), 'error')
  } finally {
    saving.value = false
  }
}

const saveAllSettings = async () => {
  if (saving.value || checking.value || loading.value || !baseline.value || conflict.value) return
  const badImage = imageFields.find(invalidImage)
  if (badImage) return imageError(badImage)
  if (!validBucket(publication.static_visitor_r2_bucket)) return bucketError()
  for(const [tags,draft,id] of [[agentTags,agentDraft,'agent_report_host'],[emailTags,emailDraft,'cf_access_enabled']]){
    if(draft.value.trim()&&!tags.value?.commitDraft()){jumpToSetting(id,'cloudflare');return}
  }
  if (visitorDraft.value.trim()) {
    if (visitorTags.value?.commitDraft()) await nextTick()
    if (visitorDraft.value.trim()) {
      jumpToSetting('visitor_only_hosts', 'cloudflare')
      return showAdminToast(t('invalid_visitor_only_host'), 'error')
    }
  }
  if (!visitorPolicy.value.ok) {
    jumpToSetting('visitor_only_hosts', 'cloudflare')
    return showAdminToast(t(visitorPolicy.value.code), 'error')
  }
  if (hostDraft.value.trim()) {
    if (edge.value?.commitDraft()) await nextTick()
    if (hostDraft.value.trim()) {
      showAdminToast(t('invalidHostDraft'), 'error')
      jumpToSetting('cf_waf_panel_hosts', 'cloudflare')
      return
    }
  }
  if (!dirty.value) return
  if (security.cf_access_enabled && security.cf_waf_panel_hosts && !security.cf_waf_panel_hosts.split(',').includes(panel)) {
    security.cf_waf_panel_hosts=[panel,extraHosts.value].filter(Boolean).join(',')
  }
  if (!form.password_configured && !(changePassword.value && form.password)) return accountError('passwordNeeded', 'password')
  if (changePassword.value && form.password !== form.confirm_password) return accountError('passwordMismatch', 'password')
  if (!form.username.trim() && baseline.value.username) return accountError('helpUsername', 'username')
  saving.value = true
  try {
    const settings = changedSettings(baseline.value, serializeSettings(), panel)
    const invalid = settings.notification_channels?.find(ch => ch.enabled && !checkChannelDraft(ch).valid)
    if (invalid) {
      jumpToSetting('notif_channels', 'notifications')
      showAdminToast(invalid.name + ' · ' + checkChannelDraft(invalid).error, 'error')
      return
    }
    unifyCredentials(settings, { legacy: legacy.value, cleanup: cleanup.value, hasToken: !!savedToken.value })
    if (['notification_channels', 'tg_notify', 'expire_reminder', 'resource_alert_rules'].some(key => key in settings) &&
        !hasConfiguredNotificationChannel.value && (Number(form.tg_notify) > 0 ||
          Number(form.expire_reminder) > 0 || form.resource_alert_rules.length)) {
      jumpToSetting('notif_channels', 'notifications')
      showAdminToast(t('notifActiveRules'), 'error')
      return
    }
    if (settings.resource_alert_rules?.some(rule => {
      const connection = rule.metric.endsWith('Conn')
      const limit = connection ? 10000000 : rule.metric.startsWith('net') ? 100000 : 100
      return !(Number(rule.threshold) > 0 && Number(rule.threshold) <= limit) ||
        (connection && !Number.isInteger(Number(rule.threshold))) ||
        !Number.isInteger(Number(rule.intervalMinutes)) || rule.intervalMinutes < 5 || rule.intervalMinutes > 10
    })) {
      jumpToSetting('resource_alert_rules', 'notifications')
      showAdminToast(t('invalidRule'), 'error')
      return
    }
    if ('theme_options' in settings) {
      const { fields, extra } = settings.theme_options
      const extensions = JSON.parse(extra.trim() || '{}')
      if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) throw new SyntaxError()
      settings.appearance_options = { theme_options: { ...extensions, ...fields, defaultShowWorldMap: fields.showWorldMap } }
      delete settings.theme_options
    }
    if (!Object.keys(settings).length) {
      baseline.value = serializeSettings()
      return
    }
    const customCode = ['custom_head', 'custom_script', 'csp_api', 'csp_static', 'csp_frame_ancestors'].some(key => key in settings)
    if (customCode) settings.csp_admin_frame_ancestors = ''
    const risks = [
      customCode && t('codeRisk'),
      settings.cf_access_skip_password === 'true' && (zh.value?'通过 Access 验签的管理员可免输本地密码。':'Verified Access users can skip the local password.'),
      security.cf_access_app_id && Object.keys(settings).some(k=>k.startsWith('cf_access_')||k==='cf_waf_panel_hosts') && (zh.value?'请确认当前管理员仍可登录，并在保存后重新同步 Access。':'Keep your own login authorized and sync Access after saving.'),
      settings.auto_discovery === 'true' && t('discoveryRisk'),
      legacy.value && 'cf_dns_token' in settings && t('legacyHint'),
      settings.is_public === 'false' && t('privateRisk'),
      (settings.username || settings.password) && t('reviewLogin'),
      settings.agent_ws_require_handshake_auth === 'true' && t('help_agent_ws_require_handshake_auth'),
      settings.agent_report_host_only === 'true' && t('help_agent_report_host_only'),
      settings.agent_allow_legacy_update === 'false' && t('help_agent_allow_legacy_update')
    ].filter(Boolean)
    if (risks.length && !await confirmDialog.value.confirm(t('settingsSaveAllBtn'), panel, risks.join('\n'))) return
    const res = await saveChangedSettings(settings, props.apiIndex)
    if (disposed) return
    if (res.error || !res.data || res.data.success === false || res.data.error) {
      const code = res.data?.code || res.data?.error || (typeof res.code === 'string' ? res.code : res.error)
      if (code === 'settings_conflict') {
        conflict.value = 'settingsConflict'
        return showAdminToast(t('settingsConflict'), 'error')
      }
      if (code === 'rollback_required') {
        conflict.value = 'svRollbackConflict'
        await refreshBinding()
        if (disposed) return
        mode.value = 'static'
        jumpToSetting('cf_static', 'cloudflare')
        return showAdminToast(t('svRollbackConflict'), 'error')
      }
      if (code === 'invalid_image_url') {
        const target = imageFields.find(key => res.message?.endsWith(' ' + key)) || imageFields.find(key => key in settings)
        return imageError(target || 'favicon')
      }
      if (code === 'invalid_bucket' || code === 'invalid_static_r2_bucket') return bucketError()
      if (staticError(code) && !code.startsWith('visitor_host_')) {
        jumpToSetting('cf_static', 'cloudflare')
        return showAdminToast(t(staticError(code)), 'error')
      }
      if (['invalid_visitor_only_host', 'visitor_host_self_lockout', 'visitor_host_conflict', 'visitor_host_requires_public'].includes(code)) {
        visitorServerError.value = code
        jumpToSetting('visitor_only_hosts', 'cloudflare')
        return showAdminToast(t(code), 'error')
      }
      const field = res.data?.field || res.field
      const target = settingErrorTarget(res)
      if (field && Object.hasOwn(security, field)) jumpToSetting(field, 'cloudflare')
      else if (target) jumpToSetting(...target)
      showAdminToast(res.message || res.data?.message || res.error || res.data?.error || t('loadError'), 'error')
      return
    }
    showAdminToast(t('settingsSavedToast'), 'success')
    const draftToken = form.cloudflare_token !== savedToken.value ? form.cloudflare_token : null
    const publicationDraft = mode.value
    const shieldDraft = [login.value,globalShield.value]
    await loadSettings()
    if (!bound.value && security.visitor_host_mode === 'dedicated') mode.value = publicationDraft
    ;[login.value,globalShield.value] = shieldDraft
    if (draftToken !== null && !disposed) form.cloudflare_token = draftToken
    if (settings.appearance_options && !disposed) {
      const options = settings.appearance_options.theme_options
      updateCachedThemeOptions(options, props.apiIndex)
      if (props.apiIndex === 0) {
        applyServerThemeOptions(options)
        applyServerClientDefaults(options)
        applyServerPerfDefaults(options)
      }
    }
  } catch (err) {
    if (err instanceof SyntaxError) jumpToSetting('theme_extra', 'display')
    if (err.field) jumpToSetting(err.field, 'cloudflare')
    const message = errors[err.message]?.[currentLang.value === 'zh' ? 0 : 1]
    showAdminToast(err instanceof SyntaxError ? 'Invalid theme_options JSON' : message || err.message, 'error')
  } finally {
    saving.value = false
  }
}

const route = useRoute()
const router = useRouter()
const zh = computed(() => currentLang.value === 'zh')
const emailPlaceholder = computed(() => zh.value ? '继续添加管理员邮箱…' : 'Add admin email…')
const counts = ref(null)
const agentTags = ref(),
  agentDraft = ref(''),
  emailTags = ref(),
  emailDraft = ref('')
const mode = ref('worker'),
  login = ref(false),
  globalShield = ref(false)
const accessOpen = ref(false)
const shieldOpen = ref(false)
watch(() => security.cf_access_enabled, enabled => { accessOpen.value = !!enabled })
watch(login, enabled => { if (enabled) shieldOpen.value = true })
const extraHosts = computed({
  get: () =>
    security.cf_waf_panel_hosts
      .split(',')
      .filter((h) => h && h !== panel)
      .join(','),
  set: (v) => (security.cf_waf_panel_hosts = [...new Set([panel, ...v.split(',').filter(Boolean)])].join(','))
})
function routing(s, staticMode, adminTs, visitorTs, dns) {
  const keys = [
    ...Object.keys(security),
    ...Object.keys(publication),
    'visitor_only_hosts',
    'ua',
    'auto_discovery',
    'is_public'
  ]
  return {
    ...Object.fromEntries(keys.map((k) => [k, s[k]])),
    static_visitor_mode: staticMode,
    extraAdmin: s.cf_waf_panel_hosts.split(',').some((h) => h && h !== panel),
    panel,
    login: adminTs,
    global: visitorTs,
    cf_dns_enabled: dns
  }
}
const draft = computed(() =>
  routing(
    {
      ...security,
      ...publication,
      ua: form.ua,
      visitor_only_hosts: form.visitor_only_hosts,
      is_public: String(form.is_public),
      auto_discovery: String(form.auto_discovery)
    },
    mode.value,
    login.value,
    globalShield.value,
    form.cf_dns_enabled
  )
)
const saved = computed(() =>
  routing(
    baseline.value,
    baseline.value.static_visitor_mode,
    turnstileOn.value,
    form.turnstile_enabled,
    baseline.value.cf_dns_enabled === 'true'
  )
)
const plan = computed(() => routePlan(draft.value))
const granted = computed(() => healthCards.value.filter(card => card.ready).length)
const pendingSummary = computed(() => {
  const counts = new Map()
  for (const card of healthCards.value) {
    if (!card.ready) counts.set(card.status, (counts.get(card.status) || 0) + 1)
  }
  return [...counts].map(([key, count]) => count + ' × ' + t(key)).join(' / ')
})
const actionProps = computed(() => ({ apiIndex: props.apiIndex, dirty: dirty.value || saving.value || checking.value }))
const bound = computed(() => binding.value ? publishedHosts.value.length > 0 : baseline.value?.static_visitor_mode === 'static')
const hostModes = computed(() => [
  { value: 'dedicated', label: zh.value ? '独立 Host ☆ 建议' : 'Dedicated Host ☆' },
  { value: 'follow_admin', label: zh.value ? '跟随管理侧 Host' : 'Follow Admin', icon: 'tabler:arrow-up-right' }
])
function changeVisitor(value) {
  if (bound.value && value === 'follow_admin') return showAdminToast(t('svRollbackRequired'), 'error')
  if (value === 'follow_admin' && !validBucket(publication.static_visitor_r2_bucket)) return bucketError()
  security.visitor_host_mode = value
  if (value === 'follow_admin') {
    form.visitor_only_hosts = visitorDraft.value = ''
    mode.value = 'worker'
  }
}
function changeVisitorMode(value) {
  if (bound.value && value === 'worker') return showAdminToast(t('svRollbackRequired'), 'error')
  mode.value = value
}
function changeAgent(value) {
  security.agent_host_mode = value
  if (value === 'follow_admin') {
    security.agent_report_hosts = security.agent_report_host = agentDraft.value = ''
    security.agent_report_host_only = false
  }
}
function updateAgent(value) {
  security.agent_report_hosts = value
  security.agent_report_host = value.split(',')[0]
  if (!value) security.agent_report_host_only = false
}
function validEmail(value) {
  try {
    return !!normalizeSecuritySettings({ cf_access_emails: [security.cf_access_emails, value].filter(Boolean).join(',') })
      .cf_access_emails
  } catch {
    return false
  }
}
watch([() => security.cf_access_enabled, report], ([enabled, r]) => {
  if (enabled && !security.cf_access_team_domain && r?.accessTeamDomain) security.cf_access_team_domain = r.accessTeamDomain
})
function applyAccess(data) {
  const patch = {
    cf_access_enabled: !!data.appId,
    cf_access_app_id: data.appId || '',
    cf_access_aud: data.aud || '',
    cf_access_team_domain: data.teamDomain || security.cf_access_team_domain
  }
  Object.assign(security, patch)
  baseline.value = { ...baseline.value, ...patch }
}
async function applyShield() {
  if (dirty.value) return showAdminToast(t('need_save'), 'error')
  if (locked.value || !matrix.value.gates.turnstile.ready) return openWizard('turnstile')
  includeVisitorHosts.value = globalShield.value && !plan.value.r2
  if (login.value) await setup(includeVisitorHosts.value ? 'global' : 'login')
  else if (turnstileOn.value) await toggleTurnstile(false)
  login.value = turnstileOn.value
  globalShield.value = form.turnstile_enabled
}
watch(
  activeSettingsSection,
  async (section) => {
    if (section !== 'cloudflare' || counts.value) return
    const { data } = await adminPost({ action: 'list' }, props.apiIndex)
    if (Array.isArray(data?.servers)) {
      const rows = data.servers
      counts.value = {
        actualServerCount: rows.length,
        publicServerCount: rows.filter((r) => !isTrue(r.is_hidden)).length,
        dailyReports: rows.reduce((n, r) => n + 86400 / (Number(r.report_interval) || 60), 0)
      }
    }
  },
  { immediate: true }
)
watch(
  () => route.query.focus,
  () => {
    const { focus, ...query } = route.query
    const entry = settingsCatalog.find((item) => item.id === focus && item.section && item.badgeType !== 'page')
    if (entry) {
      jumpToSetting(entry.id, entry.section)
      router.replace({ query: { ...query, section: entry.section } })
    }
  },
  { immediate: true }
)
onMounted(loadSettings)
const contentWidth = computed(() =>
  activeAdminTab.value === 'settings' && activeSettingsSection.value === 'cloudflare' ? 'max-w-[1280px]' : 'max-w-[880px]'
)
const healthCards = computed(() => Object.keys(allPermissions).map(key => {
  const status = report.value?.capabilities?.[key]?.status
  const ready = status === 'ok'
  const denied = status === 'denied'
  const detail = {
    missing: 'probeOptional', not_enabled: 'probeInactive', error: 'status_error',
    invalid_zone: 'status_invalid_zone', blocked_by_zone: 'status_blocked_by_zone',
    missing_account_id: 'status_missing_account_id', 'missing_token': 'status_missing_token'
  }[status]
  return {
    key, ready,
    icon: ready ? 'tabler:check' : denied ? 'tabler:x' : 'tabler:alert-triangle',
    status: ready ? 'status_ok' : denied ? 'probeDenied' : detail || 'probePending',
    color: ready ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      : denied ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
      : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
  }
}))
</script>

<template>
  <div class="settings-page flex min-h-[calc(100vh-56px)] supports-[height:100dvh]:min-h-[calc(100dvh-56px)] flex-col">
    <div :inert="saving || loading" :class="contentWidth" class="mx-auto w-full flex-1 space-y-4 px-3 py-5 pb-12 sm:px-6">
      <div v-if="loading && !baseline" class="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
        <Icon icon="tabler:loader-2" width="18" height="18" class="animate-spin text-emerald-500" />
        <span>{{ t('loading') }}</span>
      </div>

      <div v-else-if="!baseline" class="py-16 text-center text-sm">{{ t('loadError') }}</div>
      <template v-else>
        <AdminAccountView v-if="activeAdminTab === 'account'" v-model:change-password="changePassword" :has-legacy-password="hasLegacyPassword" @clear-legacy="clearLegacyPassword" :dirty="dirty" @sign-out-all="signOutAll" :form="form" :api-index="apiIndex" />
        <template v-else-if="activeSettingsSection === 'display'">
          <div>
            <h1 class="text-xl font-bold tracking-tight text-foreground">{{ t('navSettingsDisplay') }}</h1>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('settingsTimezoneTip') }}</p>
          </div>
          <CollapsibleSection id="display_basic" default-open icon="tabler:palette" :title="t('displayBasic')" :subtitle="t('displayBasicSub')">
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label class="mb-1.5 block font-medium text-foreground">{{ t('settingsSiteTitle') }}</label>
                <input v-model="form.site_title" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground focus:border-emerald-500 focus:outline-none">
              </div>
              <div>
                <label class="mb-1.5 block font-medium text-foreground">{{ t('settingsTimezone') }}</label>
                <input v-model.trim="form.notification_timezone" type="text" placeholder="Asia/Shanghai" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
              </div>
            </div>
            <div data-setting-id="favicon">
              <label class="block font-medium text-foreground">
                {{ t('settingsFavicon') }}
                <input v-model="form.favicon" type="text" placeholder="https://..." class="setting-input" :aria-invalid="invalidImage('favicon')">
              </label>
              <p class="hint">{{ t('imageUrlHint') }}</p>
              <p v-if="invalidImage('favicon')" role="alert" class="text-xs text-rose-700 dark:text-rose-300">{{ t('imageUrlError') }}</p>
            </div>

            <!-- Segmented Pills replacing short dropdowns -->
            <div
              data-setting-id="display_modes"
              class="space-y-4 border-t border-border/60 pt-4"
              :class="highlightRing('display_modes')"
            >
              <div class="flex flex-wrap items-center justify-between gap-3">
                <label class="font-medium text-foreground">{{ t('settingsDefaultTheme') }}</label>
                <SegmentedControl
                  v-model="form.preferred_theme"
                  :options="[
                    { value: 'auto', label: 'Auto' },
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' }
                  ]"
                />
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3">
                <label class="font-medium text-foreground">{{ t('settingsDefaultLang') }}</label>
                <SegmentedControl
                  v-model="form.default_language"
                  :options="[
                    { value: 'auto', label: 'Auto' },
                    { value: 'zh', label: '简体中文' },
                    { value: 'en', label: 'English' },
                  ]"
                />
              </div>
            </div>

            <div
              data-setting-id="display_switches"
              class="grid grid-cols-1 gap-2.5 border-t border-border/60 pt-4 sm:grid-cols-2"
              :class="highlightRing('display_switches')"
            >
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowPrice') }}</span>
                <Switch v-model="form.show_price" />
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowExpire') }}</span>
                <Switch v-model="form.show_expire" />
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowTf') }}</span>
                <Switch v-model="form.show_tf" />
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowThreeNet') }}</span>
                <Switch v-model="form.show_three_net_details" />
              </label>
            </div>
          </CollapsibleSection>
          <CollapsibleSection id="theme_options" default-open :title="t('visitorDefaults')" :badge="t(appearance.defaultViewMode === 'card' ? 'viewCard' : 'viewList')">
            <div>
              <p class="mb-2">{{ t('defaultViewModeLabel') }}</p>
              <SegmentedControl v-model="appearance.defaultViewMode" :aria-label="t('defaultViewModeLabel')"
                :options="[{ value: 'list', label: t('viewList') }, { value: 'card', label: t('viewCard') }]" />
            </div>
            <label class="flex items-center gap-2"><Switch v-model="appearance.showWorldMap" />{{ t('defaultWorldMapLabel') }}</label>
            <label class="flex items-center gap-2"><Switch v-model="appearance.alertEnabled" />{{ t('alertEnabledLabel') }}</label>
            <template v-if="appearance.alertEnabled">
              <label class="block">{{ t('alertTitleLabel') }}<input v-model="appearance.alertTitle" class="setting-input"></label>
              <label class="block">{{ t('alertContentLabel') }}<textarea v-model="appearance.alertContent" class="setting-input" rows="3" /></label>
            </template>
            <label v-for="field in ['icpNumber', 'policeNumber']" :key="field" class="block">
              {{ t(field + 'Label') }}<input v-model.trim="appearance[field]" class="setting-input">
            </label>
            <label v-if="appearance.policeNumber" class="block">{{ t('policeNumberLabel') }} URL
              <input v-model.trim="appearance.policeUrl" class="setting-input" type="url">
            </label>
          </CollapsibleSection>
          <CollapsibleSection id="display_wss" icon="tabler:bolt" :title="t('displayAdvanced')" :subtitle="t('displayAdvancedSub')"
            :tone="form.wss_report_enabled ? 'on' : 'neutral'" :badge="form.wss_report_enabled ? 'WSS' : t('stateOff')">
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-semibold text-foreground">{{ t('settingsWssEnabled') }}</span>
                <Switch v-model="form.wss_report_enabled" />
              </label>

              <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label class="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
                      <span>{{ t('settingsWsTimeout') }}</span>
                    </label>
                    <input
                      v-model.number="form.frontend_ws_timeout_minutes"
                      data-setting-id="frontend_ws_timeout_minutes"
                      type="number"
                      min="0"
                      max="1440"
                      class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"
                    >
                    <p class="hint">{{ t('helpTimeout') }}</p>
                  </div>
              </div>
          </CollapsibleSection>
          <CollapsibleSection id="display_assets" icon="tabler:photo" :title="t('displayAssets')" :subtitle="t('displayAssetsSub')"
            :badge="form.custom_bg || form.custom_bg_mobile || form.custom_script || form.custom_head || form.csp_static || form.csp_api || form.csp_frame_ancestors || (hasExternalTheme && form.theme_options !== '{}') ? t('customized') : t('stateDefault')">
            <div class="space-y-3">
              <div v-for="item in [
                { field: 'custom_bg', label: t('settingsBgDesktop') },
                { field: 'custom_bg_mobile', label: t('settingsBgMobile') },
              ]" :key="item.field" :data-setting-id="item.field">
                <label class="block font-medium text-foreground">
                  {{ item.label }}
                  <input v-model="form[item.field]" type="text" placeholder="https://..." class="setting-input" :aria-invalid="invalidImage(item.field)">
                </label>
                <p class="hint">{{ t('imageUrlHint') }}</p>
                <p v-if="invalidImage(item.field)" role="alert" class="text-xs text-rose-700 dark:text-rose-300">{{ t('imageUrlError') }}</p>
              </div>
            </div>

            <p v-if="hasExternalResource(form)" class="notice">{{ t('externalCsp') }}</p>
            <div class="grid grid-cols-1 gap-4 border-t border-border/60 pt-4">
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCspStatic') }}</label><input v-model="form.csp_static" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"><p class="hint">{{ t('helpCsp') }}</p></div>
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCspApi') }}</label><input v-model="form.csp_api" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"><p class="hint">{{ t('helpCsp') }}</p></div>
            </div>
            <div
              data-setting-id="csp_frame_ancestors"
              class="grid grid-cols-1 gap-4 rounded-xl border border-border/70 bg-muted/25 p-3.5"
              :class="highlightRing('csp_frame_ancestors')"
            >
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('settingsCspFrameAncestors') }}</label>
                <input
                  v-model="form.csp_frame_ancestors"
                  type="text"
                  placeholder="https://panel.example.com"
                  class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"
                >
                <p class="hint">{{ t('helpFrame') }}</p>
                <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('settingsCspFrameAncestorsHint') }}</p>
              </div>
            </div>
            <div v-if="hasExternalTheme"><label class="mb-1 block font-medium text-foreground">{{ t('extraOptions') }}</label><textarea data-setting-id="theme_extra" v-model="form.theme_options" rows="3" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
            <div class="grid grid-cols-1 gap-4">
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCustomHead') }}</label><textarea v-model="form.custom_head" rows="2" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCustomScript') }}</label><textarea v-model="form.custom_script" rows="2" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
            </div>
          </CollapsibleSection>
        </template>

        <template v-else-if="activeSettingsSection === 'notifications'">
          <div>
            <h1 class="text-xl font-bold tracking-tight text-foreground">{{ t('navSettingsNotifications') }}</h1>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('notifPageSubtitle') }}</p>
          </div>
          <CollapsibleSection id="notif_channels" default-open icon="tabler:bell" :title="t('notifStep1Title')" :subtitle="t('channelSub')"
            :tone="hasConfiguredNotificationChannel ? 'on' : 'warning'" :badge="t(hasConfiguredNotificationChannel ? 'notifChannelReady' : 'notifChannelMissing')">
            <NotificationChannelsEditor v-model="form.notification_channels" :saved="baseline?.notification_channels" :api-index="apiIndex"
              :context="{ notification_language: form.notification_language, notification_timezone: form.notification_timezone, notification_template: form.notification_template }" />
          </CollapsibleSection>
          <CollapsibleSection id="alert_policy" v-bind="channelGate" icon="tabler:bell-ringing" :title="t('notifStep2Title')" :subtitle="t('alertSub')"
            :badge="hasConfiguredNotificationChannel ? form.traffic_alert_threshold + '%' : t('notifChannelMissing')" :tone="hasConfiguredNotificationChannel ? 'neutral' : 'warning'">
              <LockedControlGuard
                :locked="!hasConfiguredNotificationChannel"
                :reason="t('notifLockNeedChannel')"
                :action-label="t('goChannels')" :action="() => jumpToSetting('notif_channels')"
              >
                <div class="space-y-5">
                  <!-- Numeric Alert Thresholds -->
                  <div
                    data-setting-id="notif_rules"
                    class="grid grid-cols-1 items-end gap-4 sm:grid-cols-3"
                    :class="highlightRing('notif_rules')"
                  >
                    <div>
                      <label class="mb-1.5 flex min-h-8 items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsOfflineNotify') }}</span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model="form.tg_notify" type="number" min="0" max="30" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                    <div>
                      <label class="mb-1.5 flex min-h-8 items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsExpireReminder') }}</span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model="form.expire_reminder" type="number" min="0" max="365" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                    <div>
                      <label class="mb-1.5 flex min-h-8 items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsTrafficThreshold') }}</span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model.number="form.traffic_alert_threshold" type="number" min="0" max="100" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                  </div>
                  <p class="hint">{{ t('helpTraffic') }}</p>

                  <!-- Sub-dependent: Daily Expire Notification Time (depends on expire_reminder > 0!) -->
                  <LockedControlGuard
                    :locked="hasConfiguredNotificationChannel && !expireReminderEnabled"
                    :reason="t('notifLockNeedExpireDays')"
                  >
                    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                      <div>
                        <label class="flex items-center gap-1.5 font-medium text-foreground">
                          <span>{{ t('settingsExpireTime') }}</span>
                          <Icon v-if="!expireReminderEnabled || !hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                        </label>
                      </div>
                      <select v-model="form.expire_notification_time" :aria-label="t('settingsExpireTime')"
                        class="cf-select h-9 w-28 rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                        <option v-for="n in 24" :key="n" :value="String(n - 1)">{{ String(n - 1).padStart(2, '0') }}:00</option>
                      </select>
                      <p class="hint">{{ t('helpExpiry') }}</p>
                    </div>
                  </LockedControlGuard>
                </div>
              </LockedControlGuard>
          </CollapsibleSection>
          <CollapsibleSection id="notif_lang_template" v-bind="channelGate" icon="tabler:language"
            :title="t('messageFormat')" :badge="form.notification_language">
            <LockedControlGuard :locked="!hasConfiguredNotificationChannel" :reason="t('notifLockNeedChannel')"
              :action-label="t('goChannels')" :action="() => jumpToSetting('notif_channels')">
              <div class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <label class="font-medium text-foreground">{{ t('settingsNotifyLang') }}</label>
                  <SegmentedControl
                    v-model="form.notification_language"
                    :options="[
                      { value: 'zh', label: '简体中文' },
                      { value: 'zh-TW', label: '繁體中文' },
                      { value: 'en', label: 'English' },
                      { value: 'ja', label: '日本語' }
                    ]"
                  />
                </div>

                <div>
                  <label class="mb-1.5 block font-medium text-foreground">{{ t('settingsNotifyTemplate') }}</label>
                  <textarea v-model="form.notification_template" rows="3" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" />
                  <p class="hint">{{ t('helpTemplate') }}</p>
                  <p class="mt-2 text-xs text-muted-foreground">{{ t('templateVars') }}</p>
                  <code v-pre class="block leading-6 wrap-anywhere">{{emoji}} {{event}} {{message}} {{time}} {{title}} {{client}} {{clients}} {{count}}</code>
                </div>
              </div>
            </LockedControlGuard>
          </CollapsibleSection>
          <ResourceAlertRules v-model="form.resource_alert_rules" :gate="channelGate" />
        </template>

        <template v-else-if="activeSettingsSection === 'cloudflare'">
          <div>
            <h1 class="text-xl font-bold tracking-tight">{{ t('navSettingsCloudflare') }}</h1>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('cfSectionSubtitle') }}</p>
          </div>
          <CloudflareArchitectureDiagram
            :draft="draft"
            :saved="saved"
            :report="report"
            :count="d1Usage?.actualServerCount ?? counts?.actualServerCount"
          />
          <CollapsibleSection id="cf_integrations" default-open icon="tabler:brand-cloudflare" class="routing"
            :title="zh ? 'Cloudflare API · 托管能力' : 'Cloudflare API · Managed services'"
            :badge="report ? 'Token ' + granted + '/' + healthCards.length : savedToken ? t('status_unchecked') : (zh ? '待配置' : 'Not configured')">
            <CollapsibleSection
              id="cf_token_template"
              default-open
              icon="tabler:key"
              :title="t('cfUnifiedCredTitle')"
              :badge="report ? granted + '/' + healthCards.length + ' ' + t('status_ok') : t(savedToken ? 'status_unchecked' : 'apiMissing')"
              :tone="granted === healthCards.length ? 'on' : 'warning'"
            >
              <fieldset :disabled="checking" class="min-w-0 space-y-3">
                <label for="cf-token" class="block">Cloudflare API Token</label>
                <div class="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <SecretField
                    write-only
                    id="cf-token"
                    data-setting-id="cloudflare_token"
                    v-model="form.cloudflare_token"
                    :saved="savedToken"
                    :maxlength="256"
                    :placeholder="t('cfPasteToken')"
                  />
                  <button
                    data-setting-id="cf_token_check"
                    type="button"
                    class="min-h-9 rounded-lg px-4 font-semibold"
                    :class="
                      dirty ? 'action' : 'bg-emerald-600 text-white hover:bg-emerald-800'
                    "
                    @click="verify()"
                  >
                    {{ t(checking ? 'checking' : report && !selection ? 'recheck' : 'verifySave') }}
                  </button>
                </div>
                <p class="hint">{{ t('helpToken') }}</p>
                <p v-if="failure" role="alert" class="notice">{{ failure }}</p>
                <div v-if="selection || accounts.length > 1" data-setting-id="cloudflare_account_id">
                  <label for="account-choice">{{ t('selectAccount') }}</label>
                  <input
                    v-if="accounts.length > 10"
                    v-model="accountSearch"
                    type="search"
                    class="setting-input"
                    :placeholder="t('searchAccount')"
                  />
                  <select
                    id="account-choice"
                    class="setting-input cf-select"
                    :value="form.cloudflare_account_id"
                    @change="verify($event.target.value)"
                  >
                    <option disabled value="">{{ t('selectAccount') }}</option>
                    <option v-for="item in filteredAccounts" :key="item.id" :value="item.id">
                      {{ item.name }} ({{ accountLabel(item.id) }})
                    </option>
                  </select>
                </div>
                <p v-else-if="report && form.cloudflare_account_id" class="inline-block max-w-full rounded-lg bg-muted px-3 py-2">
                  {{ t('boundAccount') }}{{ accounts[0]?.name ? ' · ' + accounts[0].name : '' }} ({{
                    accountLabel(form.cloudflare_account_id)
                  }})
                </p>
                <CollapsibleSection v-if="manual" id="manual_account" icon="tabler:id-badge-2" :title="t('manualAccount')" :subtitle="t('noAccount')">
                  <label class="block"
                    >Cloudflare Account ID
                    <input v-model.trim="manualId" class="setting-input" maxlength="32" autocomplete="off" />
                  </label>
                  <p class="hint">
                    <a :href="cloudflareDashboard" class="inline-flex items-center gap-1 underline" target="_blank" rel="noopener noreferrer"
                      >{{ t('cfDashboard') }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a
                    >
                    · {{ t('accountFormat') }}
                  </p>
                  <button type="button" class="action" @click="verify(manualId)">{{ t('bindAccount') }}</button>
                </CollapsibleSection>
              </fieldset>
              <div v-if="legacy" class="notice space-y-2">
                <p>{{ t('legacyHint') }}</p>
                <label v-if="savedToken" class="flex items-center gap-2"
                  ><StitchCheckbox v-model="cleanup" />{{ t('cleanup') }}</label
                >
              </div>
              <TokenWizard
                :required-keys="plan.required"
                :report="report"
                :target="wizard"
                @open="wizard = ''"
                @close="wizard = null"
              />
              <div class="space-y-2" aria-live="polite">
                <p v-if="checkedTime" class="hint tabular-nums">{{ t('lastChecked') }} {{ checkedTime }}</p>
                <CollapsibleSection id="cf_health" icon="tabler:shield-check" :title="t('healthDetails')">
                  <div class="@container">
                    <div class="grid auto-rows-fr grid-cols-1 @[560px]:grid-cols-2 @[850px]:grid-cols-3 gap-2">
                      <div v-for="card in healthCards" :key="card.key" :data-capability="card.key"
                        class="flex items-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-medium" :class="card.color">
                        <Icon aria-hidden="true" :icon="card.icon" width="15" class="shrink-0" />
                        {{ t('cap_' + card.key) }} · {{ t(card.status) }}
                      </div>
                    </div>
                    <p v-if="healthCards.some(card => card.key === 'accessOrg' && !card.ready)" class="hint mt-2 text-xs">{{ t('manualTeam') }}</p>
                  </div>
                </CollapsibleSection>
                <a
                  v-if="report?.r2NotEnabled"
                  class="inline-flex items-center gap-1 underline"
                  :href="activationLink(form.cloudflare_account_id)"
                  target="_blank"
                  rel="noopener noreferrer"
                  >{{ t('svOpen') }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a
                >
                <p v-if="report?.capabilities?.dns?.ok" class="hint">{{ t('dnsRead') }}</p>
                <div v-if="report && pendingSummary" class="notice flex flex-wrap items-center justify-between gap-2">
                  <span>{{ t('missingKeys', { n: healthCards.length - granted, details: pendingSummary }) }}</span>
                  <button type="button" class="action text-foreground" @click="openWizard()">{{ t('fullToken') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection id="admin_side" default-open icon="tabler:shield" :title="zh ? '01 · 管理侧' : '01 · Admin'"
              :badge="[security.admin_waf_enabled && 'WAF', security.cf_access_enabled && 'Access', login && 'Turnstile'].filter(Boolean).join(' · ') || (zh ? '未启用' : 'Off')">
              <div data-setting-id="cf_waf_panel_hosts" class="space-y-3">
                <strong class="block">{{ zh ? '管理侧域名' : 'Admin hosts' }}</strong>
                <p class="hint">{{ zh ? '这是你登录后台管理服务器的地址。' : 'Use the domain where you sign in to manage servers.' }}</p>
                <p class="flex items-center gap-1.5 font-mono"><Icon aria-hidden="true" icon="tabler:lock" width="15" class="shrink-0 text-muted-foreground" /> {{ panel }}</p>
                <DdnsDomainTagInput
                  ref="edge"
                  v-model="extraHosts"
                  v-model:draft="hostDraft"
                  :validate="normalizeFqdnHost"
                  :label="t('protectedHosts')"
                  :hint="t('helpHosts')"
                  placeholder="admin.example.com"
                />
                <CloudflareAction v-bind="actionProps" side="admin" :hosts="extraHosts || panel" />
              </div>
              <label data-setting-id="admin_waf_enabled"
                ><Switch v-model="security.admin_waf_enabled" /> Edge WAF</label
              >
              <p class="hint">{{ t('edgeHint') }}</p>
              <div
                data-setting-id="cf_waf_rate_limit_enabled"
                v-if="security.admin_waf_enabled"
                class="flex flex-wrap items-center gap-3"
              >
                <label
                  ><Switch v-model="security.cf_waf_rate_limit_enabled" />
                  {{ zh ? '每 IP 10 秒限流' : 'Requests per IP / 10s' }}</label
                >
                <SegmentedControl
                  v-if="security.cf_waf_rate_limit_enabled"
                  v-model="security.cf_waf_rate_limit_10s"
                  aria-label="Rate"
                  :options="['30', '60', '120'].map((value) => ({ value, label: value }))"
                />
              </div>
              <CollapsibleSection id="cf_access_enabled" v-model:open="accessOpen" title="Zero Trust · Cloudflare Access" icon="tabler:lock">
                <template #actions>
                  <Switch label="Zero Trust · Cloudflare Access" v-model="security.cf_access_enabled" @toggle="!security.cf_access_enabled && (emailDraft = '')" />
                </template>
                <p class="hint">
                  {{
                    zh
                      ? '登录后台前先通过 Cloudflare 邮箱验证码，只有白名单邮箱能看到登录框。修改后保存并同步，关闭本地开关仍会保留云端应用。'
                      : 'Only approved emails can pass the Cloudflare email check to see the login page. Save and sync changes. Disabling locally keeps the cloud app.'
                  }}
                </p>
                <div class="cf-collapse-grid" :data-open="security.cf_access_enabled" :inert="!security.cf_access_enabled"><div class="cf-collapse-inner space-y-3">
                  <strong>{{ zh ? '允许管理员邮箱' : 'Allowed administrator emails' }}</strong>
                  <DdnsDomainTagInput
                    data-setting-id="cf_access_emails"
                    ref="emailTags"
                    :validate-list="validEmail"
                    v-model="security.cf_access_emails"
                    v-model:draft="emailDraft"
                    :validate="validEmail"
                    :invalid-label="zh ? '邮箱无效或超过 20 个' : 'Invalid email or over 20 entries'"
                    :label="zh ? '管理员邮箱' : 'Admin emails'"
                    :hint="zh ? '最多 20 个有效邮箱' : 'Up to 20 valid emails'"
                    :placeholder="emailPlaceholder"
                    :more-placeholder="emailPlaceholder"
                  />
                  <p v-if="emailDraft && !validEmail(emailDraft)" class="notice">
                    {{ zh ? '邮箱无效或超过 20 个' : 'Invalid email or over 20 entries' }}
                  </p>
                  <SegmentedControl
                    data-setting-id="cf_access_scope"
                    aria-label="Access scope"
                    v-model="security.cf_access_scope"
                    :options="[
                      { value: 'admin_path', label: '/admin*' },
                      { value: 'whole_host', label: zh ? '整个管理 Host' : 'Whole Host' }
                    ]"
                  />
                  <label class="grid gap-1.5">
                    <span>{{ zh ? '团队域' : 'Team domain' }}</span>
                    <input
                      data-setting-id="cf_access_team_domain"
                      class="setting-input"
                      v-model.trim="security.cf_access_team_domain"
                      placeholder="your-team.cloudflareaccess.com"
                    />
                    <span class="hint">{{ t('manualTeam') }}</span>
                  </label>
                  <label
                    ><Switch data-setting-id="cf_access_skip_password" v-model="security.cf_access_skip_password" />
                    {{ zh ? '通过 Access 后免重输密码' : 'Skip password after Access' }}</label
                  >
                  <p class="hint">
                    {{
                      zh
                        ? 'Tier 2 改密、轮换等高危操作仍需复验本地密码。'
                        : 'Tier 2 changes and rotation still require the local password.'
                    }}
                  </p>
                </div></div>
                <CloudflareAction
                  v-bind="actionProps"
                  :enabled="security.cf_access_enabled"
                  :managed="!!security.cf_access_app_id"
                  @reload="applyAccess"
                />
              </CollapsibleSection>
              <CollapsibleSection id="sec_turnstile" icon="tabler:shield-half" v-model:open="shieldOpen" :title="zh ? 'Turnstile 人机验证' : 'Turnstile'"
                :badge="login ? (zh ? '已开启' : 'On') : (zh ? '未开启' : 'Off')">
                <label
                  ><Switch v-model="login" @toggle="!login && (globalShield = false)" /> Turnstile ·
                  {{ zh ? '管理登录 3 秒盾' : 'Admin login' }}</label
                >
                <p class="hint">
                  {{
                    zh
                      ? 'Cloudflare 免费人机验证可减少脚本撞库和刷页面。启用游客验证也会保护后台登录，请单独点击应用。'
                      : 'This free Cloudflare bot check helps stop automated login attempts and page abuse. Visitor checks include login. Apply separately.'
                  }}
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" class="action" @click="applyShield">{{ zh ? '应用 Turnstile' : 'Apply Turnstile' }}</button>
                  <a class="action" :href="cfTurnstileDashboardUrl" target="_blank" rel="noopener noreferrer">
                    {{ t('cfTurnstileConsoleBtn') }} <Icon aria-hidden="true" icon="tabler:external-link" width="14" />
                  </a>
                </div>
                <p v-if="setupError" class="notice">{{ setupError }}</p>
                <p v-if="turnstileOn" class="hint">
                  Secret · {{ form.turnstile_secret_key }} · {{ form.turnstile_managed_widget?.domains?.join(', ') }}
                </p>
              </CollapsibleSection>
              <SurgeShield :form="security" :is-public="form.is_public" :api-index="apiIndex" :panel="panel" />
            </CollapsibleSection>
            <CollapsibleSection id="visitor_host_mode" default-open icon="tabler:world" :title="zh ? '02 · 游客侧' : '02 · Visitors'"
              :badge="!plan.visitor ? (zh ? '跟随管理侧' : 'Follow admin') : plan.r2 ? (zh ? 'R2 静态' : 'R2 static') : 'Worker SSR'">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="hint">{{ zh ? '游客专用域名（如 status.example.com）只展示监控状态，不能登录或打开后台。无需独立域名时选「跟随管理侧」。' : 'A dedicated host such as status.example.com shows read-only status with no login or admin access. Choose Follow Admin to share the admin host.' }}</p>
                <span :class="form.is_public ? 'signal' : 'notice'">{{
                  form.is_public ? (zh ? '已公开' : 'Public') : zh ? '未公开' : 'Private'
                }}</span>
                <button type="button" v-if="!form.is_public" class="action" @click="jumpToSetting('sec_advanced', '', 'account')">
                  {{ t('enablePublic') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" />
                </button>
              </div>
              <SegmentedControl
                aria-label="Visitor Host"
                :model-value="security.visitor_host_mode"
                :options="hostModes"
                @update:model-value="changeVisitor"
              />
              <template v-if="plan.visitor">
                <div data-setting-id="visitor_only_hosts" class="space-y-3">
                  <strong class="block">{{ t('visitorHosts') }}</strong>
                  <DdnsDomainTagInput
                    ref="visitorTags"
                    :protected-hosts="publishedHosts"
                    :lock-reason="t('svHostLocked')"
                    v-model="form.visitor_only_hosts"
                    v-model:draft="visitorDraft"
                    :validate="normalizeFqdnHost"
                    :label="t('visitorHosts')"
                    placeholder="status.example.com"
                    :hint="t('visitorHint')"
                  />
                  <div v-if="visitorError" role="alert" class="notice space-y-2">
                    <p>{{ t(visitorError) }}</p>
                    <button
                      v-if="visitorError === 'visitor_host_requires_public'"
                      type="button"
                      class="action"
                      @click="jumpToSetting('sec_advanced', '', 'account')"
                    >
                      {{ t('enablePublic') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" />
                    </button>
                  </div>
                </div>

                <div data-setting-id="visitor_mode" class="space-y-3">
                  <SegmentedControl
                    data-focus-anchor
                    aria-label="Visitor mode"
                    :model-value="mode"
                    :options="[
                      { value: 'static', label: zh ? 'R2 静态 ☆ 建议' : 'R2 Static ☆' },
                      { value: 'worker', label: 'Worker SSR' }
                    ]"
                    @update:model-value="changeVisitorMode"
                  />
                  <p class="hint">
                    {{
                      plan.r2
                        ? zh
                          ? '默认每 2 分钟将快照写入 R2 对象存储，静态访问不占 Worker 每日 10 万次免费请求。首次开通需绑定支付方式，存储免费额 10 GB，切回 SSR 前先回退绑定。'
                          : 'Snapshots go to R2 storage every 2 minutes by default. Static reads spare the 100,000 daily free Worker requests. R2 requires a payment method and includes 10 GB of free storage. Roll back before SSR.'
                        : zh
                          ? '实时渲染（SSR）每次访问都消耗一次 Worker 请求，建议启用 WAF 和 Turnstile。'
                          : 'Server rendering (SSR) uses a Worker request per visit. Enable WAF and Turnstile.'
                    }}
                  </p>
                  <StaticVisitorPanel
                    v-if="plan.r2"
                    :server-count="d1Usage?.publicServerCount ?? counts?.publicServerCount ?? 0"
                    :config="publication"
                    :info="binding || {}"
                    :bound="bound"
                    :refresh-binding="refreshBinding"
                    :form="form"
                    :report="report"
                    :dirty="dirty"
                    :locked="locked"
                    :api-index="apiIndex"
                    :checking="checking"
                    :failure="failure"
                    @wizard="openStaticWizard"
                    @check="verify()"
                    @mode="applyPublicationMode"
                  />

                  <CloudflareAction v-else v-bind="actionProps" side="visitor" :hosts="form.visitor_only_hosts" />
                </div>
                <label v-if="!plan.r2" data-setting-id="visitor_waf_enabled"
                  ><Switch v-model="security.visitor_waf_enabled" /> Edge WAF</label
                >
              </template>
              <p v-else class="hint">
                {{
                  zh ? '共用管理域和 Worker，独立域与 R2 静态发布不可用。' : 'Shared Worker and host. R2 requires a dedicated host.'
                }}
              </p>
              <div v-if="!plan.r2" data-setting-id="visitor_turnstile" class="space-y-3">
                <label
                  ><Switch v-model="globalShield" @toggle="globalShield && (login = true)" /> Turnstile ·
                  {{ zh ? '游客 3 秒盾（含管理登录）' : 'Visitors and admin login' }}</label
                >
                <button type="button" class="action" @click="applyShield">{{ zh ? '应用 Turnstile' : 'Apply Turnstile' }}</button>
              </div>
            </CollapsibleSection>
            <CollapsibleSection id="agent_host_mode" default-open icon="tabler:server" :title="zh ? '03 · 节点上报侧' : '03 · Agents'"
              :badge="plan.agent ? (zh ? '独立域' : 'Dedicated') : (zh ? '跟随管理侧' : 'Follow admin')">
              <p class="hint">{{ zh ? '各台 VPS 的探针定时向这里回传 CPU、内存和延迟，无需用浏览器打开。可跟随管理域名，或单独使用 report.example.com。' : 'VPS agents send CPU, memory and latency here. No browser needed. Share the admin host or use report.example.com.' }}</p>
              <SegmentedControl
                aria-label="Agent Host"
                :model-value="security.agent_host_mode"
                :options="hostModes"
                @update:model-value="changeAgent"
              />
              <div v-if="plan.agent" data-setting-id="agent_report_host" class="space-y-3">
                <strong class="block">{{ t('reportHost') }}</strong>
                <DdnsDomainTagInput
                  ref="agentTags"
                  data-setting-id="agent_report_hosts"
                  :model-value="security.agent_report_hosts"
                  @update:model-value="updateAgent"
                  v-model:draft="agentDraft"
                  :label="t('reportHost')"
                  :validate="normalizeFqdnHost"
                  :hint="t('helpHost')"
                  placeholder="ingest.example.com"
                />
                <CloudflareAction v-bind="actionProps" side="agent" :hosts="security.agent_report_hosts" />
              </div>
              <label data-setting-id="agent_waf_enabled"
                ><Switch v-model="security.agent_waf_enabled" /> Edge WAF · Path + UA</label
              >
              <SecurityCenter
                :form="security"
                :is-public="form.is_public"
                :baseline="baseline"
                :integrated="!!savedToken || legacy"
                v-model:ua="form.ua"
                :api-index="apiIndex"
                :panel="panel"
              />
              <CollapsibleSection
                id="auto_discovery" icon="tabler:radar"
                :title="t('discoveryTitle')"
                :badge="t(form.auto_discovery ? 'stateOn' : 'stateOff')"
                :tone="form.auto_discovery ? 'on' : 'neutral'"
              >
                <label
                  class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30"
                >
                  <span class="font-medium text-foreground">{{ t('settingsAutoDiscovery') }}</span>
                  <Switch v-model="form.auto_discovery" />
                </label>
              </CollapsibleSection>

              <EdgeProtection
                :static-mode="bound"
                :form="security"
                :api-index="apiIndex"
                :panel="panel"
                :dirty="dirty"
                :saving="saving"
                :route-gate="gate('workers_routes')"
                :checking="locked"
                :legacy="legacy"
                :visitors="visitorHosts"
              />
            </CollapsibleSection>
            <RulesSummaryPanel :api-index="apiIndex" :dirty="dirty || legacy || checking" :report="report" />
            <CloudflareQuotaPanel
              :draft="draft"
              :usage="d1Usage"
              :counts="counts"
              :busy="d1Loading"
              @upgrade="openWizard('analytics')"
              @refresh="canQueryQuota ? queryD1() : openWizard('analytics')"
            />
            <CollapsibleSection id="cf_dns_enabled" icon="tabler:world-cog" :title="zh ? 'Cloudflare DDNS 自动同步' : 'Cloudflare DDNS sync'">
              <label><Switch v-model="form.cf_dns_enabled" /> {{ t('cfDdnsGlobalTitle') }}</label>
              <p class="hint">{{ t('helpDdns') }}</p>
              <LockedControlGuard
                :locked="!savedChannel"
                :reason="t('notifLockNeedChannel')"
                :action-label="t('goChannels')"
                :action="() => jumpToSetting('notif_channels', 'notifications')"
              >
                <label data-setting-id="cf_dns_notify"
                  ><Switch v-model="form.cf_dns_notify" /> {{ t('cfDdnsNotifyGlobal') }}</label
                >
                <p class="hint">{{ t('helpDdnsNotify') }}</p>
              </LockedControlGuard>
              <button type="button" class="action" @click="emit('go-servers')">{{ t('cfDdnsGoServersBtn') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
            </CollapsibleSection>
          </CollapsibleSection>
        </template>
        <!-- ==================== 5. PING NODES ==================== -->
        <template v-else-if="activeSettingsSection === 'ping'">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 class="text-xl font-bold tracking-tight text-foreground">{{ t('pingNodesTitle') }}</h1>
              <p class="mt-1 text-xs text-muted-foreground">{{ t('pingNodesDesc') }}</p>
            </div>
            <a
              href="https://www.zstaticcdn.com/"
              target="_blank"
              rel="noopener noreferrer"
              :title="t('pingNodesLookupTip')"
              class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
            >
              <Icon icon="tabler:world-search" width="14" height="14" />
              <span>{{ t('pingNodesLookupBtn') }}</span>
              <Icon icon="tabler:external-link" width="12" height="12" class="opacity-75" />
            </a>
          </div>

          <CollapsibleSection id="ping_nodes" default-open icon="tabler:radar-2" :title="t('navSettingsPing')" :subtitle="t('helpPing')"
            :badge="['custom_ct','custom_cu','custom_cm','custom_bd','node_1','node_2','node_3','node_4'].filter(k => form[k]).length + '/8'">
            <div
              v-for="field in ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']"
              :key="field"
              class="grid grid-cols-1 items-center gap-2 sm:grid-cols-[150px_1fr]"
            >
              <input v-model.trim="form[`${field}_name`]" type="text" class="h-9 rounded-lg border border-input bg-background px-3 font-medium text-foreground">
              <input v-model.trim="form[field]" type="text" placeholder="host[:port]" class="h-9 rounded-lg border border-input bg-background px-3 font-mono text-foreground">
            </div>
          </CollapsibleSection>
        </template>
      </template>
    </div>

    <DangerConfirmModal ref="confirmDialog" />
    <!-- 底部保存栏与表单使用同一宽度和内边距。 -->
    <div v-if="dirty || conflict" class="settings-save sticky bottom-0 z-30 border-t border-border bg-card pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-10px_28px_-8px_rgba(15,23,42,0.12)] dark:border-white/12 dark:bg-popover dark:shadow-[0_-12px_32px_-8px_rgba(0,0,0,0.58)]">
      <div v-if="conflict" role="alert" :class="contentWidth" class="mx-auto flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-3 text-sm text-amber-900 sm:px-6 dark:bg-amber-950 dark:text-amber-100">
        {{ t(conflict) }}
        <button type="button" class="action" :disabled="loading" @click="loadSettings">{{ t('reloadSettings') }}</button>
      </div>
      <div v-else :class="contentWidth" class="mx-auto flex items-center justify-between gap-2 px-3 sm:px-6">
        <span class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground wrap-anywhere">
          <span class="size-2 rounded-full" :class="dirty ? 'bg-amber-500' : 'bg-emerald-500'" />
          <span class="truncate" :title="panel">{{ dirty ? t('settingsUnsavedHint') : panel }}</span>
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            :disabled="loading || checking || saving"
            class="h-9 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            @click="loadSettings"
          >
            {{ t('settingsDiscardBtn') }}
          </button>
          <button
            type="button"
            :disabled="loading || checking || saving || !dirty"
            class="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            @click="saveAllSettings"
          >
            <Icon v-if="saving" icon="tabler:loader-2" width="15" height="15" class="animate-spin" />
            <span>{{ t('settingsSaveAllBtn') }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
<style>
@reference "../../styles/main.css";
.routing.setting-section { @apply overflow-clip bg-clip-padding border-orange-500/60 bg-orange-500/[.025]; }
.routing > section:not(.setting-section) { @apply min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5; }
.routing > section:not(.setting-section) h2 { @apply text-base font-semibold; }
.routing label:has([role=switch],input[type=checkbox]) { @apply flex cursor-pointer items-center gap-2; }
.settings-page .hint { @apply mt-1 block basis-full text-xs font-normal leading-relaxed text-muted-foreground wrap-anywhere; }
.settings-page .guide { @apply rounded-lg border border-border bg-muted/35 px-3 py-2.5; }
.settings-page label { @apply min-w-0 font-medium; }
.settings-page .setting-input {
  @apply mt-1 block h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 font-mono text-xs font-normal focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/15;
}
.settings-page .action {
  @apply inline-flex min-h-9 scroll-my-24 max-w-full cursor-pointer text-xs items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1 font-medium transition-colors hover:border-emerald-500/50 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50;
}
.settings-page .notice { @apply rounded-lg bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300; }
.settings-page .signal { @apply rounded-lg bg-emerald-500/10 px-3 py-2 font-semibold text-emerald-800 dark:text-emerald-300; }

.settings-page { --input: oklch(0.59 0.015 265); }
.dark .settings-page { --input: oklch(0.56 0.016 265); }
@media (prefers-reduced-motion: no-preference) {
  .settings-page :is(.action, button[role="radio"]) { transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1), background-color 120ms ease; }
  .settings-page :is(.action, button[role="radio"]):active { transform: scale(0.97); }
}
.settings-page :is(button,a,input,textarea,select):focus-visible, .setting-highlight {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
.settings-page > div { overflow-wrap: anywhere; }
body:has(.settings-save) .admin-toast { bottom: calc(7.5rem + env(safe-area-inset-bottom)); }
@media (width < 768px), (pointer: coarse) {
  .settings-page :is(button:not([role="switch"]),a,select,label:has(input),input:not([type="checkbox"])) { min-height: 44px; }
  .settings-page :is(button:not([role="switch"]),a) { min-width: 44px; }
  .settings-page .setting-input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .settings-page :is(button,a):active { transform: none; }
}
</style>
