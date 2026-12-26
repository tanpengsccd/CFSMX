import { normalizeLongHistoryPoints, DEFAULT_LONG_HISTORY_POINTS } from '../shared/historyPoints.js';
export { normalizeLongHistoryPoints, DEFAULT_LONG_HISTORY_POINTS, LONG_HISTORY_POINT_OPTIONS } from '../shared/historyPoints.js';
import {
  normalizeGuestHiddenMetrics,
  serializeGuestHiddenMetrics,
  validateGuestHiddenMetrics
} from '../shared/guestHiddenMetrics.js';
export {
  normalizeGuestHiddenMetrics,
  serializeGuestHiddenMetrics,
  validateGuestHiddenMetrics
} from '../shared/guestHiddenMetrics.js';
import { safeImageUrl, imageFields } from '../shared/appearanceUrl.js';
import { ServiceError } from './serviceError.js';
import { guardStaticBinding, bindingStatement } from '../services/staticBinding.js';
import { validateStaticPatch, STATIC_VISITOR_FIELDS, STATIC_VISITOR_DEFAULTS } from '../shared/staticVisitor.js';
import { alignRoutingPatch, normalizeSecuritySettings, SECURITY_DEFAULTS, SECURITY_FIELDS } from '../shared/securitySettings.js';
import { REPORT_DEFAULTS, normalizeReportSettings } from '../shared/agentReport.js';
import { normalizeStoredNotificationChannelsValue } from '../shared/notificationChannels.js';
import { ADMIN_SECRET_FIELDS, isSecretMaskSentinel } from '../shared/secretMask.js';
import { validateVisitorHostPolicy, normalizeVisitorOnlyHosts } from '../shared/visitorHost.js';
export {
  LEGACY_BUILTIN_EMERALD_OWNER,
  LEGACY_BUILTIN_EMERALD_REPO,
  isLegacyBuiltinEmeraldThemeUrl,
  detectLegacyEmeraldThemeFields,
  getLegacyEmeraldThemeStatus
} from '../shared/themeFallback.js';
import {
  DEFAULT_SITE_TITLE,
  JWT_SECRET_MIN_LENGTH,
  SITE_SETTINGS_CACHE_TTL_MS
} from './config.js';
import { normalizePct } from './traffic.js';
import {
  AUTO_LANGUAGE,
  DEFAULT_NOTIFICATION_LANGUAGE,
  normalizeLanguagePreference,
  normalizeNotificationLanguagePreference
} from '../shared/languages.js';

export const APPEARANCE_FIELDS = ['site_title', 'custom_bg', 'custom_bg_mobile', 'favicon', 'custom_head', 'custom_script', 'csp_static', 'csp_api', 'csp_frame_ancestors', 'csp_admin_frame_ancestors', 'display_mode', 'preferred_theme', 'default_language', 'admin_theme', 'theme_options'];

export const BUILTIN_ADMIN_THEMES = ['builtin'];
export const ADMIN_THEME_FOLLOW = 'follow';

export const REPORT_FIELDS = Object.freeze(Object.keys(REPORT_DEFAULTS));

export const SITE_FIELDS = ['auto_discovery', 'is_public', 'show_price', 'show_expire', 'show_tf', 'show_three_net_details', 'guest_hidden_metrics', 'wss_report_enabled', 'wss_report_hours', 'frontend_ws_timeout_minutes', 'long_history_points', 'tg_notify', 'tg_bot_token', 'tg_chat_id', 'notification_channels', 'notification_timezone', 'notification_language', 'expire_notification_time', 'notification_webhook_enabled', 'notification_webhook_url', 'notification_webhook_method', 'notification_webhook_format', 'notification_webhook_headers', 'notification_webhook_body', 'notification_template', 'turnstile_enabled', 'turnstile_login_enabled', 'turnstile_site_key', 'turnstile_secret_key', 'turnstile_managed_widget', 'jwt_secret', 'username', 'password', 'cloudflare_account_id', 'cloudflare_token', 'cf_token_check_cache', 'cf_dns_enabled', 'cf_dns_token', 'cf_dns_reuse_cf_token', 'cf_dns_zone_id', 'cf_dns_notify', 'custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4', 'custom_ct_name', 'custom_cu_name', 'custom_cm_name', 'custom_bd_name', 'node_1_name', 'node_2_name', 'node_3_name', 'node_4_name', 'expire_reminder', 'resource_alert_rules', 'traffic_alert_threshold', 'theme_url', 'servers_optimized', 'ua', 'app_password', 'visitor_only_hosts', 'static_visitor_handoff_meta', ...STATIC_VISITOR_FIELDS, ...REPORT_FIELDS, ...SECURITY_FIELDS];

// 导出/导入服务器时一并迁移站点与外观设置。以下字段与当前部署的环境强绑定，
// 直接覆盖会让目标站点无法登录、探针失联或告警错位，因此既不导出也不导入：
// - username/password/jwt_secret：覆盖后旧凭据失效，当前登录会被强制退出
// - turnstile_*：站点密钥绑定域名白名单，覆盖后未加白的新域名会直接不可访问
// - ua：自定义 UA 通常配套域名防护规则，覆盖后上报全部失败，机器全部掉线
// - app_password：第三方 App 的共享口令，覆盖后旧口令立即失效、新口令扩散到别的站点
// - resource_alert_rules：规则里存的是服务器 ID，跨站点覆盖后 ID 对不上
// - csp_static/csp_api：CSP 白名单按域名配置，跨站点覆盖会拦掉本站静态资源与接口
// - servers_optimized：历史分区迁移完成标记，跨库覆盖会让目标库重排 history_partition_id
// - cloudflare_token/cf_dns_token/cf_waf_token：高权限 Cloudflare API 令牌不随便携 JSON 导出（D1 原生备份仍保留），避免密钥随迁移文件泄露；cloudflare_account_id 非密钥仍随迁移保留
// - notification_channels：多渠道通知列表包含各渠道密钥与 Webhook Token，禁止随便携 JSON 导出泄露
export const SETTINGS_EXCLUDED_FIELDS = [
  'username',
  'password',
  'jwt_secret',
  'turnstile_enabled',
  'turnstile_login_enabled',
  'turnstile_site_key',
  'turnstile_secret_key',
  'turnstile_managed_widget',
  'ua',
  'app_password',
  'cloudflare_token',
  'cf_token_check_cache',
  'cf_dns_token',
  'cf_waf_token',
  'visitor_only_hosts', 'agent_report_hosts', 'agent_host_mode', 'visitor_host_mode',
  ...SECURITY_FIELDS.filter(k => k.startsWith('cf_access_')),
  'static_visitor_handoff_meta',
  ...STATIC_VISITOR_FIELDS,
  'notification_channels',
  'resource_alert_rules',
  'csp_static',
  'csp_api',
  'csp_frame_ancestors',
  'csp_admin_frame_ancestors',
  'servers_optimized',
  ...REPORT_FIELDS
];

export const IMPORTABLE_SITE_FIELDS = SITE_FIELDS.filter((field) => !SETTINGS_EXCLUDED_FIELDS.includes(field));
export const IMPORTABLE_APPEARANCE_FIELDS = APPEARANCE_FIELDS.filter((field) => !SETTINGS_EXCLUDED_FIELDS.includes(field));

