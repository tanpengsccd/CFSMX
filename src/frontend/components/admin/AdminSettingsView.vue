<script setup>
import { useRoute, useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, watch, reactive, ref, shallowRef } from 'vue'
import { showAdminToast, useAdminSession } from '../../composables/useAdminSession.js'
import {
  adminPost,
  saveChangedSettings,
  adminUploadImage,
  buildCloudflareTurnstileDashboardUrl
} from '../../utils/adminApi.js'
import { requiresChatId, channelReady, hasExternalResource } from './dependencies.js'
import DependencyChips from './DependencyChips.vue'
import TokenWizard from './TokenWizard.vue'
import { useCloudflarePermissions } from './useCloudflarePermissions.js'
import { hasSplitCredentials, unifyCredentials } from './cloudflare.js'
import CollapsibleSection from './CollapsibleSection.vue'
import FieldHelpTip from './FieldHelpTip.vue'
import AdminAccountView from './AdminAccountView.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import EdgeProtection from './EdgeProtection.vue'
import ResourceAlertRules from './ResourceAlertRules.vue'
import { jumpToSetting, settingErrorTarget, useSettingFocus } from './settingFocus.js'
import SecurityCenter from './SecurityCenter.vue'
import { changedSettings, securityForm, tokenMask } from './securitySettings.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps({
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['go-servers', 'settings-loaded'])

const { activeAdminTab, activeSettingsSection, adminGlobalDdnsEnabled, highlightedSettingId } = useAdminSession()

const baseline = shallowRef(null)
const security = reactive(securityForm({}))
const panel = new URL(getApiBaseByIndex(props.apiIndex) || (typeof window !== 'undefined' ? window.location.origin : 'https://localhost')).hostname
let disposed = false
onBeforeUnmount(() => { disposed = true })
const loading = ref(true)
const saving = ref(false)
const confirmDialog = ref(null)
const edge = ref(null)
const hostDraft = ref('')
const hours = Array.from({ length: 24 }, (_, i) => i)
useSettingFocus(loading)
const legacy = ref(false)
const cleanup = ref(false)
const settingUpTurnstile = ref(false)
const turnstileSetupStatus = ref(null) // { ok, text, needPermission }
const turnstileDomain = ref(typeof window !== 'undefined' ? String(window.location?.hostname || '').trim() : '')
const turnstileMode = ref('managed')
const testingNotify = ref(false)
const d1Loading = ref(false)
const d1Usage = ref(null) // { today: {...}, yesterday: {...} }
const changePassword = ref(false)
const tgChannelEnabled = ref(false)

const secretVisible = reactive({
  cfToken: false,
  tgToken: false,
  turnstileSecret: false
})

const form = reactive({
  site_title: '',
  display_mode: 'table',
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
  csp_admin_frame_ancestors: '',
  is_public: true,
  auto_discovery: false,
  show_price: true,
  show_expire: true,
  show_tf: true,
  show_three_net_details: true,
  wss_report_enabled: true,
  wss_report_hours: [],
  resource_alert_rules: [],
  frontend_ws_timeout_minutes: 0,
  long_history_points: 120,
  notification_timezone: 'Asia/Shanghai',
  // Notifications
  tg_notify: '0',
  tg_bot_token: '',
  tg_chat_id: '',
  notification_language: 'zh',
  expire_reminder: '0',
  expire_notification_time: '12',
  traffic_alert_threshold: 80,
  notification_webhook_enabled: false,
  notification_webhook_url: '',
  notification_webhook_method: 'POST',
  notification_webhook_format: 'json',
  notification_webhook_headers: '',
  notification_webhook_body: '',
  notification_template: '',
  // Cloudflare & Unified DDNS
  cloudflare_account_id: '',
  cloudflare_token: '',
  cf_dns_enabled: false,
  cf_dns_notify: true,
  cf_dns_zone_id: '',
  // Security & Login
  username: '',
  password_configured: false,
  password: '',
  confirm_password: '',
  jwt_secret: '',
  turnstile_enabled: false,
  turnstile_login_enabled: false,
  turnstile_site_key: '',
  turnstile_secret_key: '',
  ua: 'cfsm',
  app_password: '',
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

const turnstileModeHint = computed(() => {
  if (turnstileMode.value === 'non-interactive') return t('cfTurnstileModeNonInteractiveDesc')
  if (turnstileMode.value === 'invisible') return t('cfTurnstileModeInvisibleDesc')
  return t('cfTurnstileModeManagedDesc')
})

// Mutually exclusive 3-state protection scope mapped cleanly onto backend booleans:
// 'off' -> neither, 'login' -> login-only (recommended), 'global' -> full site + login
const turnstileScope = computed({
  get: () => {
    if (form.turnstile_enabled) return 'global'
    if (form.turnstile_login_enabled) return 'login'
    return 'off'
  },
  set: (val) => {
    if (val === 'global') {
      form.turnstile_enabled = true
      form.turnstile_login_enabled = true
    } else if (val === 'login') {
      form.turnstile_enabled = false
      form.turnstile_login_enabled = true
    } else {
      form.turnstile_enabled = false
      form.turnstile_login_enabled = false
    }
  }
})

const turnstileScopeHint = computed(() => {
  if (turnstileScope.value === 'global') return t('cfTurnstileGlobalSub')
  if (turnstileScope.value === 'login') return t('cfTurnstileLoginSub')
  return t('cfTurnstileScopeOffSub')
})

const delivery = computed({
  get: () => form.notification_webhook_enabled ? 'webhook' : tgChannelEnabled.value ? 'builtin' : 'off',
  set: value => {
    form.notification_webhook_enabled = value === 'webhook'
    if (value !== 'webhook') tgChannelEnabled.value = value === 'builtin'
  }
})
const hasConfiguredNotificationChannel = computed(() => channelReady(form, tgChannelEnabled.value))
const webhookGate = computed(() => {
  const ready = delivery.value === 'webhook'
  return {
    locked: !ready, lockReason: t('needWebhook'),
    depChips: [{ label: t(ready ? 'customHook' : 'webhookNeeded'), ok: ready }],
    lockActionLabel: t('goChannels'), onLockAction: () => jumpToSetting('webhook_enabled', 'notifications')
  }
})

const channelGate = computed(() => {
  const ready = hasConfiguredNotificationChannel.value
  return {
    locked: !ready, lockReason: t('notifLockNeedChannel'),
    depChips: [{ label: t(ready ? 'channelReady' : 'channelNeeded'), ok: ready }],
    lockActionLabel: t('goChannels'), onLockAction: () => jumpToSetting('notif_channels', 'notifications')
  }
})

const expireReminderEnabled = computed(() => Number(form.expire_reminder) > 0)
const hasTurnstileKeys = computed(() =>
  Boolean(String(form.turnstile_site_key || '').trim() && String(form.turnstile_secret_key || '').trim())
)

const inCloudflare = computed(() => activeAdminTab.value === 'settings' && activeSettingsSection.value === 'cloudflare')
const { hasCfToken, report, checking, stale, failure, manualKeys, wizard, openWizard, checkToken, matrix, gate, guard } =
  useCloudflarePermissions(form, security, hasTurnstileKeys, inCloudflare, loading, props.apiIndex)
const canQueryQuota = computed(() => matrix.value.gates.analytics.ready && !checking.value)
const canSetupTurnstile = computed(() => matrix.value.gates.turnstile.ready && !checking.value)
watch(report, () => {
  d1Usage.value = null
  turnstileSetupStatus.value = null
})
const enableManual = () => {
  manualKeys.value = true
  jumpToSetting('turnstile_site_key')
}
const highlightRing = (id) =>
  highlightedSettingId.value === id
    ? 'ring-2 ring-emerald-500 ring-offset-2 ring-offset-background transition-shadow duration-300'
    : ''

// ==================== QUOTA FORMATTING (Fixes "-" bug cleanly!) ====================
const QUOTA_LIMITS = {
  rowsRead: 5_000_000,
  rowsWritten: 100_000,
  workersRequests: 100_000,
  durableObjectsRequests: 100_000,
  durableObjectsDuration: 13_000
}

const formatQuotaNum = (val, decimals = 0) => {
  const n = Number(val)
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })
}