// Tier 3B 严格冻结：探针默认 User-Agent 保持 'cfsm'，与上游 huilang-me/cfsm-agent 及现网 WAF 规则保持协议兼容。
export const DEFAULT_USER_AGENT = 'cfsm';
export const USER_AGENT_MAX_LENGTH = 100;
export const APP_PASSWORD_MIN_LENGTH = 16;
export const APP_PASSWORD_MAX_LENGTH = 32;
export const TG_NOTIFY_MINUTES_MIN = 2;
export const TG_NOTIFY_MINUTES_MAX = 30;
export const TG_NOTIFY_LEGACY_TRUE_MINUTES = 5;
export const EXPIRE_REMINDER_DAYS_MAX = 365;
export const FRONTEND_WS_TIMEOUT_MINUTES_MAX = 1440;
export const DEFAULT_NOTIFICATION_TIMEZONE = 'UTC';
export { DEFAULT_NOTIFICATION_LANGUAGE };
export const DEFAULT_EXPIRE_NOTIFICATION_TIME = '12';
export const ALL_WSS_REPORT_HOURS = Object.freeze(Array.from({ length: 24 }, (_, hour) => hour));
export const RESOURCE_ALERT_WINDOW_MIN = 5;
export const RESOURCE_ALERT_WINDOW_MAX = 10;
export const RESOURCE_ALERT_MODE_CONTINUOUS = 'continuous';
export const RESOURCE_ALERT_MODE_AVERAGE = 'average';
export const RESOURCE_ALERT_RULES_MAX = 20;
export const DEFAULT_NOTIFICATION_TEMPLATE = '{{emoji}}【CFSMX】{{event}}\n\n{{message}}\n\n{{time}}';
export const DEFAULT_NOTIFICATION_WEBHOOK_BODY = '{\n  "title": "{{emoji}} {{event}}",\n  "content": "{{notification}}"\n}';
// 历史内置默认模板列表：仅当 D1 中保存的值与旧内置默认完全一致时自动升级为新 CFSMX 默认模板，
// 用户自定义模板不受影响。
const LEGACY_DEFAULT_NOTIFICATION_TEMPLATES = [
  '{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n{{time}}',
  '{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n时间: {{time}}',
  '{{emoji}}【CF Server Monitor】{{event}}\n服务器: {{client}}\n详情:\n{{message}}\n时间: {{time}}',
  '事件: {{event}}\n服务名: {{client}}\n消息: {{message}}\n时间: {{time}}',
  '【CF Server Monitor】{{event}}\n服务器: {{client}}\n数量: {{count}}\n详情:\n{{message}}\n时间: {{time}}',
  '{{emoji}}【CF Server Monitor】{{event}}\n服务器: {{client}}\n数量: {{count}}\n详情:\n{{message}}\n时间: {{time}}'
];
const LEGACY_DEFAULT_NOTIFICATION_WEBHOOK_BODIES = [
  '{\n  "event": "{{event}}",\n  "client": "{{client}}",\n  "message": "{{message}}",\n  "time": "{{time}}"\n}',
  '{\n  "title": "{{title}}",\n  "event": "{{event}}",\n  "client": "{{client}}",\n  "clients": "{{clients}}",\n  "count": "{{count}}",\n  "message": "{{message}}",\n  "notification": "{{notification}}",\n  "time": "{{time}}"\n}',
  '{\n  "title": "{{event}}",\n  "content": "{{notification}}"\n}'
];
export const NOTIFICATION_WEBHOOK_METHODS = ['GET', 'POST'];
export const NOTIFICATION_WEBHOOK_FORMATS = ['json', 'form', 'text'];
export const RESOURCE_ALERT_METRIC_CPU = 'cpu';
export const RESOURCE_ALERT_METRIC_RAM = 'ram';
export const RESOURCE_ALERT_METRIC_DISK = 'disk';
export const RESOURCE_ALERT_METRIC_NET_IN = 'netIn';
export const RESOURCE_ALERT_METRIC_NET_OUT = 'netOut';
export const RESOURCE_ALERT_METRIC_TCP_CONN = 'tcpConn';
export const RESOURCE_ALERT_METRIC_UDP_CONN = 'udpConn';
export const RESOURCE_ALERT_METRICS = [
  RESOURCE_ALERT_METRIC_CPU,
  RESOURCE_ALERT_METRIC_RAM,
  RESOURCE_ALERT_METRIC_DISK,
  RESOURCE_ALERT_METRIC_NET_IN,
  RESOURCE_ALERT_METRIC_NET_OUT,
  RESOURCE_ALERT_METRIC_TCP_CONN,
  RESOURCE_ALERT_METRIC_UDP_CONN
];
// 连接数类指标的阈值是绝对数量，不是百分比或 Mbps。
const RESOURCE_ALERT_CONNECTION_METRICS = [
  RESOURCE_ALERT_METRIC_TCP_CONN,
  RESOURCE_ALERT_METRIC_UDP_CONN
];
const RESOURCE_ALERT_CONNECTION_THRESHOLD_MAX = 10000000;
const BYTES_PER_MEGABIT = 1000 * 1000 / 8;
let cachedSiteSettings = null;
let siteSettingsCacheExpiry = 0;
let siteSettingsInFlight = null;
let siteSettingsCacheGeneration = 0;
let cachedAppearanceOptions = null;
let appearanceOptionsCacheExpiry = 0;

const defaults = {
  site_title: DEFAULT_SITE_TITLE,
  custom_bg: '',
  custom_bg_mobile: '',
  favicon: '',
  custom_head: '',
  custom_script: '',
  csp_static: '',
  csp_api: '',
  csp_frame_ancestors: '',
  csp_admin_frame_ancestors: '',
  display_mode: 'ring',
  preferred_theme: 'auto',
  default_language: 'auto',
  admin_theme: 'builtin',
  theme_options: {},
  auto_discovery: 'false',
  is_public: 'true',
  show_price: 'true',
  show_expire: 'true',
  show_tf: 'true',
  show_three_net_details: 'true',
  guest_hidden_metrics: '[]',
  wss_report_enabled: 'true',
  wss_report_hours: [...ALL_WSS_REPORT_HOURS],
  frontend_ws_timeout_minutes: '0',
  long_history_points: String(DEFAULT_LONG_HISTORY_POINTS),
  tg_notify: '0',
  tg_bot_token: '',
  tg_chat_id: '',
  notification_channels: '',
  notification_timezone: DEFAULT_NOTIFICATION_TIMEZONE,
  notification_language: DEFAULT_NOTIFICATION_LANGUAGE,
  expire_notification_time: DEFAULT_EXPIRE_NOTIFICATION_TIME,
  notification_webhook_enabled: 'false',
  notification_webhook_url: '',
  notification_webhook_method: 'POST',
  notification_webhook_format: 'json',
  notification_webhook_headers: '',
  notification_webhook_body: DEFAULT_NOTIFICATION_WEBHOOK_BODY,
  notification_template: DEFAULT_NOTIFICATION_TEMPLATE,
  turnstile_enabled: 'false',
  turnstile_login_enabled: 'false',
  turnstile_site_key: '',
  turnstile_secret_key: '',
  turnstile_managed_widget: '',
  jwt_secret: '',
  cloudflare_account_id: '',
  cloudflare_token: '',
  cf_token_check_cache: '',
  cf_dns_enabled: 'false',
  cf_dns_token: '',
  cf_dns_reuse_cf_token: 'true',
  cf_dns_zone_id: '',
  cf_dns_notify: 'true',
  custom_ct: 'gd-ct-dualstack.ip.zstaticcdn.com',
  custom_cu: 'gd-cu-dualstack.ip.zstaticcdn.com',
  custom_cm: 'gd-cm-dualstack.ip.zstaticcdn.com',
  custom_bd: '',
  node_1: '',
  node_2: '',
  node_3: '',
  node_4: '',
  custom_ct_name: '电信',
  custom_cu_name: '联通',
  custom_cm_name: '移动',
  custom_bd_name: 'BGP',
  node_1_name: 'Node 1',
  node_2_name: 'Node 2',
  node_3_name: 'Node 3',
  node_4_name: 'Node 4',
  expire_reminder: '0',
  resource_alert_rules: [],
  traffic_alert_threshold: '0',
  theme_url: '',
  servers_optimized: 'false',
  ua: DEFAULT_USER_AGENT,
  app_password: '',
  visitor_only_hosts: '',
  ...STATIC_VISITOR_DEFAULTS,
  ...REPORT_DEFAULTS,
  ...SECURITY_DEFAULTS
};

// 自定义 UA 会同时出现在四个载体上：上报请求头、/update 响应头、agent 的 config.conf、
// 安装命令（shell / PowerShell / docker -e）。因此只放行一套在所有载体上都安全的字符：
// 字母、数字、空格，以及 . _ - / , : ; ( ) + = @ # * ? ~
// 排除项及其原因：引号和反斜杠破坏 KV 格式；单引号破坏 shell 引号；反引号/$/&/|/<>/^ 破坏
// shell 语义；% 会被误当转义；! 在部分 shell 有历史展开；非 ASCII 会让 header 写入直接报错。
const USER_AGENT_ALLOWED_RE = /^[A-Za-z0-9 _.\-/,:;()+=@#*?~]+$/;

export function validateUserAgent(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { valid: true, value: DEFAULT_USER_AGENT };
  if (raw.length > USER_AGENT_MAX_LENGTH) return { valid: false, value: DEFAULT_USER_AGENT };
  if (!USER_AGENT_ALLOWED_RE.test(raw)) {
    return { valid: false, value: DEFAULT_USER_AGENT };
  }
  return { valid: true, value: raw };
}

export function sanitizeUserAgent(value) {
  const result = validateUserAgent(value);
  return result.valid ? result.value : DEFAULT_USER_AGENT;
}

// 第三方 App / iOS 小组件使用的共享口令：留空表示不启用，启用时必须 16-32 位。
// 只允许可见 ASCII 且不含空格，保证能原样放进请求头。
const APP_PASSWORD_ALLOWED_RE = /^[\x21-\x7E]+$/;

export function validateAppPassword(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { valid: true, value: '' };
  if (raw.length < APP_PASSWORD_MIN_LENGTH || raw.length > APP_PASSWORD_MAX_LENGTH) {
    return { valid: false, value: '' };
  }
  if (!APP_PASSWORD_ALLOWED_RE.test(raw)) {
    return { valid: false, value: '' };
  }
  return { valid: true, value: raw };
}

// 读到非法值（例如手改库、旧数据）时按未启用处理，避免带着异常值继续放行。
export function normalizeAppPassword(value) {
  const result = validateAppPassword(value);
  return result.valid ? result.value : '';
}

export function normalizeFrontendWsTimeoutMinutes(value) {
  const minutes = Number(value);
  return String(
    Number.isInteger(minutes) && minutes >= 0 && minutes <= FRONTEND_WS_TIMEOUT_MINUTES_MAX
      ? minutes
      : 0
  );
}

export function normalizeTgNotify(value) {
  if (value === true || value === 'true') return String(TG_NOTIFY_LEGACY_TRUE_MINUTES);
  if (
    value === false ||
    value === 'false' ||
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return '0';
  }

  const minutes = Number(value);
  if (
    Number.isInteger(minutes) &&
    (minutes === 0 || (minutes >= TG_NOTIFY_MINUTES_MIN && minutes <= TG_NOTIFY_MINUTES_MAX))
  ) {
    return String(minutes);
  }

  return '0';
}

export function getTgNotifyMinutes(value) {
  return Number(normalizeTgNotify(value));
}

export function normalizeExpireReminder(value) {
  if (value === true || value === 'true') return String(EXPIRE_REMINDER_DAYS_MAX);
  if (
    value === false ||
    value === 'false' ||
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return '0';
  }

  const days = Number(value);
  if (Number.isInteger(days) && days >= 0 && days <= EXPIRE_REMINDER_DAYS_MAX) {
    return String(days);
  }

  return '0';
}

export function getExpireReminderDays(value) {
  return Number(normalizeExpireReminder(value));
}

// 月流量告警全局阈值：百分比整数，夹 0..100（'0'/''=关闭），以字符串存储与其它数值设置一致
export function normalizeTrafficAlertThreshold(value) {
  return String(normalizePct(value));
}

export function normalizeNotificationTimezone(value) {
  const timezone = String(value || '').trim();
  if (!timezone || timezone.length > 64) return DEFAULT_NOTIFICATION_TIMEZONE;

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0));
    return timezone;
  } catch (_) {
    return DEFAULT_NOTIFICATION_TIMEZONE;
  }
}

export function normalizeExpireNotificationTime(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return DEFAULT_EXPIRE_NOTIFICATION_TIME;
  const legacyTimeMatch = raw.match(/^([01]?\d|2[0-3]):[0-5]\d$/);
  const hour = Number(legacyTimeMatch ? legacyTimeMatch[1] : raw);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23
    ? String(hour)
    : DEFAULT_EXPIRE_NOTIFICATION_TIME;
}

export function normalizeNotificationWebhookMethod(value) {
  const method = String(value || '').trim().toUpperCase();
  return NOTIFICATION_WEBHOOK_METHODS.includes(method) ? method : 'POST';
}

export function normalizeNotificationWebhookFormat(value) {
  const format = String(value || '').trim().toLowerCase();
  return NOTIFICATION_WEBHOOK_FORMATS.includes(format) ? format : 'json';
}

export function normalizeNotificationWebhookHeaders(value) {
  return String(value || '').slice(0, 4000);
}

export function normalizeNotificationWebhookBody(value) {
  const body = String(value || '').trim();
  if (LEGACY_DEFAULT_NOTIFICATION_WEBHOOK_BODIES.includes(body)) {
    return DEFAULT_NOTIFICATION_WEBHOOK_BODY;
  }
  return (body || DEFAULT_NOTIFICATION_WEBHOOK_BODY).slice(0, 8000);
}

export function normalizeNotificationTemplate(value) {
  const template = String(value || '').trim();
  if (LEGACY_DEFAULT_NOTIFICATION_TEMPLATES.includes(template)) {
    return DEFAULT_NOTIFICATION_TEMPLATE;
  }
  return (template || DEFAULT_NOTIFICATION_TEMPLATE).slice(0, 4000);
}

export function normalizeResourceAlertWindowMinutes(value) {
  const minutes = Number(value);
  if (
    Number.isInteger(minutes) &&
    (minutes === 0 || (minutes >= RESOURCE_ALERT_WINDOW_MIN && minutes <= RESOURCE_ALERT_WINDOW_MAX))
  ) {
    return String(minutes);
  }
  return '0';
}

export function normalizeResourceAlertIntervalMinutes(value) {
  const normalized = normalizeResourceAlertWindowMinutes(value);
  return normalized === '0' ? String(RESOURCE_ALERT_WINDOW_MIN) : normalized;
}

export function normalizeResourceAlertPercent(value) {
  if (value === undefined || value === null || value === '') return '0';
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) return '0';
  return String(Math.round(number * 100) / 100);
}

export function normalizeResourceAlertMbps(value) {
  if (value === undefined || value === null || value === '') return '0';
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100000) return '0';
  return String(Math.round(number * 100) / 100);
}

function normalizeResourceAlertConnectionCount(value) {
  if (value === undefined || value === null || value === '') return '0';
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > RESOURCE_ALERT_CONNECTION_THRESHOLD_MAX) return '0';
  return String(Math.round(number));
}

function isResourceAlertConnectionMetric(metric) {
  return RESOURCE_ALERT_CONNECTION_METRICS.includes(metric);
}

export function normalizeResourceAlertMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return mode === RESOURCE_ALERT_MODE_CONTINUOUS
    ? RESOURCE_ALERT_MODE_CONTINUOUS
    : RESOURCE_ALERT_MODE_AVERAGE;
}