const calcQuotaPct = (val, limit) => {
  const n = Number(val) || 0
  if (!limit) return 0
  return Math.max(0, (n / limit) * 100)
}

const quotaBarTone = (pct) => {
  if (pct >= 90) return 'bg-rose-500'
  if (pct >= 70) return 'bg-amber-500'
  return 'bg-emerald-600 dark:bg-emerald-500'
}

const buildQuotaRows = (bucket) => {
  if (!bucket || typeof bucket !== 'object') return []
  return [
    {
      key: 'rowsRead',
      label: t('cfQuotaD1Read'),
      usedText: formatQuotaNum(bucket.rowsRead),
      limitText: formatQuotaNum(QUOTA_LIMITS.rowsRead),
      pct: calcQuotaPct(bucket.rowsRead, QUOTA_LIMITS.rowsRead)
    },
    {
      key: 'rowsWritten',
      label: t('cfQuotaD1Write'),
      usedText: formatQuotaNum(bucket.rowsWritten),
      limitText: formatQuotaNum(QUOTA_LIMITS.rowsWritten),
      pct: calcQuotaPct(bucket.rowsWritten, QUOTA_LIMITS.rowsWritten)
    },
    {
      key: 'workersRequests',
      label: t('cfQuotaWorkersReq'),
      usedText: formatQuotaNum(bucket.workersRequests),
      limitText: formatQuotaNum(QUOTA_LIMITS.workersRequests),
      pct: calcQuotaPct(bucket.workersRequests, QUOTA_LIMITS.workersRequests)
    },
    {
      key: 'durableObjectsRequests',
      label: t('cfQuotaDoReq'),
      usedText: formatQuotaNum(bucket.durableObjectsRequests),
      limitText: formatQuotaNum(QUOTA_LIMITS.durableObjectsRequests),
      pct: calcQuotaPct(bucket.durableObjectsRequests, QUOTA_LIMITS.durableObjectsRequests)
    },
    {
      key: 'durableObjectsDuration',
      label: t('cfQuotaDoDuration'),
      usedText: formatQuotaNum(bucket.durableObjectsDuration, 1),
      limitText: `${formatQuotaNum(QUOTA_LIMITS.durableObjectsDuration)} GB-s`,
      pct: calcQuotaPct(bucket.durableObjectsDuration, QUOTA_LIMITS.durableObjectsDuration)
    }
  ]
}

const todayQuotaRows = computed(() => buildQuotaRows(d1Usage.value?.today))
const yesterdayQuotaRows = computed(() => buildQuotaRows(d1Usage.value?.yesterday))

const isTrue = (v) => v === true || v === 'true' || v === 1 || v === '1'

const loadSettings = async () => {
  if (disposed) return
  loading.value = true
  try {
    const res = await adminPost({ action: 'get_settings' }, props.apiIndex)
    if (disposed) return
    if (res.error || !res.data?.settings) {
      showAdminToast(res.error || 'Failed to load settings', 'error')
      return
    }
    const s = res.data.settings
    Object.assign(security, securityForm(s))
    form.site_title = s.site_title || ''
    form.display_mode = s.display_mode || 'table'
    form.preferred_theme = s.preferred_theme || 'auto'
    form.default_language = s.default_language || 'auto'
    form.admin_theme = s.admin_theme || 'builtin'
    form.custom_bg = s.custom_bg || ''
    form.custom_bg_mobile = s.custom_bg_mobile || ''
    form.favicon = s.favicon || ''
    form.custom_head = s.custom_head || ''
    form.custom_script = s.custom_script || ''
    form.theme_options = typeof s.theme_options === 'string'
      ? s.theme_options
      : JSON.stringify(s.theme_options || {}, null, 2)
    form.csp_static = s.csp_static || ''
    form.csp_api = s.csp_api || ''
    form.csp_frame_ancestors = s.csp_frame_ancestors || ''
    form.csp_admin_frame_ancestors = s.csp_admin_frame_ancestors || ''
    form.is_public = s.is_public !== 'false' && s.is_public !== false
    form.auto_discovery = isTrue(s.auto_discovery)
    form.show_price = s.show_price !== 'false' && s.show_price !== false
    form.show_expire = s.show_expire !== 'false' && s.show_expire !== false
    form.show_tf = s.show_tf !== 'false' && s.show_tf !== false
    form.show_three_net_details = isTrue(s.show_three_net_details)
    form.wss_report_enabled = isTrue(s.wss_report_enabled)
    form.wss_report_hours = Array.isArray(s.wss_report_hours) ? s.wss_report_hours : [...hours]
    form.resource_alert_rules = Array.isArray(s.resource_alert_rules) ? s.resource_alert_rules : []
    hostDraft.value = ''
    form.frontend_ws_timeout_minutes = Number(s.frontend_ws_timeout_minutes || 0)
    form.long_history_points = Number(s.long_history_points || 120)
    form.notification_timezone = s.notification_timezone || 'Asia/Shanghai'

    form.tg_notify = String(s.tg_notify ?? '0')
    form.tg_bot_token = s.tg_bot_token || ''
    form.tg_chat_id = s.tg_chat_id || ''
    tgChannelEnabled.value = Boolean(String(s.tg_bot_token || '').trim())
    form.notification_language = s.notification_language || 'zh'
    form.expire_reminder = String(s.expire_reminder ?? '0')
    form.expire_notification_time = String(s.expire_notification_time ?? '12')
    form.traffic_alert_threshold = Number(s.traffic_alert_threshold ?? 80)
    form.notification_webhook_enabled = isTrue(s.notification_webhook_enabled)
    form.notification_webhook_url = s.notification_webhook_url || ''
    form.notification_webhook_method = s.notification_webhook_method || 'POST'
    form.notification_webhook_format = s.notification_webhook_format || 'json'
    form.notification_webhook_headers = s.notification_webhook_headers || ''
    form.notification_webhook_body = s.notification_webhook_body || ''
    form.notification_template = s.notification_template || ''

    form.cloudflare_account_id = s.cloudflare_account_id || ''
    legacy.value = hasSplitCredentials(s)
    cleanup.value = false
    form.cloudflare_token = s.cloudflare_token || ''
    form.cf_dns_enabled = isTrue(s.cf_dns_enabled)
    form.cf_dns_notify = s.cf_dns_notify !== 'false' && s.cf_dns_notify !== false
    form.cf_dns_zone_id = s.cf_dns_zone_id || ''
    adminGlobalDdnsEnabled.value = form.cf_dns_enabled

    form.username = s.username || ''
    form.password_configured = isTrue(s.password_configured)
    form.password = ''
    form.confirm_password = ''
    form.jwt_secret = ''
    form.turnstile_enabled = isTrue(s.turnstile_enabled)
    form.turnstile_login_enabled = isTrue(s.turnstile_login_enabled)
    form.turnstile_site_key = s.turnstile_site_key || ''
    form.turnstile_secret_key = s.turnstile_secret_key || ''
    form.ua = s.ua || 'cfsm'
    form.app_password = s.app_password || ''

    for (const k of ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
      form[k] = s[k] || ''
      form[`${k}_name`] = s[`${k}_name`] || form[`${k}_name`]
    }

    changePassword.value = !form.password_configured
    baseline.value = serializeSettings()
    emit('settings-loaded', { settings: s, apiSecret: res.data.api_secret || '' })
  } finally {
    loading.value = false
  }
}