export function normalizeResourceAlertMetric(value) {
  const metric = String(value || '').trim();
  return RESOURCE_ALERT_METRICS.includes(metric) ? metric : RESOURCE_ALERT_METRIC_CPU;
}

function parseResourceAlertRulesValue(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

function hasExplicitResourceAlertRulesValue(value) {
  if (Array.isArray(value)) return true;
  return typeof value === 'string' && value.trim() !== '';
}

function normalizeResourceAlertRuleId(value, index) {
  const id = String(value || '').trim().replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64);
  return id || `rule_${index + 1}`;
}

function normalizeResourceAlertRuleName(value, metric, index) {
  const name = String(value || '').trim().slice(0, 80);
  if (name) return name;
  const labels = {
    [RESOURCE_ALERT_METRIC_CPU]: 'CPU',
    [RESOURCE_ALERT_METRIC_RAM]: 'RAM',
    [RESOURCE_ALERT_METRIC_DISK]: 'DISK',
    [RESOURCE_ALERT_METRIC_NET_IN]: 'NET In',
    [RESOURCE_ALERT_METRIC_NET_OUT]: 'NET Out',
    [RESOURCE_ALERT_METRIC_TCP_CONN]: 'TCP Conn',
    [RESOURCE_ALERT_METRIC_UDP_CONN]: 'UDP Conn'
  };
  return `${labels[metric] || 'Resource'} Alert ${index + 1}`;
}

function normalizeResourceAlertServers(value) {
  const source = Array.isArray(value)
    ? value
    : (Array.isArray(value?.servers) ? value.servers : []);
  const seen = new Set();
  const servers = [];
  for (const item of source) {
    const id = String(item || '').trim();
    if (!id || id.length > 64 || !/^[A-Za-z0-9._:-]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    servers.push(id);
  }
  return servers.slice(0, 1000);
}

function getDefaultResourceAlertThreshold(metric) {
  if (isResourceAlertConnectionMetric(metric)) return '1000';
  return metric === RESOURCE_ALERT_METRIC_NET_IN || metric === RESOURCE_ALERT_METRIC_NET_OUT
    ? '100'
    : '80';
}

export function normalizeResourceAlertThreshold(value, metric) {
  const fallback = getDefaultResourceAlertThreshold(metric);
  let normalized;
  if (isResourceAlertConnectionMetric(metric)) {
    normalized = normalizeResourceAlertConnectionCount(value);
  } else if (metric === RESOURCE_ALERT_METRIC_NET_IN || metric === RESOURCE_ALERT_METRIC_NET_OUT) {
    normalized = normalizeResourceAlertMbps(value);
  } else {
    normalized = normalizeResourceAlertPercent(value);
  }
  return Number(normalized) > 0 ? normalized : fallback;
}

export function normalizeResourceAlertRule(rule, index = 0) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null;
  const metric = normalizeResourceAlertMetric(rule.metric);
  const intervalMinutes = normalizeResourceAlertIntervalMinutes(
    rule.intervalMinutes ?? rule.windowMinutes ?? rule.interval ?? rule.minutes
  );

  return {
    id: normalizeResourceAlertRuleId(rule.id, index),
    name: normalizeResourceAlertRuleName(rule.name, metric, index),
    metric,
    threshold: normalizeResourceAlertThreshold(rule.threshold, metric),
    servers: normalizeResourceAlertServers(rule.servers ?? rule.serverIds),
    intervalMinutes,
    mode: normalizeResourceAlertMode(rule.mode)
  };
}

export function normalizeResourceAlertRules(value) {
  const explicitRulesValue = hasExplicitResourceAlertRulesValue(value);
  const source = parseResourceAlertRulesValue(value);
  const seenIds = new Set();
  const rules = source
    .slice(0, RESOURCE_ALERT_RULES_MAX)
    .map((rule, index) => normalizeResourceAlertRule(rule, index))
    .filter(Boolean)
    .map((rule, index) => {
      let id = rule.id;
      if (seenIds.has(id)) {
        const suffix = `_${index + 1}`;
        id = `${id.slice(0, Math.max(0, 64 - suffix.length))}${suffix}`;
        let attempt = index + 1;
        while (seenIds.has(id)) {
          attempt += 1;
          const nextSuffix = `_${attempt}`;
          id = `${rule.id.slice(0, Math.max(0, 64 - nextSuffix.length))}${nextSuffix}`;
        }
      }
      seenIds.add(id);
      return { ...rule, id };
    });

  if (rules.length > 0 || explicitRulesValue) return rules;
  return [];
}

export function getResourceAlertRuleThresholds(rule) {
  const metric = normalizeResourceAlertMetric(rule?.metric);
  const threshold = Number(normalizeResourceAlertThreshold(rule?.threshold, metric));
  return {
    cpuPercent: metric === RESOURCE_ALERT_METRIC_CPU ? threshold : 0,
    ramPercent: metric === RESOURCE_ALERT_METRIC_RAM ? threshold : 0,
    diskPercent: metric === RESOURCE_ALERT_METRIC_DISK ? threshold : 0,
    netInBps: metric === RESOURCE_ALERT_METRIC_NET_IN ? threshold * BYTES_PER_MEGABIT : 0,
    netOutBps: metric === RESOURCE_ALERT_METRIC_NET_OUT ? threshold * BYTES_PER_MEGABIT : 0,
    netTotalBps: 0,
    tcpConn: metric === RESOURCE_ALERT_METRIC_TCP_CONN ? threshold : 0,
    udpConn: metric === RESOURCE_ALERT_METRIC_UDP_CONN ? threshold : 0
  };
}

export function getResourceAlertConfig(settings = {}) {
  const rules = normalizeResourceAlertRules(settings.resource_alert_rules, settings);

  return {
    enabled: rules.length > 0,
    rules,
    hasRules: rules.length > 0
  };
}

export function generateRandomSecret(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let result = '';
  for (const byte of bytes) {
    result += byte.toString(16).padStart(2, '0');
  }
  return result;
}

export function isValidJwtSecret(secret) {
  return typeof secret === 'string' && secret.length >= JWT_SECRET_MIN_LENGTH;
}

function tryParseJSON(str) {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch (e) {
    return null;
  }
}

function copyFields(target, source, fields) {
  if (!source || typeof source !== 'object') return;
  for (const field of fields) {
    if (source[field] !== undefined) {
      target[field] = source[field];
    }
  }
}

function parseDisplayMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  if (mode === 'list') return 'table';
  if (mode === 'bar' || mode === 'ring' || mode === 'table') return mode;
  return undefined;
}

export function normalizeDisplayMode(value, fallback = 'bar') {
  return parseDisplayMode(value) ?? (fallback === 'ring' || fallback === 'table' ? fallback : 'bar');
}

export function normalizePreferredTheme(value, fallback = 'auto') {
  const theme = String(value || '').trim().toLowerCase();
  if (theme === 'dark' || theme === 'light' || theme === 'auto') return theme;
  return fallback === 'dark' || fallback === 'light' ? fallback : 'auto';
}

export function normalizeGithubTreeThemeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return '';
    if (url.username || url.password || url.search || url.hash) return '';

    const parts = url.pathname.split('/').filter(Boolean);
    const ref = parts[3];
    if (
      parts.length < 4 ||
      parts[2] !== 'tree' ||
      !/^[A-Za-z0-9._-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9._-]+$/.test(parts[1]) ||
      !/^[A-Za-z0-9._-]+$/.test(ref) ||
      parts.some(part => part === '.' || part === '..' || /[%\\]/.test(part))
    ) {
      return '';
    }

    return `https://github.com/${parts.join('/')}`;
  } catch (_) {
    return '';
  }
}

export function validateAdminTheme(value) {
  if (value === undefined || value === null) return 'builtin';
  const raw = String(value).trim();
  if (!raw) return 'builtin';
  const lower = raw.toLowerCase();
  if (lower === 'builtin' || lower === ADMIN_THEME_FOLLOW) {
    return lower;
  }
  const normalizedUrl = normalizeGithubTreeThemeUrl(raw);
  return normalizedUrl || null;
}

export function normalizeAdminTheme(value, fallback = 'builtin') {
  const validated = validateAdminTheme(value);
  return validated !== null ? validated : fallback;
}

export function normalizeDefaultLanguage(value, fallback = AUTO_LANGUAGE) {
  return normalizeLanguagePreference(value, fallback);
}

export function normalizeNotificationLanguage(value) {
  return normalizeNotificationLanguagePreference(value);
}

export function normalizeBooleanSetting(value, fallback = 'false') {
  if (value === true || value === 1) return 'true';
  if (value === false || value === 0) return 'false';
  if (value === null || value === undefined || value === '') {
    return fallback === 'true' ? 'true' : 'false';
  }

  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return 'true';
  if (['false', '0', 'no', 'off'].includes(normalized)) return 'false';
  return fallback === 'true' ? 'true' : 'false';
}

export function normalizeWssReportHours(value) {
  if (value === undefined || value === null || value === '') {
    return [...ALL_WSS_REPORT_HOURS];
  }

  let source = value;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch (_) {
      source = source.split(',').map(item => item.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(source)) return [...ALL_WSS_REPORT_HOURS];

  return Array.from(new Set(source
    .map(hour => {
      if (typeof hour === 'number') return hour;
      if (typeof hour === 'string' && /^\d{1,2}$/.test(hour.trim())) return Number(hour);
      return NaN;
    })
    .filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23)))
    .sort((a, b) => a - b);
}

export function isWssReportConfigured(settings = {}) {
  return normalizeBooleanSetting(settings?.wss_report_enabled) === 'true';
}

export function hasWssScheduleChange(settings, patch) {
  if (patch.wss_report_enabled !== undefined && isWssReportConfigured(settings) !== isWssReportConfigured(patch)) return true;
  return patch.wss_report_hours !== undefined &&
    normalizeWssReportHours(settings?.wss_report_hours).join(',') !== normalizeWssReportHours(patch.wss_report_hours).join(',');
}

export function getWssReportScheduleState(settings = {}, now = Date.now()) {
  const date = now instanceof Date ? now : new Date(now);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;

  if (!isWssReportConfigured(settings)) {
    return {
      configured: false,
      active: false,
      mode: 'disabled',
      reason: 'wss_disabled'
    };
  }

  const hours = normalizeWssReportHours(settings?.wss_report_hours);
  if (hours.length === 0) {
    return {
      configured: true,
      active: false,
      mode: 'inactive',
      reason: 'wss_schedule_empty'
    };
  }

  const currentHour = safeDate.getUTCHours();
  if (hours.includes(currentHour)) {
    return {
      configured: true,
      active: true,
      mode: 'active',
      reason: 'wss_schedule_active'
    };
  }

  return {
    configured: true,
    active: false,
    mode: 'inactive',
    reason: 'wss_schedule_inactive'
  };
}

export function isWssReportEnabled(settings = {}, now = Date.now()) {
  return getWssReportScheduleState(settings, now).active;
}

// 仅历史单键配置参与缺字段回退，新 JSON 字段沿用默认值。
const legacyKeys = new Set([
  'site_title', 'custom_bg', 'custom_head', 'custom_script',
  'is_public', 'show_price', 'show_expire', 'show_tf', 'tg_notify', 'tg_bot_token', 'tg_chat_id',
  'turnstile_enabled', 'turnstile_login_enabled', 'turnstile_site_key', 'turnstile_secret_key',
  'jwt_secret', 'username', 'password', 'cloudflare_account_id', 'cloudflare_token', 'expire_reminder',
  'custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'custom_ct_name', 'custom_cu_name', 'custom_cm_name', 'custom_bd_name',
]);
const LEGACY_FALLBACK_EXEMPT_FIELDS = new Set(
  [...SITE_FIELDS, ...APPEARANCE_FIELDS].filter(field => !legacyKeys.has(field))
);

function normalizeStoredReportFields(target) {
  for (const key of ['agent_report_host', 'agent_report_path']) {
    try {
      const normalized = normalizeReportSettings({ [key]: target[key] ?? REPORT_DEFAULTS[key] });
      target[key] = normalized[key] ?? REPORT_DEFAULTS[key];
    } catch (_) {
      target[key] = REPORT_DEFAULTS[key];
    }
  }
  target.agent_report_host_only = normalizeBooleanSetting(target.agent_report_host_only, REPORT_DEFAULTS.agent_report_host_only);
  target.agent_report_host_block_web = normalizeBooleanSetting(target.agent_report_host_block_web, REPORT_DEFAULTS.agent_report_host_block_web);
  target.agent_allow_legacy_update = normalizeBooleanSetting(target.agent_allow_legacy_update, REPORT_DEFAULTS.agent_allow_legacy_update);
  target.agent_ws_require_handshake_auth = normalizeBooleanSetting(target.agent_ws_require_handshake_auth, REPORT_DEFAULTS.agent_ws_require_handshake_auth);
}

function normalizeStoredSecurityFields(target) {
  for (const key of SECURITY_FIELDS) {
    try {
      const normalized = normalizeSecuritySettings({ [key]: target[key] ?? SECURITY_DEFAULTS[key] });
      target[key] = normalized[key] ?? SECURITY_DEFAULTS[key];
    } catch (_) {
      target[key] = SECURITY_DEFAULTS[key];
    }
  }
}

function isMissingSettingsTableError(error) {
  const message = error && error.message ? error.message : String(error || '');
  return /no such table:?\s*(?:main\.)?settings\b/i.test(message);
}

function hasMissingFields(source, fields) {
  if (!source || typeof source !== 'object') return true;
  return fields.some(field => source[field] === undefined && !LEGACY_FALLBACK_EXEMPT_FIELDS.has(field));
}

async function loadLegacySettings(db, fields, source) {
  const legacy = {};
  const fieldSet = new Set(fields);
  const missing = fields.filter(field => source?.[field] === undefined && legacyKeys.has(field));
  if (!missing.length) return legacy;
  // 键名只来自上面的固定白名单，不拼接配置值。
  const keys = missing.map(field => `'${field}'`).join(',');
  const { results } = await db.prepare(`SELECT key, value FROM settings WHERE key IN (${keys})`).all();
  if (results && results.length > 0) {
    results.forEach(r => {
      if (fieldSet.has(r.key)) {
        legacy[r.key] = r.value;
      }
    });
  }
  return legacy;
}

async function saveJwtSecretIfMissing(db, secret) {
  await db.prepare(`
    INSERT INTO settings (key, value)
    VALUES ('site_options', json_object('jwt_secret', ?))
    ON CONFLICT(key) DO UPDATE SET value = CASE
      WHEN json_valid(value)
        AND typeof(json_extract(value, '$.jwt_secret')) = 'text'
        AND length(json_extract(value, '$.jwt_secret')) >= ?
      THEN value
      WHEN json_valid(value)
      THEN json_set(value, '$.jwt_secret', ?)
      ELSE json_object('jwt_secret', ?)
    END
  `).bind(secret, JWT_SECRET_MIN_LENGTH, secret, secret).run();

  const siteRow = await db.prepare(
    "SELECT value FROM settings WHERE key = 'site_options'"
  ).first();
  const siteOptions = siteRow && siteRow.value
    ? tryParseJSON(siteRow.value)
    : null;

  return isValidJwtSecret(siteOptions?.jwt_secret) ? siteOptions.jwt_secret : secret;
}