const handleUpload = async (event, field, type) => {
  const file = event?.target?.files?.[0]
  if (!file) return
  const res = await adminUploadImage(file, type, props.apiIndex)
  if (res.error || !res.data?.url) {
    showAdminToast(res.error || 'Upload failed', 'error')
    return
  }
  form[field] = res.data.url
  showAdminToast('Uploaded ✓', 'success')
}

// 掩码只表明 D1 已配置。只读查询和自动配置省略该键，由服务端回退。
const cfCredentials = computed(() => ({
  cloudflare_account_id: form.cloudflare_account_id.trim(),
  ...(form.cloudflare_token === tokenMask ? {} : { cloudflare_token: form.cloudflare_token.trim() })
}))

const queryD1 = async () => {
  if (d1Loading.value || !canQueryQuota.value) return
  const checked = report.value
  d1Loading.value = true
  try {
    const res = await adminPost({
      action: 'd1_usage',
      ...cfCredentials.value
    }, props.apiIndex)
    if (disposed || report.value !== checked) return
    if (res.error || !res.data?.usage) {
      showAdminToast(res.error || 'Quota query failed', 'error')
      return
    }
    d1Usage.value = res.data.usage
  } finally {
    d1Loading.value = false
  }
}

const autoSetupTurnstile = async () => {
  if (settingUpTurnstile.value || !canSetupTurnstile.value) return
  const checked = report.value
  settingUpTurnstile.value = true
  turnstileSetupStatus.value = null
  try {
    const res = await adminPost({
      action: 'turnstile_auto_setup',
      ...cfCredentials.value,
      domains: turnstileDomain.value.trim(),
      mode: turnstileMode.value
    }, props.apiIndex)
    if (disposed || report.value !== checked) return
    if (res.error || !res.data?.sitekey || !res.data?.secret) {
      const isPermErr = res.code === 'turnstile_permission_denied' || res.error === 'turnstilePermissionDenied'
      turnstileSetupStatus.value = {
        ok: false,
        needPermission: isPermErr,
        text: isPermErr
          ? t('cfTurnstilePermError')
          : (res.message || res.error || t('cfTurnstileSetupFailed'))
      }
      return
    }
    form.turnstile_site_key = res.data.sitekey
    form.turnstile_secret_key = res.data.secret
    if (!form.turnstile_enabled && !form.turnstile_login_enabled) {
      form.turnstile_login_enabled = true
    }
    const domainsLabel = Array.isArray(res.data.widget?.domains) && res.data.widget.domains.length
      ? res.data.widget.domains.join(', ')
      : (turnstileDomain.value.trim() || '')
    const actionLabel = res.data.action === 'reused' ? t('cfTurnstileReusedLabel') : t('cfTurnstileCreatedLabel')
    turnstileSetupStatus.value = {
      ok: true,
      needPermission: false,
      text: `${actionLabel}${domainsLabel ? ` (${domainsLabel})` : ''} · ${t('cfTurnstileSaveReminder')}`
    }
    showAdminToast(t('cfTurnstileSetupToast'), 'success')
  } finally {
    settingUpTurnstile.value = false
  }
}

const sendTestNotification = async () => {
  if (testingNotify.value || !hasConfiguredNotificationChannel.value) return
  testingNotify.value = true
  try {
    const res = await adminPost({
      action: 'send_test_notification',
      tg_bot_token: delivery.value === 'builtin' ? form.tg_bot_token : '',
      tg_chat_id: delivery.value === 'builtin' && requiresChatId(form.tg_bot_token) ? form.tg_chat_id : '',
      notification_timezone: form.notification_timezone,
      notification_language: form.notification_language,
      notification_webhook_enabled: form.notification_webhook_enabled ? 'true' : 'false',
      notification_webhook_url: form.notification_webhook_url,
      notification_webhook_method: form.notification_webhook_method,
      notification_webhook_format: form.notification_webhook_format,
      notification_webhook_headers: form.notification_webhook_headers,
      notification_webhook_body: form.notification_webhook_body,
      notification_template: form.notification_template
    }, props.apiIndex)
    if (res.error) showAdminToast(res.error, 'error')
    else showAdminToast('Test notification sent ✓', 'success')
  } finally {
    testingNotify.value = false
  }
}

const serializeSettings = () => {
  const normalizedSecurity = Object.fromEntries(
    Object.entries(security).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v])
  )
  const settingsPayload = {
    ...normalizedSecurity,
    site_title: form.site_title,
    display_mode: form.display_mode,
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
    csp_admin_frame_ancestors: form.csp_admin_frame_ancestors,
    theme_options: form.theme_options,
    is_public: form.is_public ? 'true' : 'false',
    auto_discovery: form.auto_discovery ? 'true' : 'false',
    show_price: form.show_price ? 'true' : 'false',
    show_expire: form.show_expire ? 'true' : 'false',
    show_tf: form.show_tf ? 'true' : 'false',
    show_three_net_details: form.show_three_net_details ? 'true' : 'false',
    wss_report_hours: [...form.wss_report_hours].sort((a, b) => a - b),
    resource_alert_rules: JSON.parse(JSON.stringify(form.resource_alert_rules)),
    wss_report_enabled: form.wss_report_enabled ? 'true' : 'false',
    frontend_ws_timeout_minutes: String(Math.max(0, Number(form.frontend_ws_timeout_minutes) || 0)),
    long_history_points: String(Number(form.long_history_points) || 120),
    notification_timezone: form.notification_timezone.trim() || 'Asia/Shanghai',
    tg_notify: String(form.tg_notify || '0'),
    tg_bot_token: tgChannelEnabled.value ? form.tg_bot_token : '',
    tg_chat_id: tgChannelEnabled.value ? form.tg_chat_id : '',
    notification_language: form.notification_language,
    expire_reminder: String(form.expire_reminder || '0'),
    expire_notification_time: String(form.expire_notification_time || '12'),
    traffic_alert_threshold: String(Math.max(0, Math.min(100, Number(form.traffic_alert_threshold) || 0))),
    notification_webhook_enabled: form.notification_webhook_enabled ? 'true' : 'false',
    notification_webhook_url: form.notification_webhook_url,
    notification_webhook_method: form.notification_webhook_method,
    notification_webhook_format: form.notification_webhook_format,
    notification_webhook_headers: form.notification_webhook_headers,
    notification_webhook_body: form.notification_webhook_body,
    notification_template: form.notification_template,
    // Unified Cloudflare token shared seamlessly by D1 Quota + DDNS
    cloudflare_account_id: form.cloudflare_account_id.trim(),
    cloudflare_token: form.cloudflare_token.trim(),
    cf_dns_enabled: form.cf_dns_enabled ? 'true' : 'false',
    cf_dns_notify: form.cf_dns_notify ? 'true' : 'false',
    cf_dns_zone_id: form.cf_dns_zone_id.trim(),
    username: form.username.trim(),
    turnstile_enabled: (hasTurnstileKeys.value && form.turnstile_enabled) ? 'true' : 'false',
    turnstile_login_enabled: (hasTurnstileKeys.value && form.turnstile_login_enabled) ? 'true' : 'false',
    turnstile_site_key: form.turnstile_site_key.trim(),
    turnstile_secret_key: form.turnstile_secret_key.trim(),
    ua: form.ua.trim() || 'cfsm',
    app_password: form.app_password.trim(),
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
  if (form.jwt_secret.trim()) settingsPayload.jwt_secret = form.jwt_secret.trim()
  return settingsPayload
}