async function ensurePersistedJwtSecret(db, result, siteOptions) {
  if (isValidJwtSecret(siteOptions?.jwt_secret)) {
    return siteOptions.jwt_secret;
  }

  const secret = isValidJwtSecret(result.jwt_secret)
    ? result.jwt_secret
    : generateRandomSecret(32);

  return saveJwtSecretIfMissing(db, secret);
}

async function fetchSiteSettingsFromDb(db, { skipJwtPersist = false } = {}) {
  const result = { ...defaults };
  let siteOptions = null;

  try {
    const siteRow = await db.prepare(
      "SELECT value FROM settings WHERE key = 'site_options'"
    ).first();
    if (siteRow) {
      const parsed = tryParseJSON(siteRow.value);
      if (parsed) {
        siteOptions = parsed;
      }
    }

    if (hasMissingFields(siteOptions, SITE_FIELDS)) {
      copyFields(result, await loadLegacySettings(db, SITE_FIELDS, siteOptions), SITE_FIELDS);
    }
    copyFields(result, siteOptions, SITE_FIELDS);

    let hasPersistedJwt = isValidJwtSecret(siteOptions?.jwt_secret) && isValidJwtSecret(result.jwt_secret);
    if (!hasPersistedJwt && !skipJwtPersist) {
      result.jwt_secret = await ensurePersistedJwtSecret(db, result, siteOptions);
      hasPersistedJwt = isValidJwtSecret(result.jwt_secret);
    }
    result.tg_notify = normalizeTgNotify(result.tg_notify);
    result.expire_reminder = normalizeExpireReminder(result.expire_reminder);
    result.long_history_points = normalizeLongHistoryPoints(result.long_history_points);
    result.resource_alert_rules = normalizeResourceAlertRules(result.resource_alert_rules);
    result.auto_discovery = normalizeBooleanSetting(result.auto_discovery);
    result.show_three_net_details = normalizeBooleanSetting(result.show_three_net_details, defaults.show_three_net_details);
    result.guest_hidden_metrics = serializeGuestHiddenMetrics(result.guest_hidden_metrics);
    result.wss_report_enabled = normalizeBooleanSetting(result.wss_report_enabled, defaults.wss_report_enabled);
    result.wss_report_hours = normalizeWssReportHours(result.wss_report_hours);
    result.frontend_ws_timeout_minutes = normalizeFrontendWsTimeoutMinutes(result.frontend_ws_timeout_minutes);
    result.notification_webhook_enabled = normalizeBooleanSetting(result.notification_webhook_enabled);
    result.notification_webhook_method = normalizeNotificationWebhookMethod(result.notification_webhook_method);
    result.notification_webhook_format = normalizeNotificationWebhookFormat(result.notification_webhook_format);
    result.notification_webhook_headers = normalizeNotificationWebhookHeaders(result.notification_webhook_headers);
    result.notification_webhook_body = normalizeNotificationWebhookBody(result.notification_webhook_body);
    result.notification_template = normalizeNotificationTemplate(result.notification_template);
    result.notification_channels = normalizeStoredNotificationChannelsValue(result.notification_channels);
    result.notification_timezone = normalizeNotificationTimezone(result.notification_timezone);
    result.notification_language = normalizeNotificationLanguage(result.notification_language);
    result.expire_notification_time = normalizeExpireNotificationTime(result.expire_notification_time);
    result.traffic_alert_threshold = normalizeTrafficAlertThreshold(result.traffic_alert_threshold);
    result.ua = sanitizeUserAgent(result.ua);
    result.app_password = normalizeAppPassword(result.app_password);
    result.cf_dns_enabled = normalizeBooleanSetting(result.cf_dns_enabled, defaults.cf_dns_enabled);
    result.cf_dns_reuse_cf_token = normalizeBooleanSetting(result.cf_dns_reuse_cf_token, defaults.cf_dns_reuse_cf_token);
    result.cf_dns_notify = normalizeBooleanSetting(result.cf_dns_notify, defaults.cf_dns_notify);
    result.cf_dns_token = String(result.cf_dns_token ?? '').trim();
    result.cf_dns_zone_id = String(result.cf_dns_zone_id ?? '').trim();
    result.cf_token_check_cache = typeof result.cf_token_check_cache === 'string' ? result.cf_token_check_cache.trim() : '';
    result.turnstile_managed_widget = typeof result.turnstile_managed_widget === 'string' ? result.turnstile_managed_widget.trim() : '';
    const storedVisitor = normalizeVisitorOnlyHosts(result.visitor_only_hosts);
    result.visitor_only_hosts = storedVisitor.ok ? storedVisitor.value : '';
    normalizeStoredReportFields(result);
    normalizeStoredSecurityFields(result);
    alignHosts(result, siteOptions || {});
    return { ok: true, value: result, cacheable: hasPersistedJwt || !skipJwtPersist };
  } catch (error) {
    const missingTable = isMissingSettingsTableError(error);
    if (!missingTable) {
      console.error('加载站点设置失败:', error);
    }
    return { ok: false, error, missingTable };
  }
}

export async function loadSiteSettings(db, options = {}) {
  const forceRefresh = options === true || Boolean(options && options.forceRefresh);
  const throwOnColdFailure = Boolean(options && typeof options === 'object' && options.throwOnColdFailure);
  const skipJwtPersist = Boolean(options && typeof options === 'object' && options.skipJwtPersist);
  const now = Date.now();
  if (!forceRefresh && cachedSiteSettings && now < siteSettingsCacheExpiry) {
    debug('Settings缓存命中');
    return cachedSiteSettings;
  }
  debug('Settings缓存更新');

  const generation = siteSettingsCacheGeneration;
  const canShareFlight = !forceRefresh && !skipJwtPersist;
  let flight = !forceRefresh ? siteSettingsInFlight : null;
  if (!flight || (!skipJwtPersist && flight.skipJwtPersist)) {
    const run = fetchSiteSettingsFromDb(db, { skipJwtPersist }).finally(() => {
      if (siteSettingsInFlight === run) {
        siteSettingsInFlight = null;
      }
    });
    run.skipJwtPersist = skipJwtPersist;
    if (!forceRefresh && (canShareFlight || !siteSettingsInFlight)) {
      siteSettingsInFlight = run;
    }
    flight = run;
  }

  let outcome;
  try {
    outcome = await flight;
  } catch (_) {
    // If awaiting a shared in-flight D1 promise crosses Cloudflare Worker request I/O boundaries,
    // recover cleanly inside the current request's own I/O context without poisoning the cache.
    if (siteSettingsInFlight === flight) {
      siteSettingsInFlight = null;
    }
    outcome = await fetchSiteSettingsFromDb(db, { skipJwtPersist });
  }
  const completedAt = Date.now();
  if (outcome.ok) {
    if (generation === siteSettingsCacheGeneration && outcome.cacheable) {
      cachedSiteSettings = outcome.value;
      siteSettingsCacheExpiry = completedAt + SITE_SETTINGS_CACHE_TTL_MS;
    }
    return outcome.value;
  }

  if (options?.requireFresh) throw outcome.error;
  if (cachedSiteSettings) {
    // 保留上次配置，避免 D1 抖动把通知与隔离策略重置为默认值。
    // 沿用 120s 刷新间隔，防止缓存过期后每次请求都重试 D1；强制刷新仍可提前恢复。
    if (generation === siteSettingsCacheGeneration) {
      siteSettingsCacheExpiry = completedAt + SITE_SETTINGS_CACHE_TTL_MS;
    }
    return cachedSiteSettings;
  }

  if (outcome.missingTable) {
    return { ...defaults };
  }

  if (throwOnColdFailure) {
    throw outcome.error;
  }

  const fallback = { ...defaults };
  if (generation === siteSettingsCacheGeneration) {
    cachedSiteSettings = fallback;
    siteSettingsCacheExpiry = completedAt + SITE_SETTINGS_CACHE_TTL_MS;
  }
  return fallback;
}

export function clearSiteSettingsCache() {
  cachedSiteSettings = null;
  siteSettingsCacheExpiry = 0;
  siteSettingsInFlight = null;
  siteSettingsCacheGeneration += 1;
}

// 外观设置的公共归一化。只处理实际存在的字段：老库可能还靠 legacy 单键存这几项，
// 凭空补默认值会把原设置覆盖掉。
export function normalizeAppearanceOptions(options = {}) {
  if (!isValidThemeOptions(options.theme_options)) {
    delete options.theme_options;
  }
  if ('display_mode' in options) {
    options.display_mode = normalizeDisplayMode(options.display_mode, defaults.display_mode);
  }
  if ('preferred_theme' in options) {
    options.preferred_theme = normalizePreferredTheme(options.preferred_theme);
  }
  if ('default_language' in options) {
    options.default_language = normalizeDefaultLanguage(options.default_language);
  }
  if ('admin_theme' in options) {
    options.admin_theme = normalizeAdminTheme(options.admin_theme, defaults.admin_theme);
  }
  return options;
}

export async function loadAppearanceOptions(db) {
  const now = Date.now();
  if (cachedAppearanceOptions && now < appearanceOptionsCacheExpiry) {
    debug('Appearance缓存命中');
    return cachedAppearanceOptions;
  }
  debug('Appearance缓存更新');

  const result = {};
  copyFields(result, defaults, APPEARANCE_FIELDS);
  let appearanceOptions = null;

  try {
    const appearanceRow = await db.prepare(
      "SELECT value FROM settings WHERE key = 'appearance_options'"
    ).first();
    if (appearanceRow) {
      const parsed = tryParseJSON(appearanceRow.value);
      if (parsed) {
        appearanceOptions = parsed;
      }
    }

    const needsLegacyAppearance = hasMissingFields(appearanceOptions, APPEARANCE_FIELDS);
    if (needsLegacyAppearance) {
      const legacy = await loadLegacySettings(db, APPEARANCE_FIELDS, appearanceOptions);
      copyFields(result, legacy, APPEARANCE_FIELDS);
    }
    copyFields(result, appearanceOptions, APPEARANCE_FIELDS);
    normalizeAppearanceOptions(result);
    for (const key of imageFields) result[key] = safeImageUrl(result[key]);
  } catch (e) {
    console.error('加载外观设置失败:', e);
  }

  cachedAppearanceOptions = result;
  appearanceOptionsCacheExpiry = now + SITE_SETTINGS_CACHE_TTL_MS;
  return result;
}

export function clearAppearanceSettingsCache() {
  cachedAppearanceOptions = null;
  appearanceOptionsCacheExpiry = 0;
}

export function isValidThemeOptions(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function saveThemeOptions(db, themeOptions) {
  const saved = await saveAppearanceOptions(db, { theme_options: themeOptions });
  return saved.theme_options;
}

export function validateAppearanceUrls(updates) {
  for (const field of imageFields) {
    if (updates[field] !== undefined && updates[field] !== '' && !safeImageUrl(updates[field]))
      throw new ServiceError('invalid_image_url', '图片地址无效 ' + field, 422);
  }
}

// 只归一化本次传入的字段。D1 在同一条语句中合并并返回结果，避免并发保存覆盖其它主题。
// JSON Merge Patch 按键递归合并对象，数组整体替换，显式 null 删除对应键。
export async function saveAppearanceOptions(db, updates = {}) {
  validateAppearanceUrls(updates);
  const patch = {};
  copyFields(patch, updates, APPEARANCE_FIELDS);
  // 外置主题的 card 等非协议值不能把现有模式改回默认值。
  if ('display_mode' in patch && !parseDisplayMode(patch.display_mode)) delete patch.display_mode;
  normalizeAppearanceOptions(patch);

  const json = JSON.stringify(patch);
  const row = await db.prepare(
    `INSERT INTO settings (key, value)
     VALUES ('appearance_options', json_patch('{}', ?))
     ON CONFLICT(key) DO UPDATE SET value = json_patch(
       CASE WHEN json_valid(value) THEN value ELSE '{}' END, ?
     )
     RETURNING value`
  ).bind(json, json).first();

  clearAppearanceSettingsCache();
  const saved = {};
  copyFields(saved, JSON.parse(row.value), APPEARANCE_FIELDS);
  return normalizeAppearanceOptions(saved);
}

export async function loadSettings(db) {
  const [siteSettings, appearanceOptions] = await Promise.all([
    loadSiteSettings(db),
    loadAppearanceOptions(db)
  ]);
  return { ...defaults, ...siteSettings, ...appearanceOptions };
}

function alignHosts(target, source) {
  target.agent_report_hosts ||= target.agent_report_host || '';
  target.agent_report_host = target.agent_report_hosts.split(',')[0];
  target.agent_host_mode = source.agent_host_mode || (target.agent_report_host ? 'dedicated' : 'follow_admin');
  target.visitor_host_mode = source.visitor_host_mode || (target.visitor_only_hosts ? 'dedicated' : 'follow_admin');
}

// 从同一份原始 JSON 重新合并每次补丁。比较整行还能识别旧版本 Worker 的无版本写入。
export async function saveSiteOptions(db, updates, { binding, currentHost = '' } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const saved = await trySaveSiteOptions(db, updates, binding, currentHost);
    if (saved) return saved;
  }
  throw new ServiceError('settings_conflict', '设置已被其他操作修改，请刷新后重试', 409);
}