const dirty = computed(() => Boolean(baseline.value && (cleanup.value || hostDraft.value.trim() || JSON.stringify(serializeSettings()) !== JSON.stringify(baseline.value))))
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
const saveAllSettings = async () => {
  if (saving.value || loading.value || !baseline.value) return
  if (hostDraft.value.trim()) {
    if (edge.value?.commitDraft()) await nextTick()
    if (hostDraft.value.trim()) {
      showAdminToast(t('invalidHostDraft'), 'error')
      jumpToSetting('cf_waf_panel_hosts', 'cloudflare')
      return
    }
  }
  if (!dirty.value) return
  if (!form.password_configured && !(changePassword.value && form.password)) return accountError('passwordNeeded', 'password')
  if (changePassword.value && form.password !== form.confirm_password) return accountError('passwordMismatch', 'password')
  if (!form.username.trim() && baseline.value.username) return accountError('helpUsername', 'username')
  if (form.app_password !== baseline.value.app_password && form.app_password && !/^[!-~]{16,32}$/.test(form.app_password)) {
    return accountError('helpAppPassword', 'app_password')
  }
  saving.value = true
  try {
    const settings = changedSettings(baseline.value, serializeSettings(), panel)
    if (form.notification_webhook_enabled) {
      delete settings.tg_bot_token
      delete settings.tg_chat_id
    }
    if (settings.cf_dns_enabled === 'true' && (checking.value || !matrix.value.gates.dns.ready)) {
      jumpToSetting('cf_token_check', 'cloudflare')
      showAdminToast(matrix.value.gates.dns.lockReason || t('checking'), 'error')
      return
    }
    if (settings.cloudflare_token === '' && form.cf_dns_enabled) settings.cf_dns_enabled = 'false'
    unifyCredentials(settings, { legacy: legacy.value, cleanup: cleanup.value, hasToken: hasCfToken.value })
    if (['tg_bot_token', 'tg_chat_id', 'notification_webhook_enabled', 'notification_webhook_url'].some(key => key in settings) &&
        !hasConfiguredNotificationChannel.value && (delivery.value !== 'off' || Number(form.tg_notify) > 0 ||
          form.expire_reminder !== '0' || form.resource_alert_rules.length)) {
      jumpToSetting('notif_channels', 'notifications')
      showAdminToast(t('notifLockNeedChannel'), 'error')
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
      settings.appearance_options = { theme_options: JSON.parse(settings.theme_options.trim() || '{}') }
      if (!settings.appearance_options.theme_options || typeof settings.appearance_options.theme_options !== 'object' ||
        Array.isArray(settings.appearance_options.theme_options)) throw new SyntaxError()
      delete settings.theme_options
    }
    if (!Object.keys(settings).length) {
      baseline.value = serializeSettings()
      return
    }
    const risks = [
      legacy.value && 'cf_dns_token' in settings && t('legacyHint'),
      settings.is_public === 'false' && t('privateRisk'),
      settings.jwt_secret && t('helpJWT'),
      (settings.username || settings.password) && t('reviewLogin'),
      settings.agent_ws_require_handshake_auth === 'true' && t('help_agent_ws_require_handshake_auth'),
      settings.agent_report_host_only === 'true' && t('help_agent_report_host_only'),
      settings.agent_allow_legacy_update === 'false' && t('help_agent_allow_legacy_update'),
      (settings.turnstile_enabled === 'true' || settings.turnstile_login_enabled === 'true') && t('helpScope')
    ].filter(Boolean)
    if (risks.length && !await confirmDialog.value.confirm(t('settingsSaveAllBtn'), panel, risks.join('\n'))) return
    const res = await saveChangedSettings(settings, props.apiIndex)
    if (disposed) return
    if (res.error || !res.data || res.data.success === false || res.data.error) {
      const field = res.data?.field || res.field
      const target = settingErrorTarget(res)
      if (field && Object.hasOwn(security, field)) jumpToSetting(field, field.startsWith('cf_') ? 'cloudflare' : 'security')
      else if (target) jumpToSetting(...target)
      showAdminToast(res.message || res.data?.message || res.error || res.data?.error || t('loadError'), 'error')
      return
    }
    adminGlobalDdnsEnabled.value = Boolean(hasCfToken.value && form.cf_dns_enabled)
    showAdminToast(t('settingsSavedToast'), 'success')
    await loadSettings()
  } catch (err) {
    if (err instanceof SyntaxError) jumpToSetting('theme_options', 'display')
    if (err.field) jumpToSetting(err.field, err.field.startsWith('cf_') ? 'cloudflare' : 'security')
    const message = errors[err.message]?.[currentLang.value === 'zh' ? 0 : 1]
    showAdminToast(err instanceof SyntaxError ? 'Invalid theme_options JSON' : message || err.message, 'error')
  } finally {
    saving.value = false
  }
}

const route = useRoute()
const router = useRouter()
onMounted(() => {
  const { focus, ...query } = route.query
  if (['cf_dns_enabled', 'cloudflare_token', 'display_switches', 'display_wss'].includes(focus)) {
    jumpToSetting(focus)
    router.replace({ query })
  }
  loadSettings()
})
</script>

<template>
  <div class="settings-page flex min-h-[calc(100vh-56px)] supports-[height:100dvh]:min-h-[calc(100dvh-56px)] flex-col">
    <div :inert="saving || loading" class="mx-auto w-full max-w-[880px] flex-1 space-y-4 px-3 py-5 pb-12 sm:px-6">
      <div v-if="loading && !baseline" class="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
        <Icon icon="tabler:loader-2" width="18" height="18" class="animate-spin text-emerald-500" />
        <span>{{ t('loading') }}</span>
      </div>

      <div v-else-if="!baseline" class="py-16 text-center text-sm">{{ t('loadError') }}</div>
      <template v-else>
        <AdminAccountView v-if="activeAdminTab === 'account'" v-model:change-password="changePassword" :form="form" :api-index="apiIndex" />
        <template v-else-if="activeSettingsSection === 'display'">
          <div>
            <h1 class="text-xl font-bold tracking-tight text-foreground">{{ t('navSettingsDisplay') }}</h1>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('settingsTimezoneTip') }}</p>
          </div>
          <CollapsibleSection id="display_basic" default-open icon="tabler:palette" :title="t('displayBasic')" :subtitle="t('displayBasicSub')" :badge="form.display_mode">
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

            <!-- Segmented Pills replacing short dropdowns -->
            <div
              data-setting-id="display_modes"
              class="space-y-4 border-t border-border/60 pt-4"
              :class="highlightRing('display_modes')"
            >
              <div class="flex flex-wrap items-center justify-between gap-3">
                <label class="font-medium text-foreground">{{ t('settingsDisplayMode') }}</label>
                <SegmentedControl
                  v-model="form.display_mode"
                  :options="[
                    { value: 'table', label: 'Table' },
                    { value: 'card', label: 'Card' }
                  ]"
                />
              </div>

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
                    { value: 'zh-TW', label: '繁體中文' },
                    { value: 'en', label: 'English' },
                    { value: 'ja', label: '日本語' }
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
                <span class="font-medium text-foreground">{{ t('settingsAutoDiscovery') }}</span>
                <input v-model="form.auto_discovery" type="checkbox" class="size-4 accent-emerald-600">
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowPrice') }}</span>
                <input v-model="form.show_price" type="checkbox" class="size-4 accent-emerald-600">
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowExpire') }}</span>
                <input v-model="form.show_expire" type="checkbox" class="size-4 accent-emerald-600">
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowTf') }}</span>
                <input v-model="form.show_tf" type="checkbox" class="size-4 accent-emerald-600">
              </label>
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-medium text-foreground">{{ t('settingsShowThreeNet') }}</span>
                <input v-model="form.show_three_net_details" type="checkbox" class="size-4 accent-emerald-600">
              </label>
            </div>
          </CollapsibleSection>
          <CollapsibleSection id="display_wss" icon="tabler:bolt" :title="t('displayAdvanced')" :subtitle="t('displayAdvancedSub')"
            :tone="form.wss_report_enabled ? 'on' : 'neutral'" :badge="form.wss_report_enabled ? 'WSS · ' + form.wss_report_hours.length + '/24 h' : t('stateOff')">
              <label class="flex cursor-pointer items-center justify-between rounded-lg border border-border/60 px-3 py-2.5 hover:bg-muted/30">
                <span class="font-semibold text-foreground">{{ t('settingsWssEnabled') }}</span>
                <input v-model="form.wss_report_enabled" type="checkbox" class="size-4 accent-emerald-600">
              </label>

            <div>
              {{ t('wssHours') }} <FieldHelpTip :text="t('helpHours')" />
              <LockedControlGuard :locked="!form.wss_report_enabled" :reason="t('displayLockNeedWss')">
                <div class="grid grid-cols-4 gap-2 sm:grid-cols-8 md:grid-cols-12">
                  <label v-for="hour in hours" :key="hour" class="flex min-h-9 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border bg-background tabular-nums has-checked:bg-accent">
                    <input type="checkbox" v-model="form.wss_report_hours" :value="hour">{{ String(hour).padStart(2,'0') }}
                  </label>
                </div>
              </LockedControlGuard>
              <p v-if="form.wss_report_enabled && !form.wss_report_hours.length" class="notice mt-2">{{ t('noHours') }}</p>
            </div>
              <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label class="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
                      <span>{{ t('settingsWsTimeout') }} <FieldHelpTip :text="t('helpTimeout')" /></span>
                    </label>
                    <input
                      v-model.number="form.frontend_ws_timeout_minutes"
                      data-setting-id="frontend_ws_timeout_minutes"
                      type="number"
                      min="0"
                      max="1440"
                      class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"
                    >
                  </div>
                <div>
                  <label class="mb-1.5 block font-medium text-foreground">{{ t('settingsHistoryPoints') }} <FieldHelpTip :text="t('helpHistory')" /></label>
                  <SegmentedControl
                    v-model="form.long_history_points"
                    :options="[60, 120, 180, 240].map(n => ({ value: n, label: String(n) }))"
                  />
                </div>
              </div>
          </CollapsibleSection>
          <CollapsibleSection id="display_assets" icon="tabler:photo" :title="t('displayAssets')" :subtitle="t('displayAssetsSub')"
            :badge="form.custom_bg || form.custom_bg_mobile || form.favicon || form.custom_script || form.custom_head || form.csp_static || form.csp_api || form.csp_frame_ancestors || form.csp_admin_frame_ancestors || form.theme_options !== '{}' ? t('customized') : t('stateDefault')">
            <div class="space-y-3">
              <div v-for="item in [
                { field: 'custom_bg', label: t('settingsBgDesktop'), type: 'bg' },
                { field: 'custom_bg_mobile', label: t('settingsBgMobile'), type: 'bg_mobile' },
                { field: 'favicon', label: t('settingsFavicon'), type: 'favicon' }
              ]" :key="item.field">
                <label class="mb-1 block font-medium text-foreground">{{ item.label }}</label>
                <div class="flex gap-2">
                  <input v-model="form[item.field]" type="text" placeholder="https://..." class="h-9 flex-1 rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                  <label class="inline-flex h-9 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted">
                    <Icon icon="tabler:upload" width="14" height="14" />
                    <span>{{ t('settingsUploadBtn') }}</span>
                    <input type="file" accept="image/*,.ico" class="hidden" @change="e => handleUpload(e, item.field, item.type)">
                  </label>
                </div>
              </div>
            </div>

            <p v-if="hasExternalResource(form)" class="notice">{{ t('externalCsp') }}</p>
            <div class="grid grid-cols-1 gap-4 border-t border-border/60 pt-4 sm:grid-cols-2">
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCspStatic') }} <FieldHelpTip :text="t('helpCsp')" /></label><input v-model="form.csp_static" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"></div>
              <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsCspApi') }} <FieldHelpTip :text="t('helpCsp')" /></label><input v-model="form.csp_api" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"></div>
            </div>
            <div
              data-setting-id="csp_frame_ancestors"
              class="grid grid-cols-1 gap-4 rounded-xl border border-border/70 bg-muted/25 p-3.5 sm:grid-cols-2"
              :class="highlightRing('csp_frame_ancestors')"
            >
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('settingsCspFrameAncestors') }} <FieldHelpTip :text="t('helpFrame')" /></label>
                <input
                  v-model="form.csp_frame_ancestors"
                  type="text"
                  placeholder="https://panel.example.com"
                  class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"
                >
                <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('settingsCspFrameAncestorsHint') }}</p>
              </div>
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('settingsCspAdminFrameAncestors') }} <FieldHelpTip :text="t('helpFrame')" /></label>
                <input
                  v-model="form.csp_admin_frame_ancestors"
                  type="text"
                  placeholder="默认留空 = 严禁嵌入 /admin"
                  class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground"
                >
                <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('settingsCspAdminFrameAncestorsHint') }}</p>
              </div>
            </div>
            <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsThemeOptionsJson') }}</label><textarea data-setting-id="theme_options" v-model="form.theme_options" rows="3" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
              <SegmentedControl v-model="delivery" data-setting-id="webhook_enabled" wrap :aria-label="t('channelSub')"
                :options="[{ value: 'off', label: t('stateOff') }, { value: 'builtin', label: t('builtinChannel') }, { value: 'webhook', label: t('customHook') }]" />
              <div v-if="delivery === 'builtin'">
                <p class="hint">{{ t('builtinTypes') }}</p>
                <div class="mt-3.5 grid grid-cols-1 gap-3 border-t border-border/60 pt-3.5 sm:grid-cols-2">
                  <div>
                    <label class="mb-1.5 block font-medium text-foreground">{{ t('builtinTarget') }} <FieldHelpTip :text="t('helpTg')" /></label>
                    <div class="relative">
                      <input v-model.trim="form.tg_bot_token" :type="secretVisible.tgToken ? 'text' : 'password'" autocomplete="off" placeholder="demo_token_placeholder" class="h-9 w-full rounded-lg border border-input bg-background pl-3 pr-12 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                      <button type="button" :aria-label="t('showSecret')" class="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground" @click="secretVisible.tgToken = !secretVisible.tgToken">
                        <Icon :icon="secretVisible.tgToken ? 'tabler:eye-off' : 'tabler:eye'" width="15" height="15" />
                      </button>
                    </div>
                  </div>
                  <div v-if="requiresChatId(form.tg_bot_token)">
                    <label class="mb-1.5 block font-medium text-foreground">{{ form.tg_bot_token.startsWith('onebot:') ? 'OneBot ID' : t('settingsTgChatId') }}</label>
                    <input v-model.trim="form.tg_chat_id" type="text" placeholder="Chat ID" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                  </div>
                </div>
              </div>
              <div v-else-if="delivery === 'webhook'">
                <p class="notice">{{ t('hookPriority') }}</p>
                <div class="mt-3.5 space-y-3 border-t border-border/60 pt-3.5">
                  <div>
                    <label class="mb-1 block font-medium text-foreground">{{ t('settingsWebhookUrl') }}</label>
                    <input data-setting-id="notification_webhook_url" v-model.trim="form.notification_webhook_url" type="url" placeholder="https://..." class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                  </div>
                </div>
              </div>
              <p v-else-if="form.tg_bot_token || baseline.notification_webhook_enabled === 'true'" class="notice">{{ t('disableChannel') }}</p>
          </CollapsibleSection>
          <CollapsibleSection id="webhook_template" v-bind="webhookGate" icon="tabler:code" :title="t('webhookTemplate')" :subtitle="t('helpWebhook')"
            :badge="form.notification_webhook_enabled ? form.notification_webhook_method + ' · ' + form.notification_webhook_format : t('stateOff')">
            <LockedControlGuard :locked="!form.notification_webhook_enabled" :reason="t('needWebhook')" :action-label="t('goChannels')" :action="() => jumpToSetting('webhook_enabled')">
              <div class="space-y-4">
                  <div class="flex flex-wrap items-center gap-5">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-foreground">{{ t('settingsWebhookMethod') }}</span>
                      <SegmentedControl
                        v-model="form.notification_webhook_method"
                        size="sm"
                        :options="[{ value: 'POST', label: 'POST' }, { value: 'GET', label: 'GET' }]"
                      />
                    </div>
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-foreground">{{ t('settingsWebhookFormat') }}</span>
                      <SegmentedControl
                        v-model="form.notification_webhook_format"
                        size="sm"
                        :options="[{ value: 'json', label: 'JSON' }, { value: 'form', label: 'Form' }, { value: 'text', label: 'Text' }]"
                      />
                    </div>
                  </div>
                  <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsWebhookHeaders') }} <FieldHelpTip :text="t('helpWebhook')" /></label><textarea v-model="form.notification_webhook_headers" rows="2" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
                  <div><label class="mb-1 block font-medium text-foreground">{{ t('settingsWebhookBody') }} <FieldHelpTip :text="t('helpWebhook')" /></label><textarea v-model="form.notification_webhook_body" rows="3" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" /></div>
              </div>
            </LockedControlGuard>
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
                    class="grid grid-cols-1 gap-4 sm:grid-cols-3"
                    :class="highlightRing('notif_rules')"
                  >
                    <div>
                      <label class="mb-1.5 flex items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsOfflineNotify') }}</span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model="form.tg_notify" type="number" min="0" max="30" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                    <div>
                      <label class="mb-1.5 flex items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsExpireReminder') }}</span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model="form.expire_reminder" type="number" min="0" max="365" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                    <div>
                      <label class="mb-1.5 flex items-center justify-between font-medium text-foreground">
                        <span>{{ t('settingsTrafficThreshold') }} <FieldHelpTip :text="t('helpTraffic')" /></span>
                        <Icon v-if="!hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                      </label>
                      <input v-model.number="form.traffic_alert_threshold" type="number" min="0" max="100" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground">
                    </div>
                  </div>

                  <!-- Sub-dependent: Daily Expire Notification Time (depends on expire_reminder > 0!) -->
                  <LockedControlGuard
                    :locked="hasConfiguredNotificationChannel && !expireReminderEnabled"
                    :reason="t('notifLockNeedExpireDays')"
                  >
                    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border-l-2 border-border pl-3.5">
                      <div>
                        <label class="flex items-center gap-1.5 font-medium text-foreground">
                          <span>{{ t('settingsExpireTime') }} <FieldHelpTip :text="t('helpExpiry')" /></span>
                          <Icon v-if="!expireReminderEnabled || !hasConfiguredNotificationChannel" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                        </label>
                      </div>
                      <input
                        v-model="form.expire_notification_time"
                        :disabled="!expireReminderEnabled"
                        type="text"
                        placeholder="12"
                        class="h-8 w-28 rounded-lg border border-input bg-background px-3 text-center font-mono text-foreground"
                      >
                    </div>
                  </LockedControlGuard>

                  <!-- Notification Language (Segmented Pills, NO dropdown!) & Template -->
                  <div
                    data-setting-id="notif_lang_template"
                    class="space-y-4 border-t border-border/60 pt-4"
                    :class="highlightRing('notif_lang_template')"
                  >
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
                      <label class="mb-1.5 block font-medium text-foreground">{{ t('settingsNotifyTemplate') }} <FieldHelpTip :text="t('helpTemplate')" /></label>
                      <textarea v-model="form.notification_template" rows="3" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground" />
                    </div>

                    <div class="flex justify-end">
                      <button
                        type="button"
                        :disabled="testingNotify || !hasConfiguredNotificationChannel"
                        class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 font-medium text-foreground hover:bg-muted disabled:opacity-50"
                        @click="sendTestNotification"
                      >
                        <Icon icon="tabler:send" width="14" height="14" />
                        <span>{{ testingNotify ? '...' : t('settingsTestNotifyBtn') }}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </LockedControlGuard>
          </CollapsibleSection>
          <ResourceAlertRules v-model="form.resource_alert_rules" :gate="channelGate" />
        </template>

        <template v-else-if="activeSettingsSection === 'cloudflare'">
          <h1 class="text-xl font-bold tracking-tight">{{ t('navSettingsCloudflare') }}</h1>
          <CollapsibleSection id="cf_token_template" default-open icon="tabler:key" :title="t('cfUnifiedCredTitle')" :subtitle="t('cfStepOne')"
            :badge="report ? matrix.matrix.filter(item => item.ok).length + '/6' : t(hasCfToken ? 'status_unchecked' : 'apiMissing')"
            :tone="matrix.matrix.every(item => item.ok) ? 'on' : 'warning'">
            <div data-setting-id="cf_wizard" class="space-y-3">
              <button type="button" class="action" :aria-expanded="wizard !== null" @click="wizard === null ? openWizard() : wizard = null">
                {{ t('cfCreateTokenBtn') }}
              </button>
              <TokenWizard v-if="wizard !== null" :account-id="form.cloudflare_account_id" :report="report" :target="wizard" @close="wizard = null" />
            </div>
            <div v-if="legacy" class="notice space-y-2">
              <p>{{ t('legacyHint') }}</p>
              <label v-if="hasCfToken" class="flex items-center gap-2"><input type="checkbox" v-model="cleanup">{{ t('cleanup') }}</label>
            </div>
            <div>
              <label for="cf-account" class="mb-1.5 block font-medium text-foreground">Cloudflare Account ID <FieldHelpTip :text="t('helpAccount')" /></label>
              <input id="cf-account" data-setting-id="cloudflare_account_id" v-model.trim="form.cloudflare_account_id" type="text" autocomplete="off" placeholder="32-char Account ID" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>

            <div>
              <label for="cf-token" class="mb-1.5 block font-medium text-foreground">Cloudflare API Token <FieldHelpTip :text="t('helpToken')" /></label>
              <div class="relative">
                <input id="cf-token" data-setting-id="cloudflare_token" v-model.trim="form.cloudflare_token" maxlength="256" :type="secretVisible.cfToken ? 'text' : 'password'" autocomplete="off" placeholder="demo_token_placeholder" class="h-9 w-full rounded-lg border border-input bg-background pl-3 pr-12 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                <button type="button" :aria-label="t('showSecret')" class="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground" @click="secretVisible.cfToken = !secretVisible.cfToken">
                  <Icon :icon="secretVisible.cfToken ? 'tabler:eye-off' : 'tabler:eye'" width="15" height="15" />
                </button>
              </div>
            </div>

            <div data-setting-id="cf_dns_zone_id" :class="highlightRing('cf_dns_zone_id')">
              <label for="cf-zone" class="mb-1.5 block font-medium text-foreground">{{ t('cfDdnsZoneIdLabel') }} <FieldHelpTip :text="t('helpZone')" /></label>
              <input id="cf-zone" v-model.trim="form.cf_dns_zone_id" type="text" autocomplete="off" :placeholder="t('zoneAuto')" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div data-setting-id="cf_token_check" class="space-y-3 border-t border-border pt-4" aria-live="polite">
              <div class="flex flex-wrap items-center gap-2">
                <LockedControlGuard :locked="!hasCfToken" :reason="t('cfLockNeedToken')" :action-label="t('goToken')" :action="() => jumpToSetting('cloudflare_token')" :block="false">
                  <button type="button" class="action" :disabled="checking" @click="checkToken">
                    {{ t(checking ? 'checking' : 'resolve_check') }}
                  </button>
                </LockedControlGuard>
                <span v-if="failure || stale" class="notice">{{ failure || t('stale') }}</span>
              </div>
              <DependencyChips class="!grid sm:grid-cols-2 md:grid-cols-3" :items="matrix.matrix" />
              <p v-if="report?.capabilities?.dns?.ok" class="hint">{{ t('dnsRead') }}</p>
              <div v-if="report?.zones?.length" class="flex flex-wrap items-center gap-2">
                <span>{{ t('zoneTarget') }} · {{ report.targetZone?.name }} · {{ report.zones.length }} {{ t('zonePick') }}</span>
                <button v-for="zone in report.zones" type="button" class="action" :key="zone.id" @click="form.cf_dns_zone_id = zone.id">{{ zone.name }}</button>
              </div>
              <div v-if="report?.missingKeys?.length" class="space-y-2 rounded-lg bg-rose-100 p-3 text-rose-900 dark:bg-rose-950 dark:text-rose-100">
                <p class="font-semibold">{{ t('missingKeys', { n: report.missingKeys.length }) }}</p>
                <p class="font-mono">{{ report.missingKeys.join(' · ') }}</p>
                <button type="button" class="action text-foreground" @click="openWizard()">{{ t('fullToken') }} ↗</button>
              </div>
            </div>
            <div data-setting-id="cf_quota_test" class="space-y-4 border-t border-border pt-4">
              <div class="flex flex-wrap items-center gap-2">
                <DependencyChips :items="matrix.gates.analytics.depChips" />
                <LockedControlGuard v-bind="guard('analytics')" :block="false">
                  <button
                    type="button"
                    :disabled="d1Loading || !canQueryQuota"
                    class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 font-semibold text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                    @click="queryD1"
                  >
                    <Icon :icon="d1Loading ? 'tabler:loader-2' : 'tabler:chart-bar'" width="14" height="14" :class="d1Loading ? 'animate-spin' : ''" />
                    <span>{{ t('cfQueryQuotaBtn') }}</span>
                  </button>
                </LockedControlGuard>
              </div>
            <!-- Fixed 2-Column Today vs Yesterday 5-Bar Quota Comparison -->
            <div v-if="d1Usage" class="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div
                v-for="panel in [
                  { title: t('cfQuotaTodayTitle'), badge: t('cfQuotaRealtimeBadge'), rows: todayQuotaRows },
                  { title: t('cfQuotaYesterdayTitle'), badge: t('cfQuotaFullDayBadge'), rows: yesterdayQuotaRows }
                ]"
                :key="panel.title"
                class="space-y-3.5"
              >
                <div class="flex items-center justify-between border-b border-border/60 pb-2">
                  <span class="font-bold text-foreground">{{ panel.title }}</span>
                  <span class="text-xs text-muted-foreground">{{ panel.badge }}</span>
                </div>

                <div v-for="row in panel.rows" :key="row.key" class="space-y-1.5 tabular-nums">
                  <div class="flex items-baseline justify-between gap-2 text-[11.5px]">
                    <span class="font-medium text-foreground">{{ row.label }}</span>
                    <div class="flex items-baseline gap-2 font-mono">
                      <span class="text-muted-foreground">{{ row.usedText }} / {{ row.limitText }}</span>
                      <span
                        class="w-11 text-right font-semibold"
                        :class="row.pct >= 90 ? 'text-rose-500' : row.pct >= 70 ? 'text-amber-500' : 'text-emerald-600 dark:text-emerald-400'"
                      >
                        {{ row.pct.toFixed(1) }}%
                      </span>
                    </div>
                  </div>
                  <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      class="h-full rounded-full motion-safe:transition-[width] duration-200"
                      :class="quotaBarTone(row.pct)"
                      :style="{ width: `${Math.min(100, Math.max(row.pct > 0 ? 1.5 : 0, row.pct))}%` }"
                    />
                  </div>
                </div>
              </div>
            </div>

            </div>
          </CollapsibleSection>
          <p class="text-xs font-semibold tracking-wide text-muted-foreground">{{ t('cfStepTwo') }}</p>
          <CollapsibleSection id="cf_dns_enabled" v-bind="gate('dns')" icon="tabler:world" :title="t('cfDdnsGlobalTitle')" :subtitle="t('ddnsSub')"
            :badge="t(!hasCfToken ? 'apiMissing' : form.cf_dns_enabled ? 'stateOn' : 'stateOff')"
            :tone="!hasCfToken ? 'warning' : form.cf_dns_enabled ? 'on' : 'neutral'">
            <div class="flex items-center gap-1">
              <label class="flex items-center gap-2"><input v-model="form.cf_dns_enabled" type="checkbox">{{ t('cfDdnsEnableGlobal') }}</label>
              <FieldHelpTip :text="t('helpDdns')" />
            </div>
            <LockedControlGuard :locked="!hasConfiguredNotificationChannel" :reason="t('notifLockNeedChannel')"
              :action-label="t('goChannels')" :action="() => jumpToSetting('notif_channels', 'notifications')">
              <div data-setting-id="cf_dns_notify" class="flex items-center gap-1">
                <label class="flex items-center gap-2"><input v-model="form.cf_dns_notify" type="checkbox">{{ t('cfDdnsNotifyGlobal') }}</label>
                <FieldHelpTip :text="t('helpDdnsNotify')" />
              </div>
            </LockedControlGuard>
            <LockedControlGuard :locked="!form.cf_dns_enabled || dirty || legacy || checking" :reason="legacy ? t('legacyHint') : t('needDdns')">
              <button type="button" class="action" @click="emit('go-servers')">{{ t('cfDdnsGoServersBtn') }} ↗</button>
            </LockedControlGuard>
          </CollapsibleSection>
          <CollapsibleSection id="sec_turnstile" v-bind="gate('turnstile')" icon="tabler:shield-check" :title="t('secTurnstileSectionTitle')" :subtitle="t('turnstileSub')"
            :badge="t(!hasTurnstileKeys ? 'keysMissing' : turnstileScope === 'global' ? 'cfTurnstileScopeGlobal' : turnstileScope === 'login' ? 'cfTurnstileScopeLogin' : 'stateOff')"
            :tone="!hasTurnstileKeys ? 'warning' : turnstileScope !== 'off' ? 'on' : 'neutral'">
              <template #unlock><button type="button" class="action" @click="enableManual">{{ t('enterKeys') }}</button></template>
              <div class="flex flex-wrap items-center gap-2">
                <a
                  :href="cfTurnstileDashboardUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 font-medium text-foreground transition-colors hover:bg-muted"
                >
                  <span>{{ t('cfTurnstileConsoleBtn') }}</span>
                  <Icon icon="tabler:external-link" width="13" height="13" class="opacity-75" />
                </a>

              </div>
              <LockedControlGuard v-bind="guard('turnstile')">
                  <button
                    type="button"
                    :disabled="settingUpTurnstile || !canSetupTurnstile"
                    class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                    @click="autoSetupTurnstile"
                  >
                    <Icon :icon="settingUpTurnstile ? 'tabler:loader-2' : 'tabler:wand'" width="14" height="14" :class="settingUpTurnstile ? 'animate-spin' : ''" />
                    <span>{{ settingUpTurnstile ? t('cfTurnstileSettingUpBtn') : t('cfTurnstileAutoSetupBtn') }}</span>
                  </button>
            <!-- Auto-Setup Target Domain & Widget Mode -->
            <div class="grid grid-cols-1 gap-4 rounded-xl border border-border/70 bg-muted/20 p-4 sm:grid-cols-2">
              <div>
                <label class="mb-1.5 block font-medium text-foreground">{{ t('cfTurnstileDomainLabel') }}</label>
                <input
                  v-model.trim="turnstileDomain"
                  type="text"
                  autocomplete="off"
                  :placeholder="t('cfTurnstileDomainPlaceholder')"
                  class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none"
                >
              </div>
              <div>
                <div class="mb-1.5 flex items-center gap-1.5">
                  <label class="font-medium text-foreground">{{ t('cfTurnstileModeLabel') }}</label>
                  <FieldHelpTip :text="t('helpModes')" />
                </div>
                <SegmentedControl
                  v-model="turnstileMode"
                  :options="[
                    { value: 'managed', label: t('cfTurnstileModeManaged') },
                    { value: 'non-interactive', label: t('cfTurnstileModeNonInteractive') },
                    { value: 'invisible', label: t('cfTurnstileModeInvisible') }
                  ]"
                />
                <p class="mt-1.5 text-xs leading-relaxed text-muted-foreground">{{ turnstileModeHint }}</p>
              </div>
            </div>

              </LockedControlGuard>
            <!-- Context-Sensitive Auto-Setup Feedback Banner -->
            <div
              v-if="turnstileSetupStatus"
              class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-[11.5px]"
              :class="turnstileSetupStatus.ok
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'"
            >
              <span class="flex items-center gap-2 font-medium">
                <Icon :icon="turnstileSetupStatus.ok ? 'tabler:circle-check' : 'tabler:alert-circle'" width="15" height="15" class="shrink-0" />
                <span>{{ turnstileSetupStatus.text }}</span>
              </span>
              <button v-if="turnstileSetupStatus.needPermission" type="button" class="action" @click="openWizard('turnstile')">{{ t('cfTurnstileFixTokenBtn') }} ↗</button>
            </div>

            <!-- Site Key & Secret Key -->
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('secTurnstileSiteKey') }} <FieldHelpTip :text="t('helpSiteKey')" /></label>
                <input data-setting-id="turnstile_site_key" v-model.trim="form.turnstile_site_key" @focus="manualKeys = true" type="text" autocomplete="off" placeholder="demo_token_placeholder" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
              </div>
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('secTurnstileSecretKey') }} <FieldHelpTip :text="t('helpSecretKey')" /></label>
                <div class="relative">
                  <input data-setting-id="turnstile_secret_key" v-model.trim="form.turnstile_secret_key" @focus="manualKeys = true" :type="secretVisible.turnstileSecret ? 'text' : 'password'" autocomplete="off" placeholder="demo_token_placeholder" class="h-9 w-full rounded-lg border border-input bg-background pl-3 pr-12 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                  <button type="button" :aria-label="t('showSecret')" class="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground" @click="secretVisible.turnstileSecret = !secretVisible.turnstileSecret">
                    <Icon :icon="secretVisible.turnstileSecret ? 'tabler:eye-off' : 'tabler:eye'" width="15" height="15" />
                  </button>
                </div>
              </div>
            </div>

            <!-- Mutually Exclusive Verification Scope (Locked until Site Key & Secret Key are filled) -->
            <LockedControlGuard :locked="!hasTurnstileKeys" :action-label="t('goKeys')" :action="() => jumpToSetting(form.turnstile_site_key ? 'turnstile_secret_key' : 'turnstile_site_key')" :reason="t('secLockNeedTurnstileKeys')">
              <div class="space-y-2 border-t border-border/60 pt-4">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 font-medium text-foreground">
                    <span>{{ t('cfTurnstileScopeLabel') }} <FieldHelpTip :text="t('helpScope')" /></span>
                    <Icon v-if="!hasTurnstileKeys" icon="tabler:lock" width="12" height="12" class="text-muted-foreground" />
                  </div>
                  <span
                    v-if="turnstileScope === 'login'"
                    class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    {{ t('cfTurnstileRecommendedTag') }}
                  </span>
                </div>
                <SegmentedControl
                  v-model="turnstileScope"
                  :disabled="!hasTurnstileKeys"
                  :options="[
                    { value: 'off', label: t('cfTurnstileScopeOff') },
                    { value: 'login', label: t('cfTurnstileScopeLogin') },
                    { value: 'global', label: t('cfTurnstileScopeGlobal') }
                  ]"
                />
                <p class="text-xs leading-relaxed text-muted-foreground">{{ turnstileScopeHint }}</p>
              </div>
            </LockedControlGuard>
          </CollapsibleSection>
          <EdgeProtection ref="edge" :form="security" :api-index="apiIndex" :panel="panel" :dirty="dirty" :saving="saving"
            :waf-gate="gate('waf')" :route-gate="gate('workers_routes')" :checking="checking" :legacy="legacy"
            :waf="report?.capabilities?.waf" :zone="form.cf_dns_zone_id" v-model:draft="hostDraft" />
        </template>

        <template v-else-if="activeSettingsSection === 'security'">
          <h1 class="text-xl font-bold tracking-tight">{{ t('navSettingsSecurity') }}</h1>
          <SecurityCenter :form="security" :is-public="form.is_public" :baseline="baseline" :integrated="hasCfToken || legacy" v-model:ua="form.ua" :api-index="apiIndex" :panel="panel" />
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
            <span>Host / Port <FieldHelpTip :text="t('helpPing')" /></span>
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
    <!-- Sticky Bottom Frosted Glass Save Bar -->
    <div class="settings-save emerald-surface sticky bottom-0 z-30 border-t border-border/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
      <div class="mx-auto flex max-w-[880px] items-center justify-between gap-2">
        <span class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground wrap-anywhere">
          <span class="size-2 rounded-full" :class="dirty ? 'bg-amber-500' : 'bg-emerald-500'" />
          <span class="truncate" :title="panel">{{ dirty ? t('settingsUnsavedHint') : panel }}</span>
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            :disabled="loading || saving"
            class="h-9 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            @click="loadSettings"
          >
            {{ t('settingsDiscardBtn') }}
          </button>
          <button
            type="button"
            :disabled="loading || saving || !dirty"
            class="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 dark:bg-emerald-400 dark:text-slate-950 dark:hover:bg-emerald-300"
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
.settings-page .hint { @apply font-normal text-muted-foreground; }
.settings-page .guide { @apply rounded-lg border border-border bg-muted/35 px-3 py-2.5; }
.settings-page summary { @apply cursor-pointer font-semibold; }
.settings-page label { @apply min-w-0 font-medium; }
.settings-page .setting-input {
  @apply mt-1 block h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 font-mono text-xs font-normal focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/15;
}
.settings-page .action {
  @apply inline-flex min-h-9 scroll-my-24 max-w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1 font-medium transition-colors hover:border-emerald-500/50 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50;
}
.settings-page .notice { @apply rounded-lg bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300; }
.settings-page .signal { @apply rounded-lg bg-emerald-500/10 px-3 py-2 font-semibold text-emerald-800 dark:text-emerald-300; }

.settings-page { --input: oklch(0.59 0.015 265); }
.dark .settings-page { --input: oklch(0.56 0.016 265); }
.settings-page input[type="checkbox"] { @apply size-4 shrink-0 cursor-pointer accent-emerald-700 dark:accent-emerald-400; }
.settings-page :is(button,a):active { transform: scale(.98); }
.settings-page :is(button,a,input,textarea,select):focus-visible, .setting-highlight {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
.settings-page > div { overflow-wrap: anywhere; }
body:has(.settings-save) .admin-toast { bottom: calc(7.5rem + env(safe-area-inset-bottom)); }
@media (width < 768px), (pointer: coarse) {
  .settings-page :is(button,a,select,label:has(input),input:not([type="checkbox"],[type="file"])) { min-height: 44px; }
  .settings-page :is(button,a) { min-width: 44px; }
  .settings-page .setting-input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .settings-page :is(button,a):active { transform: none; }
}
</style>