async function trySaveSiteOptions(db, updates, binding, currentHost) {
  const siteRow = await db.prepare(
    "SELECT value FROM settings WHERE key = 'site_options'"
  ).first();
  
  const existingSiteOptions = siteRow && siteRow.value
    ? tryParseJSON(siteRow.value) || {}
    : {};
  const legacySiteOptions = hasMissingFields(existingSiteOptions, SITE_FIELDS)
    ? await loadLegacySettings(db, SITE_FIELDS, existingSiteOptions)
    : {};
  
  const definedUpdates = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined) continue;
    // 防御纵深：绝不将掩码哨兵落入 D1，遇到敏感字段哨兵一律跳过覆写保留原值
    if (ADMIN_SECRET_FIELDS.includes(key) && isSecretMaskSentinel(value)) continue;
    definedUpdates[key] = value;
  }

  Object.assign(definedUpdates, normalizeSecuritySettings(definedUpdates));
  if (definedUpdates.cf_waf_token !== undefined && isSecretMaskSentinel(definedUpdates.cf_waf_token)) {
    delete definedUpdates.cf_waf_token;
  }
  const prior = { ...legacySiteOptions, ...existingSiteOptions };
  if (!binding) await guardStaticBinding(db, definedUpdates, prior);
  const merged = { ...prior, ...definedUpdates };
  const siteOptions = {};
  for (const field of SITE_FIELDS) {
    if (field in merged) siteOptions[field] = merged[field];
  }
  siteOptions.tg_notify = normalizeTgNotify(siteOptions.tg_notify);
  siteOptions.expire_reminder = normalizeExpireReminder(siteOptions.expire_reminder);
  siteOptions.long_history_points = normalizeLongHistoryPoints(siteOptions.long_history_points);
  siteOptions.resource_alert_rules = normalizeResourceAlertRules(siteOptions.resource_alert_rules);
  siteOptions.auto_discovery = normalizeBooleanSetting(siteOptions.auto_discovery);
  siteOptions.show_three_net_details = normalizeBooleanSetting(siteOptions.show_three_net_details, defaults.show_three_net_details);
  siteOptions.guest_hidden_metrics = serializeGuestHiddenMetrics(siteOptions.guest_hidden_metrics);
  siteOptions.wss_report_enabled = normalizeBooleanSetting(siteOptions.wss_report_enabled, defaults.wss_report_enabled);
  siteOptions.wss_report_hours = normalizeWssReportHours(siteOptions.wss_report_hours);
  siteOptions.frontend_ws_timeout_minutes = normalizeFrontendWsTimeoutMinutes(siteOptions.frontend_ws_timeout_minutes);
  siteOptions.notification_webhook_enabled = normalizeBooleanSetting(siteOptions.notification_webhook_enabled);
  siteOptions.notification_webhook_method = normalizeNotificationWebhookMethod(siteOptions.notification_webhook_method);
  siteOptions.notification_webhook_format = normalizeNotificationWebhookFormat(siteOptions.notification_webhook_format);
  siteOptions.notification_webhook_headers = normalizeNotificationWebhookHeaders(siteOptions.notification_webhook_headers);
  siteOptions.notification_webhook_body = normalizeNotificationWebhookBody(siteOptions.notification_webhook_body);
  siteOptions.notification_template = normalizeNotificationTemplate(siteOptions.notification_template);
  siteOptions.notification_channels = normalizeStoredNotificationChannelsValue(siteOptions.notification_channels);
  siteOptions.notification_timezone = normalizeNotificationTimezone(siteOptions.notification_timezone);
  siteOptions.notification_language = normalizeNotificationLanguage(siteOptions.notification_language);
  siteOptions.expire_notification_time = normalizeExpireNotificationTime(siteOptions.expire_notification_time);
  siteOptions.traffic_alert_threshold = normalizeTrafficAlertThreshold(siteOptions.traffic_alert_threshold);
  siteOptions.ua = sanitizeUserAgent(siteOptions.ua);
  siteOptions.app_password = normalizeAppPassword(siteOptions.app_password);
  siteOptions.cf_dns_enabled = normalizeBooleanSetting(siteOptions.cf_dns_enabled, defaults.cf_dns_enabled);
  siteOptions.cf_dns_reuse_cf_token = normalizeBooleanSetting(siteOptions.cf_dns_reuse_cf_token, defaults.cf_dns_reuse_cf_token);
  siteOptions.cf_dns_notify = normalizeBooleanSetting(siteOptions.cf_dns_notify, defaults.cf_dns_notify);
  siteOptions.cf_dns_token = String(siteOptions.cf_dns_token ?? '').trim();
  siteOptions.cf_dns_zone_id = String(siteOptions.cf_dns_zone_id ?? '').trim();
  siteOptions.cf_token_check_cache = typeof siteOptions.cf_token_check_cache === 'string' ? siteOptions.cf_token_check_cache.trim() : '';
  siteOptions.turnstile_managed_widget = typeof siteOptions.turnstile_managed_widget === 'string' ? siteOptions.turnstile_managed_widget.trim() : '';
  const normVisitor = normalizeVisitorOnlyHosts(siteOptions.visitor_only_hosts);
  siteOptions.visitor_only_hosts = normVisitor.ok ? normVisitor.value : '';
  normalizeStoredReportFields(siteOptions);
  if ('agent_report_host' in definedUpdates && !('agent_report_hosts' in definedUpdates)) {
    siteOptions.agent_report_hosts = siteOptions.agent_report_host;
  }
  if ('visitor_only_hosts' in definedUpdates && !('visitor_host_mode' in definedUpdates))
    merged.visitor_host_mode = siteOptions.visitor_only_hosts ? 'dedicated' : 'follow_admin';
  if (('agent_report_host' in definedUpdates || 'agent_report_hosts' in definedUpdates) && !('agent_host_mode' in definedUpdates))
    merged.agent_host_mode = siteOptions.agent_report_hosts ? 'dedicated' : 'follow_admin';
  if (merged.agent_host_mode === 'follow_admin') siteOptions.agent_report_hosts = siteOptions.agent_report_host = '';
  if (merged.visitor_host_mode === 'follow_admin') siteOptions.visitor_only_hosts = '';
  alignHosts(siteOptions, merged);
  
  if (Object.keys(definedUpdates).some(k => /^(static_visitor_|visitor_|agent_|cf_waf_panel_hosts|is_public)/.test(k))) {
    const cfg = { ...defaults, ...siteOptions };
    const conflict = alignRoutingPatch({}, cfg, {}, currentHost);
    if (conflict) throw new ServiceError(conflict, conflict, 422);
    const policy = validateVisitorHostPolicy({
      visitorHostsRaw: cfg.visitor_only_hosts, currentHost, agentReportHost: cfg.agent_report_hosts,
      wafPanelHostsRaw: cfg.cf_waf_panel_hosts, isPublic: cfg.is_public
    });
    if (!policy.ok) throw new ServiceError(policy.code, policy.message, 422);
    try { validateStaticPatch({}, cfg); }
    catch (e) { throw new ServiceError(e.code, e.message, 422); }
  }
  const revision = (Number(existingSiteOptions._revision) || 0) + 1;
  const value = JSON.stringify({ ...siteOptions, _revision: revision });
  const write = db.prepare(`INSERT INTO settings (key, value)
    SELECT ?, ? WHERE (SELECT value FROM settings WHERE key = 'site_options') IS ?
      AND (? IS NULL OR coalesce((SELECT json_extract(value,'$.bindingVersion') FROM settings
        WHERE key = 'static_visitor_status'), 0) = ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind('site_options', value, siteRow?.value ?? null, binding?.bindingVersion ?? null, binding?.bindingVersion ?? null);
  const result = binding ? (await db.batch([write, bindingStatement(db, binding)]))[0] : await write.run();
  if (result?.meta?.changes === 0) return null;

  clearSiteSettingsCache();
  return siteOptions;
}

export async function getSettingByKey(db, key, returnBoolean = false) {
  const settings = await loadSiteSettings(db);
  if(returnBoolean){
    const value = String(settings[key] ?? '').trim().toLowerCase();
    if(['true', '1', 'yes', 'on'].includes(value)) return true;
    if(['false', '0', 'no', 'off', ''].includes(value)) return false;
  }
  return settings[key];
}

let isDebugEnabled = false;

export function setDebug(debug) {
  isDebugEnabled = debug === 1 || debug === '1' || debug === true;
  if(isDebugEnabled) console.log('DEBUG模式:', isDebugEnabled);
}

export function debug(...args) {
  if (isDebugEnabled) {
    console.debug('[DEBUG]', ...args);
  }
}

// Routing policy is persisted in D1 settings (site_options) and served from the
// isolate site-settings cache (120s TTL + singleflight, invalidated on save).
export async function loadReportSettings(env) {
  if (!env?.DB) return { ...REPORT_DEFAULTS, visitor_only_hosts: '' };
  const settings = await loadSiteSettings(env.DB, { throwOnColdFailure: true, skipJwtPersist: true });
  return {
    ...Object.fromEntries(SECURITY_FIELDS.filter(k => k.startsWith('cf_access_')).map(k => [k, settings[k]])),
    cf_waf_panel_hosts: settings.cf_waf_panel_hosts,
    visitor_host_mode: settings.visitor_host_mode,
    agent_host_mode: settings.agent_host_mode,
    agent_report_hosts: settings.agent_report_hosts,
    agent_report_host: settings.agent_report_host,
    agent_report_path: settings.agent_report_path,
    agent_report_host_only: settings.agent_report_host_only,
    agent_report_host_block_web: settings.agent_report_host_block_web,
    agent_allow_legacy_update: settings.agent_allow_legacy_update,
    agent_ws_require_handshake_auth: settings.agent_ws_require_handshake_auth,
    visitor_only_hosts: settings.visitor_only_hosts || ''
  };
}
