import { getLatestTimestampsForAllServers } from '../database/schema.js';
import { clearServersListCache, getAllServers } from '../utils/cache.js';
import {
  DEFAULT_NOTIFICATION_TEMPLATE,
  getExpireReminderDays,
  getResourceAlertConfig,
  getResourceAlertRuleThresholds,
  getTgNotifyMinutes,
  loadSiteSettings,
  normalizeExpireNotificationTime,
  normalizeBooleanSetting,
  normalizeNotificationLanguage,
  normalizeNotificationTemplate,
  normalizeNotificationTimezone,
  normalizeNotificationWebhookBody,
  normalizeNotificationWebhookFormat,
  normalizeNotificationWebhookHeaders,
  normalizeNotificationWebhookMethod,
  debug
} from '../utils/settings.js';
import { isSecretMaskSentinel } from '../shared/secretMask.js';
import {
  NOTIFICATION_CHANNEL_DEFAULT_NAMES,
  NOTIFICATION_SECRET_MASK,
  backfillSingleChannelSecrets,
  buildGotifyEndpoint,
  buildOneBotEndpoint,
  buildServerChanUrl,
  buildSmtpUri,
  hasChannelPrimaryTarget,
  hasNotificationTarget,
  isSmtpNotificationTarget,
  normalizeNotificationChannel,
  normalizeSmtpAddress,
  parseSmtpUri,
  prepareNotificationChannelsForSave,
  resolveNotificationChannels,
  resolveServerChanTarget,
  sanitizeServerChanErrorMessage,
  validateNotificationChannel
} from '../shared/notificationChannels.js';
export {
  buildServerChanUrl,
  buildSmtpUri,
  hasNotificationTarget,
  isSmtpNotificationTarget,
  parseSmtpUri,
  resolveNotificationChannels,
  resolveServerChanTarget
};
import {
  GB,
  getTrafficUsageBytes,
  normalizePct,
  normalizePctOrNull,
  normalizeTrafficLimitGb
} from '../utils/traffic.js';
import { detectBillingCycle, isEnabledFlag, normalizeBillingCycle, renewExpireDateIfNeeded } from '../utils/serverBilling.js';
import {
  NOTIFICATION_MAX_RETRIES,
  NOTIFICATION_RETRY_DELAY_MS,
  RESOURCE_ALERT_EVALUATE_RULE_BATCH_SIZE,
  RESOURCE_ALERT_EVALUATE_SERVER_BATCH_SIZE,
  RESOURCE_ALERT_COMPACT_RESULT_FORMAT,
  RESOURCE_ALERT_NOTIFICATION_SOFT_LIMIT
} from '../utils/config.js';
import { getNotificationMessages } from './notificationMessages.js';

const RESOURCE_ALERT_STATE_ACTIVE = 'active';
const RESOURCE_ALERT_STATE_RECOVERED = 'recovered';
const RESOURCE_ALERT_STATE_KEY = 'resource_alert_state';
const DAY_MS = 24 * 60 * 60 * 1000;

// 记录本 isolate 是否已确认资源告警状态为空，避免每分钟重复执行一次 DELETE
let resourceAlertStateKnownEmpty = false;

function getZonedDateParts(timestamp = Date.now(), timezone = 'UTC') {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  const timeZone = normalizeNotificationTimezone(timezone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map(part => [part.type, part.value])
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second
  };
}

function formatNotificationTime(timestamp = Date.now(), settings = {}) {
  const parts = getZonedDateParts(timestamp, settings?.notification_timezone);
  if (!parts) return getNotificationMessages(settings).invalidTime;
  const pad = value => String(value).padStart(2, '0');
  return `${Number(parts.year)}/${Number(parts.month)}/${Number(parts.day)} ` +
    `${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

function formatLastReportTime(timestamp, settings = {}) {
  if (!timestamp) return getNotificationMessages(settings).noReport;

  return formatNotificationTime(timestamp, settings);
}

function isExpireNotificationTimeDue(settings = {}, timestamp = Date.now()) {
  const parts = getZonedDateParts(timestamp, settings.notification_timezone);
  if (!parts) return false;
  return Number(parts.hour) === Number(normalizeExpireNotificationTime(settings.expire_notification_time));
}

function getZonedDateSerial(timestamp, timezone) {
  const parts = getZonedDateParts(timestamp, timezone);
  if (!parts) return NaN;
  return Math.floor(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / DAY_MS);
}

function parseDateSerial(dateString) {
  const match = String(dateString || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return NaN;
  }
  return Math.floor(date.getTime() / DAY_MS);
}

function formatMegabitsPerSecond(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '0 Mbps';
  const mbps = number * 8 / 1000 / 1000;
  return `${mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2)} Mbps`;
}

function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0%';
  return `${number.toFixed(number >= 10 ? 1 : 2)}%`;
}

function getResourceMetricLabel(metric, messages) {
  const metricLabels = {
    cpu: 'CPU',
    ram: 'RAM',
    disk: 'DISK',
    tcpConn: 'TCP Conn',
    udpConn: 'UDP Conn',
    ...messages.metrics
  };
  return metricLabels[metric?.metric] || metric?.metric || '';
}

function formatConnectionCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '0';
  return String(Math.round(number));
}

function formatResourceMetricValue(metric, value) {
  if (metric?.metric === 'cpu' || metric?.metric === 'ram' || metric?.metric === 'disk') {
    return formatPercent(value);
  }
  if (metric?.metric === 'tcpConn' || metric?.metric === 'udpConn') {
    return formatConnectionCount(value);
  }
  return formatMegabitsPerSecond(value);
}

function parseResourceAlertState(row) {
  if (!row || !row.value) return { signature: '', servers: {} };
  try {
    const parsed = JSON.parse(row.value);
    if (parsed && typeof parsed === 'object' && parsed.servers && typeof parsed.servers === 'object') {
      return {
        signature: String(parsed.signature || ''),
        servers: parsed.servers
      };
    }
  } catch (_) {}
  return { signature: '', servers: {} };
}

function hasResourceAlertStateEntries(alertState) {
  return alertState && typeof alertState === 'object' && Object.keys(alertState).length > 0;
}

function getD1Changes(result) {
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  return Number.isFinite(changes) && changes > 0 ? changes : 0;
}

export async function clearResourceAlertState(db) {
  if (!db) return false;
  const result = await db.prepare(
    `DELETE FROM settings WHERE key = ?`
  ).bind(RESOURCE_ALERT_STATE_KEY).run();
  resourceAlertStateKnownEmpty = true;
  return getD1Changes(result) > 0;
}

async function saveResourceAlertState(db, configSignature, alertState, hadStoredState) {
  if (hasResourceAlertStateEntries(alertState)) {
    await db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).bind(RESOURCE_ALERT_STATE_KEY, JSON.stringify({ signature: configSignature, servers: alertState })).run();
    resourceAlertStateKnownEmpty = false;
    return;
  }

  if (hadStoredState) {
    await clearResourceAlertState(db);
  }
}

function getResourceAlertStateStatus(state) {
  if (!state || typeof state !== 'object') return RESOURCE_ALERT_STATE_ACTIVE;
  return state.status === RESOURCE_ALERT_STATE_RECOVERED
    ? RESOURCE_ALERT_STATE_RECOVERED
    : RESOURCE_ALERT_STATE_ACTIVE;
}

function getResourceAlertStateTimestamp(state, key) {
  if (!state || typeof state !== 'object') return 0;
  const timestamp = Number(state[key] || 0);
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
}

function getStoredResourceAlertMetrics(alert) {
  return (alert?.metrics || []).map(m => ({
    metric: m.metric,
    mode: m.mode,
    threshold: m.threshold,
    triggerValue: m.triggerValue ?? m.current
  }));
}

function canRecoverResourceAlert(evaluation) {
  const metrics = Array.isArray(evaluation?.metrics) ? evaluation.metrics : [];
  return metrics.length > 0 && metrics.every(metric => {
    const current = Number(metric?.current);
    const threshold = Number(metric?.threshold);
    return Number.isFinite(current) && Number.isFinite(threshold) && current < threshold;
  });
}

// compact-v1 的正常节点仅携带数值摘要；只在需要判断恢复时还原完整指标。
function expandResourceAlertEvaluation(evaluation) {
  if (!evaluation?.metricDefinitions) return evaluation;
  const definitions = evaluation.metricDefinitions;
  const values = evaluation.metrics;
  if (!Array.isArray(definitions) || !Array.isArray(values) || definitions.length !== values.length) return null;
  const metrics = [];
  for (let index = 0; index < definitions.length; index++) {
    const summary = values[index];
    // 顺序：triggerValue, current, min, max, avg。异常响应不能被当成恢复。
    if (!Array.isArray(summary) || summary.length !== 5 || !summary.every(Number.isFinite)) return null;
    metrics.push({
      ...definitions[index],
      triggerValue: summary[0],
      triggered: false,
      current: summary[1],
      min: summary[2],
      max: summary[3],
      avg: summary[4]
    });
  }
  return { serverId: evaluation.serverId, metrics };
}

function getResourceAlertRuleIntervalMs(rule) {
  const minutes = Number(rule?.intervalMinutes);
  const normalizedMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : 5;
  return Math.max(5, normalizedMinutes) * 60 * 1000;
}

function formatCurrentTime(settings = {}) {
  return formatNotificationTime(Date.now(), settings);
}

function getResourceAlertRuleStateKey(rule, serverId) {
  return `${rule.id}:${serverId}`;
}

function getResourceAlertRuleServerIds(rule, servers) {
  const allServerIds = servers.map(server => String(server.id)).filter(Boolean);
  if (!Array.isArray(rule.servers) || rule.servers.length === 0) {
    return allServerIds;
  }

  const allowed = new Set(allServerIds);
  const seen = new Set();
  const ids = [];
  for (const serverId of rule.servers) {
    const id = String(serverId || '').trim();
    if (!id || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function formatConciseResourceMetric(metric, valueKey, messages) {
  const label = getResourceMetricLabel(metric, messages);
  const value = metric?.[valueKey] ?? metric?.current;
  return `${label} ${formatResourceMetricValue(metric, value)}`;
}

function buildGroupedResourceAlertEntries(nodes, valueKey, messages) {
  const groups = new Map();

  for (const item of Array.isArray(nodes) ? nodes : []) {
    const serverName = String(item?.server?.name || '').trim();
    if (!serverName) continue;

    const sourceMetrics = item.alert?.metrics || item.metrics || [];
    if (!Array.isArray(sourceMetrics) || sourceMetrics.length === 0) continue;

    let group = groups.get(serverName);
    if (!group) {
      group = { serverName, metrics: [], seen: new Set() };
      groups.set(serverName, group);
    }

    for (const metric of sourceMetrics) {
      const text = formatConciseResourceMetric(metric, valueKey, messages);
      if (!text || group.seen.has(text)) continue;
      group.seen.add(text);
      group.metrics.push(text);
    }
  }

  return Array.from(groups.values())
    .filter(group => group.metrics.length > 0)
    .map(group => ({
      serverName: group.serverName,
      text: `${group.serverName}  ${group.metrics.join('  ')}`
    }));
}

function appendResourceAlertNotificationChunks(payloads, entries, options) {
  if (!Array.isArray(entries) || entries.length === 0) return;

  let chunkEntries = [];
  let chunkClients = [];
  const flush = () => {
    if (chunkEntries.length === 0) return;

    const nodeList = chunkEntries.map(entry => entry.text).join('\n');
    payloads.push({
      msg: nodeList,
      context: {
        event: options.event,
        emoji: options.emoji,
        clients: chunkClients,
        count: new Set(chunkClients).size || chunkEntries.length,
        message: nodeList
      }
    });
    chunkEntries = [];
    chunkClients = [];
  };

  for (const entry of entries) {
    const candidateEntries = [...chunkEntries, entry];
    const candidateNodeList = candidateEntries.map(item => item.text).join('\n');
    const candidate = candidateNodeList;
    if (chunkEntries.length > 0 && candidate.length > RESOURCE_ALERT_NOTIFICATION_SOFT_LIMIT) {
      flush();
    }
    chunkEntries.push(entry);
    if (entry.serverName) chunkClients.push(entry.serverName);
  }

  flush();
}

export function buildResourceAlertNotificationPayloads(alertNodes, recoveredNodes, settings = {}) {
  const messages = getNotificationMessages(settings);
  const payloads = [];
  appendResourceAlertNotificationChunks(
    payloads,
    buildGroupedResourceAlertEntries(alertNodes, 'triggerValue', messages),
    {
      event: messages.events.resourceAlert,
      emoji: '❌'
    }
  );
  appendResourceAlertNotificationChunks(
    payloads,
    buildGroupedResourceAlertEntries(recoveredNodes, 'current', messages),
    {
      event: messages.events.resourceRecovered,
      emoji: '✅'
    }
  );
  return payloads;
}

async function evaluateResourceAlertRules(stub, ruleRequests) {
  const resultMap = new Map();
  const requests = [];

  for (const item of Array.isArray(ruleRequests) ? ruleRequests : []) {
    const serverIds = Array.isArray(item?.serverIds) ? item.serverIds : [];
    for (let offset = 0; offset < serverIds.length; offset += RESOURCE_ALERT_EVALUATE_SERVER_BATCH_SIZE) {
      requests.push({
        rule: item.rule,
        serverIds: serverIds.slice(offset, offset + RESOURCE_ALERT_EVALUATE_SERVER_BATCH_SIZE)
      });
    }
  }

  for (let offset = 0; offset < requests.length; offset += RESOURCE_ALERT_EVALUATE_RULE_BATCH_SIZE) {
    const batch = requests.slice(offset, offset + RESOURCE_ALERT_EVALUATE_RULE_BATCH_SIZE);
    if (batch.length === 0) continue;

    try {
      const response = await stub.fetch('http://internal/evaluate-resource-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resultFormat: RESOURCE_ALERT_COMPACT_RESULT_FORMAT,
          rules: batch.map(({ rule, serverIds }) => ({
            ruleId: rule.id,
            serverIds,
            mode: rule.mode,
            windowMinutes: Number(rule.intervalMinutes),
            thresholds: getResourceAlertRuleThresholds(rule)
          }))
        })
      });

      if (!response.ok) {
        console.warn('[ResourceAlert] DO evaluate failed:', response.status);
        continue;
      }

      const result = await response.json();
      for (const item of Array.isArray(result?.results) ? result.results : []) {
        const ruleId = String(item?.ruleId || '').trim();
        if (!ruleId) continue;
        const existing = resultMap.get(ruleId) || {
          alerts: [],
          evaluatedServerIds: [],
          evaluations: []
        };
        const alerts = Array.isArray(item.alerts) ? item.alerts : [];
        const evaluations = Array.isArray(item.evaluations)
          ? item.evaluations.filter(evaluation => evaluation && evaluation.serverId)
          : [];
        existing.alerts.push(...alerts);
        if (item.format === RESOURCE_ALERT_COMPACT_RESULT_FORMAT) {
          // 紧凑响应的 alerts / evaluations 覆盖全部成功评估节点，失败节点仍不参与状态迁移。
          existing.evaluatedServerIds.push(...alerts.map(alert => String(alert.serverId)));
          for (const evaluation of evaluations) {
            evaluation.metricDefinitions = item.metricDefinitions;
            existing.evaluatedServerIds.push(String(evaluation.serverId));
          }
        } else {
          // 滚动部署时仍接受旧 DO 的完整响应。
          existing.evaluatedServerIds.push(...(
            Array.isArray(item.evaluatedServerIds)
              ? item.evaluatedServerIds.map(id => String(id)).filter(Boolean)
              : []
          ));
        }
        existing.evaluations.push(...evaluations);
        resultMap.set(ruleId, existing);
      }
    } catch (e) {
      console.warn('[ResourceAlert] DO evaluate failed:', e?.message || e);
    }
  }

  return resultMap;
}

class NotificationDeliveryError extends Error {}

function deliveryFailure(error) {
  return error instanceof NotificationDeliveryError ? error.message : '请求配置或格式错误';
}

function retryAfterMs(response, now) {
  const raw = response?.headers?.get?.('Retry-After')?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

export async function fetchWithRetry(url, options, retries = NOTIFICATION_MAX_RETRIES, {
  fetchImpl = fetch, now = Date.now, random = Math.random, timeoutMs = 10000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  const deadline = now() + timeoutMs;
  let failure = 'network';
  for (let attempt = 0; attempt < retries && now() < deadline; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - now()));
    let response;
    try {
      response = await fetchImpl(url, { ...options, signal: controller.signal });
    } catch {
      failure = controller.signal.aborted ? 'timeout' : 'network';
    } finally {
      clearTimeout(timer);
    }
    if (response?.ok) return response;
    if (response) {
      failure = 'HTTP ' + response.status;
      response.body?.cancel?.().catch(() => {});
      if (response.status !== 429 && response.status < 500) break;
    }
    if (attempt + 1 >= retries) break;
    const delay = retryAfterMs(response, now()) ??
      Math.ceil(NOTIFICATION_RETRY_DELAY_MS * 2 ** attempt * (0.75 + random() * 0.5));
    if (now() + delay >= deadline) break;
    await sleep(delay);
  }
  throw new NotificationDeliveryError(failure);
}

function stripMarkdown(value) {
  return String(value || '')
    .replace(/\*\*/g, '')
    .replace(/^[\s✅⚠️⏰💌•-]+/u, '')
    .trim();
}

function inferNotificationEvent(msg, fallback) {
  const firstLine = String(msg || '').split('\n').find(line => line.trim());
  return stripMarkdown(firstLine || fallback) || fallback;
}

function escapeJsonStringFragment(value) {
  return JSON.stringify(String(value ?? '')).slice(1, -1);
}

function renderTemplate(template, data, options = {}) {
  const source = String(template || '');
  return source.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = data[key] ?? '';
    return options.jsonString ? escapeJsonStringFragment(value) : String(value);
  });
}

function normalizeNotificationClients(context = {}) {
  const source = Array.isArray(context.clients)
    ? context.clients
    : (context.client ? String(context.client).split(',') : []);
  const clients = source
    .map(client => String(client || '').trim())
    .filter(Boolean);
  if (clients.length > 0) return Array.from(new Set(clients));
  return ['CFSMX'];
}

function inferNotificationEmoji(event) {
  const normalizedEvent = String(event || '');
  if (/恢复|测试|成功/.test(normalizedEvent)) return '✅';
  if (/到期|提醒/.test(normalizedEvent)) return '⚠️';
  if (/离线|告警|失败|异常/.test(normalizedEvent)) return '❌';
  return 'ℹ️';
}

function buildNotificationContext(settings, msg, context = {}) {
  const now = formatCurrentTime(settings);
  const clients = normalizeNotificationClients(context);
  const count = Number.isFinite(Number(context.count)) && Number(context.count) > 0
    ? Number(context.count)
    : clients.length;
  const event = context.event || inferNotificationEvent(msg, getNotificationMessages(settings).events.notification);
  return {
    title: '💌 CFSMX',
    event,
    emoji: context.emoji || inferNotificationEmoji(event),
    client: context.client || clients.join(', '),
    clients: clients.join(', '),
    count: String(count),
    message: context.message || String(msg || ''),
    time: context.time || now
  };
}

function formatNotificationMessage(settings, msg, context) {
  const template = normalizeNotificationTemplate(settings?.notification_template || DEFAULT_NOTIFICATION_TEMPLATE);
  return renderTemplate(template, context) || String(msg || '');
}

function parseWebhookHeaders(rawHeaders, context) {
  const raw = renderTemplate(normalizeNotificationWebhookHeaders(rawHeaders), context).trim();
  const headers = {};
  if (!raw) return headers;

  if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('headers must be an object');
    }
    for (const [key, value] of Object.entries(parsed)) {
      const normalizedKey = String(key || '').trim();
      if (!normalizedKey || /^(host|content-length)$/i.test(normalizedKey)) continue;
      headers[normalizedKey] = String(value ?? '');
    }
    return headers;
  }

  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!key || /^(host|content-length)$/i.test(key)) continue;
    headers[key] = line.slice(index + 1).trim();
  }
  return headers;
}

function buildWebhookQueryParams(webhookConfig, context) {
  const rawBody = normalizeNotificationWebhookBody(webhookConfig.body);
  try {
    const body = renderTemplate(rawBody, context, { jsonString: true });
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed).map(([key, value]) => [key, String(value ?? '')]);
    }
  } catch (_) {}

  const params = new URLSearchParams(renderTemplate(rawBody, context));
  return Array.from(params.entries());
}

function buildWebhookUrl(webhookConfig, context, method) {
  const rawUrl = webhookConfig.url;
  const renderedUrl = renderTemplate(String(rawUrl || '').trim(), context);
  if (!renderedUrl) throw new Error('missing webhook url');

  const url = new URL(renderedUrl);
  if (method === 'GET') {
    for (const [key, value] of buildWebhookQueryParams(webhookConfig, context)) {
      if (!key) continue;
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

function buildWebhookBody(webhookConfig, context, format) {
  const rawBody = normalizeNotificationWebhookBody(webhookConfig.body);
  if (format === 'json') {
    const body = renderTemplate(rawBody, context, { jsonString: true });
    return JSON.stringify(JSON.parse(body));
  }
  if (format === 'form') {
    try {
      const body = renderTemplate(rawBody, context, { jsonString: true });
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(parsed)) {
          params.set(key, String(value ?? ''));
        }
        return params.toString();
      }
    } catch (_) {}
  }
  return renderTemplate(rawBody, context);
}

async function sendWebhookChannel(config, context, options = {}) {
  const method = normalizeNotificationWebhookMethod(config.method);
  const format = normalizeNotificationWebhookFormat(config.format);
  const endpoint = buildWebhookUrl(config, context, method);
  const headers = parseWebhookHeaders(config.headers, context);
  const fetchOptions = { method, headers };

  if (method !== 'GET') {
    const contentTypeHeader = Object.keys(headers).find(key => key.toLowerCase() === 'content-type');
    if (!contentTypeHeader) {
      headers['Content-Type'] = format === 'json'
        ? 'application/json'
        : (format === 'form' ? 'application/x-www-form-urlencoded' : 'text/plain; charset=utf-8');
    }
    fetchOptions.body = buildWebhookBody(config, context, format);
  }

  await fetchWithRetry(endpoint, fetchOptions, undefined, options.fetchRetryOptions);
}

// ===== 月流量阈值告警（上报路径触发，账期重置=数值回落，状态={u,th,lim}）=====
const TRAFFIC_ALERT_STATE_KEY = 'traffic_alert_state';
const TRAFFIC_ALERT_RESET_FACTOR = 0.5;

function parseTrafficAlertState(raw) {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (o && Number.isFinite(o.u) && o.u > 0) {
      return { u: Math.round(o.u), th: normalizePct(o.th), lim: normalizeTrafficLimitGb(o.lim) };
    }
  } catch (_) {}
  return null;
}

// hooks.patchCache?.(serverId, valueOrNull) —— 缓存实现由调用方注入，本函数不 import 任何 cache 模块
export async function evaluateTrafficAlert(env, server, metrics, hooks = {}) {
  try {
    if (!env?.DB || !server || !metrics) return;

    const limit = normalizeTrafficLimitGb(server.traffic_limit);
    if (limit <= 0) return; // 未设限额：不监控

    const settings = await loadSiteSettings(env.DB);
    const globalPct = normalizePct(settings?.traffic_alert_threshold);
    // 逐台阈值三态：null/未设置 → 跟随全局；数字（含 0）→ 覆盖，0 = 显式关闭该服务器告警
    const pctServer = normalizePctOrNull(server.traffic_alert_percent);
    const effectivePct = pctServer === null ? globalPct : pctServer;
    if (effectivePct <= 0) return;                 // 阈值关闭 / 该服务器显式关闭
    if (!hasNotificationTarget(settings)) return;  // 未配置通知渠道：不发也不写

    const used = Math.round(getTrafficUsageBytes(
      metrics.net_rx_monthly,
      metrics.net_tx_monthly,
      server.traffic_calc_type
    ));
    const limitBytes = limit * GB;
    const percent = (used / limitBytes) * 100;

    const oldStr = server[TRAFFIC_ALERT_STATE_KEY] == null ? '' : String(server[TRAFFIC_ALERT_STATE_KEY]);
    const state = parseTrafficAlertState(server[TRAFFIC_ALERT_STATE_KEY]);

    if (state) {
      // ① 回落=新账期/重装/大校正 → 持久清零（不可只在内存即时重算）
      if (used < state.u * TRAFFIC_ALERT_RESET_FACTOR) {
        const { meta } = await env.DB.prepare(
          `UPDATE servers SET traffic_alert_state = NULL WHERE id = ? AND COALESCE(traffic_alert_state,'') = ?`
        ).bind(server.id, oldStr).run();
        if (meta && meta.changes > 0) hooks.patchCache?.(server.id, null);
        return;
      }
      // ② 规则签名一致且未回落 → 同账期已发，抑制
      if (state.th === effectivePct && state.lim === limit) return;
      // ③ th/lim 变 → 重新可发，继续
    }

    if (percent < effectivePct) return; // 未达阈值

    // 先发后写
    const serverName = server.name || server.id;
    const messages = getNotificationMessages(settings);
    const usage = messages.trafficUsed({
      usedGb: (used / GB).toFixed(1),
      limitGb: limit,
      percent: percent.toFixed(1),
      threshold: effectivePct
    });
    const msg = `${serverName}  ${usage}`;
    const err = await sendNotification(settings, msg, {
      event: messages.events.trafficAlert,
      emoji: '📈',
      clients: [serverName],
      count: 1,
      message: msg
    });
    if (err) return; // 失败：不写，下次上报重试

    const newStr = JSON.stringify({ u: used, th: effectivePct, lim: limit });
    const { meta } = await env.DB.prepare(
      `UPDATE servers SET traffic_alert_state = ? WHERE id = ? AND COALESCE(traffic_alert_state,'') = ?`
    ).bind(newStr, server.id, oldStr).run();
    if (meta && meta.changes > 0) hooks.patchCache?.(server.id, newStr);
  } catch (e) {
    console.error('[traffic-alert] evaluate failed:', e);
  }
}

// 仅对临时性失败重试：连接类异常与 4xx（如 421/450 限流、暂时不可用）；
// 5xx 为永久性拒绝（550 收件人拒绝等），454 为认证失败（部分邮箱如 QQ 使用 4xx 码），
// 两者重试无意义且易触发邮箱风控
function isSmtpRetryableError(error) {
  const match = String(error?.message || error).match(/SMTP error (\d{3})/);
  if (!match) return true;
  const code = Number(match[1]);
  return code >= 400 && code < 500 && code !== 454;
}

async function withSmtpRetry(task, retries = NOTIFICATION_MAX_RETRIES) {
  let lastError;
  for (let i = 0; i < retries; i++) {
    try {
      await task();
      return;
    } catch (e) {
      lastError = e;
      if (!isSmtpRetryableError(e)) break;
      if (i < retries - 1) {
        await new Promise(resolve => setTimeout(resolve, NOTIFICATION_RETRY_DELAY_MS));
      }
    }
  }
  throw lastError || new Error('Max retries exceeded');
}

async function deliverSmtpChannel(channel, settings, context, formattedMsg, options = {}) {
  const check = validateNotificationChannel(channel);
  if (!check.valid) {
    return `SMTP 通知配置错误: ${check.error}`;
  }
  const cfg = channel.config;
  const from = normalizeSmtpAddress(cfg.from || cfg.user);
  const to = String(cfg.to || '').split(',').map(normalizeSmtpAddress).filter(Boolean);
  try {
    const sendMail = typeof options.smtpSendMail === 'function'
      ? options.smtpSendMail
      : (await import('cloudflare-smtp')).sendMail;
    const subject = `${context.emoji || ''} ${context.event || getNotificationMessages(settings).events.notification}`.trim();
    const text = String(formattedMsg || '').replace(/\*/g, '');
    await withSmtpRetry(() => sendMail(
      {
        host: cfg.host,
        port: Number(cfg.port),
        username: cfg.user,
        password: cfg.pass,
        from,
        to,
        secureTransport: cfg.secure || 'auto'
      },
      { subject, text }
    ));
    return null;
  } catch (_) {
    return 'SMTP 邮件通知发送失败，请检查连接与认证';
  }
}

const CHANNEL_DISPATCHERS = {
  async telegram(channel, _settings, _context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `Telegram 通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry(`https://api.telegram.org/bot${channel.config.bot_token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: channel.config.chat_id,
          text: formattedMsg
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'Telegram 通知发送失败: ' + deliveryFailure(e);
    }
  },

  async feishu(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `飞书通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry(channel.config.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          msg_type: 'interactive',
          card: {
            schema: '2.0',
            header: { template: 'blue', title: { content: context.title, tag: 'plain_text' } },
            body: { elements: [{ tag: 'markdown', content: formattedMsg }] }
          }
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return '飞书通知发送失败: ' + deliveryFailure(e);
    }
  },

  async dingtalk(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `钉钉通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry(channel.config.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title: context.title, text: formattedMsg }
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return '钉钉通知发送失败: ' + deliveryFailure(e);
    }
  },

  async wecom(channel, _settings, _context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `企业微信通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry(channel.config.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'text',
          text: {
            content: String(formattedMsg || '').replace(/\*/g, '')
          }
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return '企业微信通知发送失败: ' + deliveryFailure(e);
    }
  },

  async bark(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `Bark 通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry(channel.config.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: context.title,
          markdown: formattedMsg,
          group: 'CFSMX'
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'Bark通知发送失败: ' + deliveryFailure(e);
    }
  },

  async smtp(channel, settings, context, formattedMsg, options) {
    return await deliverSmtpChannel(channel, settings, context, formattedMsg, options);
  },

  async serverchan(channel, _settings, context, formattedMsg, options) {
    const rawKey = String(channel.config.send_key || '').trim();
    let serverUrl;
    try {
      serverUrl = resolveServerChanTarget(rawKey, { allowCustomUrl: true });
      if (!serverUrl) throw new Error('无效的 Server酱推送地址或 SendKey');
    } catch (e) {
      return 'Server酱通知发送失败: ' + sanitizeServerChanErrorMessage(e?.message, [rawKey]);
    }
    try {
      await fetchWithRetry(serverUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: context.title,
          desp: formattedMsg
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'Server酱通知发送失败: ' + sanitizeServerChanErrorMessage(e?.message || deliveryFailure(e), [serverUrl, rawKey]);
    }
  },

  async wxpusher(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `WxPusher 通知配置错误: ${check.error}`;
    try {
      await fetchWithRetry('https://wxpusher.zjiecode.com/api/send/message/simple-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: formattedMsg,
          summary: context.title,
          contentType: 3,
          spt: channel.config.spt
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'WxPusher通知发送失败: ' + deliveryFailure(e);
    }
  },

  async gotify(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `Gotify 通知配置错误: ${check.error}`;
    try {
      const endpoint = buildGotifyEndpoint(channel.config);
      await fetchWithRetry(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: context.title,
          message: formattedMsg,
          priority: 5,
          extras: {
            'client::display': { contentType: 'text/markdown' }
          }
        })
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'Gotify通知发送失败: ' + deliveryFailure(e);
    }
  },

  async onebot(channel, _settings, context, formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `OneBot 通知配置错误: ${check.error}`;
    try {
      const endpoint = buildOneBotEndpoint(channel.config);
      const isGroup = channel.config.target_type === 'group';
      const headers = { 'Content-Type': 'application/json' };
      if (channel.config.access_token) {
        headers.Authorization = `Bearer ${channel.config.access_token}`;
      }
      const body = {
        [isGroup ? 'group_id' : 'user_id']: channel.config.target_id,
        message: [
          {
            type: 'text',
            data: {
              text: `${context.title}\n${String(formattedMsg || '').replace(/\*/g, '')}\n`
            }
          }
        ]
      };
      await fetchWithRetry(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      }, undefined, options.fetchRetryOptions);
      return null;
    } catch (e) {
      return 'OneBot 通知发送失败: ' + deliveryFailure(e);
    }
  },

  async webhook(channel, _settings, context, _formattedMsg, options) {
    const check = validateNotificationChannel(channel);
    if (!check.valid) return `自定义 Webhook 通知失败: ${check.error}`;
    try {
      await sendWebhookChannel(channel.config, context, options);
      return null;
    } catch (e) {
      return '自定义 Webhook 通知发送失败: ' + deliveryFailure(e);
    }
  }
};

function unpackNotificationArgs(msgOrContext, notificationContext) {
  if (msgOrContext && typeof msgOrContext === 'object' && !Array.isArray(msgOrContext)) {
    const ctx = { ...msgOrContext };
    const msg = ctx.message ?? ctx.text ?? '';
    return { msg: String(msg), context: ctx };
  }
  return {
    msg: String(msgOrContext ?? ''),
    context: notificationContext && typeof notificationContext === 'object' ? notificationContext : {}
  };
}

async function deliverSingleChannel(channel, settings, context, formattedMsg, options = {}) {
  const name = channel.name || NOTIFICATION_CHANNEL_DEFAULT_NAMES[channel.type] || channel.type;
  const dispatcher = CHANNEL_DISPATCHERS[channel.type];
  if (!dispatcher) {
    return { id: channel.id, type: channel.type, name, ok: false, error: `不支持的通知渠道类型: ${channel.type}` };
  }
  try {
    const error = await dispatcher(channel, settings, context, formattedMsg, options);
    if (error) {
      return { id: channel.id, type: channel.type, name, ok: false, error };
    }
    return { id: channel.id, type: channel.type, name, ok: true };
  } catch (e) {
    return {
      id: channel.id,
      type: channel.type,
      name,
      ok: false,
      error: deliveryFailure(e)
    };
  }
}

export async function sendNotificationDetailed(settings, msgOrContext, notificationContext = {}, options = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const { msg, context: rawContext } = unpackNotificationArgs(msgOrContext, notificationContext);
  const context = buildNotificationContext(safeSettings, msg, rawContext);
  const formattedMsg = formatNotificationMessage(safeSettings, msg, context);
  context.notification = formattedMsg;

  const resolvedChannels = resolveNotificationChannels(safeSettings);
  const targetChannels = resolvedChannels.filter(ch => ch.enabled && hasChannelPrimaryTarget(ch));

  if (targetChannels.length === 0) {
    return {
      ok: false,
      total: 0,
      succeeded: 0,
      failed: 0,
      results: [],
      error: '未配置启用的通知渠道'
    };
  }

  const settled = await Promise.allSettled(
    targetChannels.map(ch => deliverSingleChannel(ch, safeSettings, context, formattedMsg, options))
  );

  const results = settled.map((item, idx) => {
    const ch = targetChannels[idx];
    const name = ch.name || NOTIFICATION_CHANNEL_DEFAULT_NAMES[ch.type] || ch.type;
    if (item.status === 'fulfilled') {
      return item.value;
    }
    return {
      id: ch.id,
      type: ch.type,
      name,
      ok: false,
      error: deliveryFailure(item.reason)
    };
  });

  const succeeded = results.filter(r => r.ok).length;
  const failed = results.length - succeeded;
  const ok = results.length > 0 && failed === 0;

  let error;
  if (!ok) {
    const failedResults = results.filter(r => !r.ok);
    error = results.length === 1 && failedResults.length === 1
      ? failedResults[0].error
      : failedResults.map(r => `[${r.name}] ${r.error}`).join('; ');
  }

  return {
    ok,
    total: results.length,
    succeeded,
    failed,
    results,
    ...(error ? { error } : {})
  };
}

export async function sendNotification(settings, msgOrContext, notificationContext = {}, options = {}) {
  const detailed = await sendNotificationDetailed(settings, msgOrContext, notificationContext, options);
  if (detailed.ok) return undefined;
  return detailed.error || '未配置启用的通知渠道';
}

const LEGACY_TEST_FIELDS = [
  'tg_bot_token',
  'tg_chat_id',
  'notification_webhook_enabled',
  'notification_webhook_url',
  'notification_webhook_method',
  'notification_webhook_format',
  'notification_webhook_headers',
  'notification_webhook_body'
];

function formatTestOutcome(detailed) {
  if (detailed.ok) {
    return {
      ok: true,
      status: 200,
      success: true,
      message: 'testNotificationSent',
      total: detailed.total,
      succeeded: detailed.succeeded,
      failed: detailed.failed,
      results: detailed.results
    };
  }
  const summary = detailed.error
    || detailed.results.filter(r => !r.ok).map(r => `[${r.name}] ${r.error || '发送失败'}`).join('; ')
    || '未配置启用的通知渠道';
  return {
    ok: false,
    status: detailed.total > 0 ? 200 : 400,
    success: false,
    code: detailed.total > 0 ? 'notification_failed' : 'notification_channel_required',
    error: `testNotificationFailed: ${summary}`,
    message: `testNotificationFailed: ${summary}`,
    total: detailed.total,
    succeeded: detailed.succeeded,
    failed: detailed.failed,
    results: detailed.results
  };
}

export async function executeTestNotification(savedSettings = {}, input = {}, options = {}) {
  const safeSaved = savedSettings && typeof savedSettings === 'object' ? savedSettings : {};
  const data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  const notificationLanguage = normalizeNotificationLanguage(
    data.notification_language !== undefined ? data.notification_language : safeSaved.notification_language
  );
  const renderSettings = {
    ...safeSaved,
    notification_template: normalizeNotificationTemplate(
      data.notification_template !== undefined ? data.notification_template : safeSaved.notification_template
    ),
    notification_timezone: normalizeNotificationTimezone(
      data.notification_timezone !== undefined ? data.notification_timezone : safeSaved.notification_timezone
    ),
    notification_language: notificationLanguage,
    expire_notification_time: normalizeExpireNotificationTime(
      data.expire_notification_time !== undefined ? data.expire_notification_time : safeSaved.expire_notification_time
    )
  };

  const messages = getNotificationMessages({ notification_language: notificationLanguage });
  const testContext = {
    event: messages.events.test,
    emoji: '✅',
    clients: ['CFSMX'],
    count: 1,
    message: messages.testMessage
  };

  const existingChannels = resolveNotificationChannels(safeSaved);
  const existingById = new Map(existingChannels.map(ch => [ch.id, ch]));

  // 1. 单渠道草稿对象测试（channel）
  if (data.channel !== undefined && data.channel !== null) {
    if (typeof data.channel !== 'object' || Array.isArray(data.channel)) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: 'channel 必须为对象',
        message: 'channel 必须为对象',
        results: []
      };
    }
    const backfilled = backfillSingleChannelSecrets(data.channel, existingById);
    if (!backfilled.ok) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: backfilled.error,
        message: backfilled.error,
        results: []
      };
    }
    const normalized = normalizeNotificationChannel({ ...backfilled.channel, enabled: true }, 0);
    if (!normalized) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: '通知渠道格式无效',
        message: '通知渠道格式无效',
        results: []
      };
    }
    const check = validateNotificationChannel(normalized);
    if (!check.valid) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: check.error,
        message: check.error,
        results: []
      };
    }
    const detailed = await sendNotificationDetailed(
      { ...renderSettings, notification_channels: [normalized] },
      messages.testMessage,
      testContext,
      options
    );
    return formatTestOutcome(detailed);
  }

  // 2. 指定渠道 ID 单通道测试（channel_id）
  if (data.channel_id !== undefined && String(data.channel_id).trim() !== '') {
    const targetId = String(data.channel_id).trim();
    let pool = existingChannels;
    if (data.notification_channels !== undefined) {
      const parsedPool = Array.isArray(data.notification_channels)
        ? data.notification_channels
        : (typeof data.notification_channels === 'string' && data.notification_channels.trim()
          ? (() => {
              try {
                const p = JSON.parse(data.notification_channels);
                return Array.isArray(p) ? p : null;
              } catch (_) {
                return null;
              }
            })()
          : null);
      if (parsedPool === null) {
        return {
          ok: false,
          status: 400,
          success: false,
          code: 'invalid_notification_channel',
          error: 'notification_channels 格式无效',
          message: 'notification_channels 格式无效',
          results: []
        };
      }
      pool = [];
      for (let i = 0; i < parsedPool.length; i += 1) {
        const rawItem = parsedPool[i];
        if (!rawItem || typeof rawItem !== 'object') continue;
        if (String(rawItem.id || '').trim() !== targetId) continue;
        const backfilled = backfillSingleChannelSecrets(rawItem, existingById);
        if (!backfilled.ok) {
          return {
            ok: false,
            status: 400,
            success: false,
            code: 'invalid_notification_channel',
            error: backfilled.error,
            message: backfilled.error,
            results: []
          };
        }
        const normalized = normalizeNotificationChannel(backfilled.channel, i);
        if (normalized) pool.push(normalized);
      }
    }

    const found = pool.find(ch => ch.id === targetId);
    if (!found) {
      return {
        ok: false,
        status: 404,
        success: false,
        code: 'notification_channel_not_found',
        error: `未找到指定通知渠道: ${targetId}`,
        message: `未找到指定通知渠道: ${targetId}`,
        results: []
      };
    }

    const targetChannel = { ...found, enabled: true };
    const check = validateNotificationChannel(targetChannel);
    if (!check.valid) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: check.error,
        message: check.error,
        results: []
      };
    }
    const detailed = await sendNotificationDetailed(
      { ...renderSettings, notification_channels: [targetChannel] },
      messages.testMessage,
      testContext,
      options
    );
    return formatTestOutcome(detailed);
  }

  // 3. 草稿多渠道列表并发测试（notification_channels）
  if (data.notification_channels !== undefined) {
    const prepared = prepareNotificationChannelsForSave(data.notification_channels, safeSaved, {
      validateEnabledOnly: true
    });
    if (!prepared.ok) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'invalid_notification_channel',
        error: prepared.error,
        message: prepared.error,
        results: []
      };
    }
    const enabledChannels = prepared.channels.filter(ch => ch.enabled);
    if (enabledChannels.length === 0) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'notification_channel_required',
        error: '未配置启用的通知渠道',
        message: '未配置启用的通知渠道',
        results: []
      };
    }
    const detailed = await sendNotificationDetailed(
      { ...renderSettings, notification_channels: prepared.channels },
      messages.testMessage,
      testContext,
      options
    );
    return formatTestOutcome(detailed);
  }

  // 4. 兼容旧请求体仅传 tg_bot_token / notification_webhook_* 的场景
  const hasLegacyOverride = LEGACY_TEST_FIELDS.some(key => Object.prototype.hasOwnProperty.call(data, key));
  if (hasLegacyOverride) {
    const rawToken = data.tg_bot_token !== undefined
      ? (isSecretMaskSentinel(data.tg_bot_token) ? (safeSaved.tg_bot_token || '') : data.tg_bot_token)
      : (safeSaved.tg_bot_token || '');
    const rawWebhookUrl = data.notification_webhook_url !== undefined
      ? (isSecretMaskSentinel(data.notification_webhook_url) ? (safeSaved.notification_webhook_url || '') : data.notification_webhook_url)
      : (safeSaved.notification_webhook_url || '');
    const rawWebhookHeaders = data.notification_webhook_headers !== undefined
      ? (isSecretMaskSentinel(data.notification_webhook_headers) ? (safeSaved.notification_webhook_headers || '') : data.notification_webhook_headers)
      : (safeSaved.notification_webhook_headers || '');
    const legacySettings = {
      ...renderSettings,
      notification_channels: '',
      tg_bot_token: rawToken,
      tg_chat_id: data.tg_chat_id !== undefined ? data.tg_chat_id : (safeSaved.tg_chat_id || ''),
      notification_webhook_enabled: normalizeBooleanSetting(
        data.notification_webhook_enabled !== undefined ? data.notification_webhook_enabled : safeSaved.notification_webhook_enabled
      ),
      notification_webhook_url: rawWebhookUrl,
      notification_webhook_method: normalizeNotificationWebhookMethod(
        data.notification_webhook_method !== undefined ? data.notification_webhook_method : safeSaved.notification_webhook_method
      ),
      notification_webhook_format: normalizeNotificationWebhookFormat(
        data.notification_webhook_format !== undefined ? data.notification_webhook_format : safeSaved.notification_webhook_format
      ),
      notification_webhook_headers: normalizeNotificationWebhookHeaders(rawWebhookHeaders),
      notification_webhook_body: normalizeNotificationWebhookBody(
        data.notification_webhook_body !== undefined ? data.notification_webhook_body : safeSaved.notification_webhook_body
      )
    };

    const webhookEnabled = legacySettings.notification_webhook_enabled === 'true';
    if (webhookEnabled) {
      if (!String(legacySettings.notification_webhook_url || '').trim()) {
        return {
          ok: false,
          status: 400,
          success: false,
          code: 'webhook_url_required',
          error: 'notificationWebhookUrlRequired',
          message: 'notificationWebhookUrlRequired',
          results: []
        };
      }
    } else if (!isSmtpNotificationTarget(legacySettings.tg_bot_token) && !String(legacySettings.tg_bot_token || '').trim()) {
      return {
        ok: false,
        status: 400,
        success: false,
        code: 'tg_bot_token_required',
        error: 'tgBotTokenRequired',
        message: 'tgBotTokenRequired',
        results: []
      };
    }

    const detailed = await sendNotificationDetailed(legacySettings, messages.testMessage, testContext, options);
    return formatTestOutcome(detailed);
  }

  // 5. 省略所有渠道参数时：自动回退 D1 当前全部已启用渠道并发测试
  const enabledSaved = existingChannels.filter(ch => ch.enabled);
  if (enabledSaved.length === 0) {
    return {
      ok: false,
      status: 400,
      success: false,
      code: 'notification_channel_required',
      error: '未配置启用的通知渠道',
      message: '未配置启用的通知渠道',
      results: []
    };
  }
  const detailed = await sendNotificationDetailed(renderSettings, messages.testMessage, testContext, options);
  return formatTestOutcome(detailed);
}

export async function checkOfflineNodes(db, options = {}) {
  const siteSettings = options.siteSettings ?? await loadSiteSettings(db);
  const tgNotifyMinutes = getTgNotifyMinutes(siteSettings.tg_notify);

  if (tgNotifyMinutes === 0 || !hasNotificationTarget(siteSettings)) return;

  try {
    const servers = (await getAllServers(db)).filter(server => server.offline_notify_disabled !== '1');
    if (servers.length === 0) return;

    const latestTimestampsMap = await getLatestTimestampsForAllServers(db, { servers });
    if (!latestTimestampsMap) {
      // 获取失败时跳过本次检测，避免把所有服务器误判为离线
      debug('[Cron] 获取最新上报时间戳失败，跳过本次离线检测');
      return;
    }

    let alertState = {};
    const stateRes = await db.prepare(
      "SELECT value FROM settings WHERE key = 'alert_state'"
    ).first();
    
    if (stateRes) {
      try {
        alertState = JSON.parse(stateRes.value);
      } catch (e) {
        alertState = {};
      }
    }

    const now = Date.now();
    const offlineThreshold = tgNotifyMinutes * 60 * 1000;
    const offlineNodes = [];
    const recoveredNodes = [];

    // 已送达离线沿用 true，已送达在线沿用缺键。仅未送达事件需要保存观测与退避状态。
    let changed = false;
    const settle = (id, offline) => {
      if (offline) alertState[id] = true;
      else delete alertState[id];
      changed = true;
    };
    for (const s of servers) {
      const lastReportTime = latestTimestampsMap.get(s.id);
      const observedOffline = !latestTimestampsMap.has(s.id) || now - lastReportTime > offlineThreshold;
      const previous = alertState[s.id];
      const deliveredOffline = previous === true || previous?.deliveredOffline === true;
      const pending = previous?.pendingOffline !== undefined;
      if (!pending && deliveredOffline === observedOffline) continue;
      if (pending && previous.attempts >= 5) {
        if (observedOffline === deliveredOffline) settle(s.id, deliveredOffline);
        continue;
      }
      // 短暂故障可能在退避期间恢复。仍按事件原顺序补发，下一轮再判定后续转换。
      if (pending && previous.nextRetryAt > now) {
        if (observedOffline !== previous.observedOffline) {
          previous.observedOffline = observedOffline;
          changed = true;
        }
        continue;
      }
      const eventOffline = pending ? previous.pendingOffline : observedOffline;
      (eventOffline ? offlineNodes : recoveredNodes).push({
        id: s.id, name: s.name, observedOffline, attempts: previous?.attempts || 0,
        lastReportTime: pending ? previous.lastReportTime : lastReportTime
      });
    }

    const messages = getNotificationMessages(siteSettings);
    for (const [nodes, offline] of [[offlineNodes, true], [recoveredNodes, false]]) {
      if (!nodes.length) continue;
      const message = nodes.map(n => offline
        ? n.name + '  ' + messages.lastReport(formatLastReportTime(n.lastReportTime, siteSettings))
        : n.name).join('\n');
      const delivery = await sendNotificationDetailed(siteSettings, message, {
        event: offline ? messages.events.offline : messages.events.recovered,
        emoji: offline ? '❌' : '✅',
        clients: nodes.map(n => n.name), count: nodes.length, message
      }, { fetchRetryOptions: options.fetchRetryOptions }).catch(() => ({ succeeded: 0 }));
      for (const node of nodes) {
        if (delivery.succeeded > 0) {
          settle(node.id, offline);
        } else {
          const attempts = node.attempts + 1;
          alertState[node.id] = {
            observedOffline: node.observedOffline, deliveredOffline: !offline, pendingOffline: offline,
            lastReportTime: node.lastReportTime ?? null, attempts,
            nextRetryAt: attempts < 5 ? now + 60000 * 2 ** (attempts - 1) : null
          };
          changed = true;
        }
      }
    }
    if (changed) {
      await db.prepare(
        'INSERT INTO settings (key, value) VALUES ("alert_state", ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).bind(JSON.stringify(alertState)).run();
    }
  } catch (e) {
    console.error('离线检测失败:', e);
  }
}

export async function checkResourceAlerts(env, options = {}) {
  if (!env?.DB || !env?.METRICS_BROADCASTER) return;

  const db = env.DB;
  const minute = Number.isFinite(options?.minute) ? options.minute : new Date().getUTCMinutes();
  // 每 2 分钟强制刷新一次设置，其余分钟复用缓存（TTL 120s），降低每分钟的 CPU 开销
  const forceRefresh = minute % 2 === 0;
  const siteSettings = options.siteSettings ?? await loadSiteSettings(db, { forceRefresh });
  if (!hasNotificationTarget(siteSettings)) return;

  const resourceConfig = getResourceAlertConfig(siteSettings);

  if (!resourceConfig.enabled || !resourceConfig.hasRules) {
    if (!resourceAlertStateKnownEmpty) {
      await clearResourceAlertState(db);
    }
    return;
  }

  try {
    const allServers = await getAllServers(db);
    if (allServers.length === 0) {
      await clearResourceAlertState(db);
      return;
    }

    const serverMap = new Map(allServers.map(server => [String(server.id), server]));
    const id = env.METRICS_BROADCASTER.idFromName('global');
    const stub = env.METRICS_BROADCASTER.get(id);
    const activeMap = new Map();
    const evaluationMap = new Map();
    const configuredRules = [];
    const configuredRuleServers = [];
    const evaluatedRuleServers = [];

    const configSignature = JSON.stringify({
      rules: resourceConfig.rules.map(rule => ({
        id: rule.id,
        name: rule.name,
        metric: rule.metric,
        threshold: rule.threshold,
        servers: rule.servers,
        intervalMinutes: rule.intervalMinutes,
        mode: rule.mode
      }))
    });

    for (const rule of resourceConfig.rules) {
      const serverIds = getResourceAlertRuleServerIds(rule, allServers);
      if (serverIds.length === 0) continue;

      const ruleServers = [];
      for (const serverId of serverIds) {
        const server = serverMap.get(String(serverId));
        if (!server) continue;
        ruleServers.push({
          key: getResourceAlertRuleStateKey(rule, serverId),
          rule,
          server,
          serverId: String(serverId)
        });
      }
      if (ruleServers.length === 0) continue;
      configuredRuleServers.push(...ruleServers);
      configuredRules.push({ rule, serverIds, ruleServers });
    }

    if (configuredRuleServers.length === 0) {
      await clearResourceAlertState(db);
      return;
    }

    const evaluationResults = await evaluateResourceAlertRules(stub, configuredRules);
    for (const { rule, ruleServers } of configuredRules) {
      const result = evaluationResults.get(String(rule.id));
      if (!result) continue;
      const evaluatedServerIdSet = new Set(result.evaluatedServerIds);
      evaluatedRuleServers.push(...ruleServers.filter(item => evaluatedServerIdSet.has(item.serverId)));
      for (const alert of result.alerts) {
        activeMap.set(getResourceAlertRuleStateKey(rule, alert.serverId), { rule, alert });
      }
      for (const evaluation of result.evaluations || []) {
        evaluationMap.set(getResourceAlertRuleStateKey(rule, evaluation.serverId), evaluation);
      }
    }

    const stateRow = await db.prepare(
      `SELECT value FROM settings WHERE key = ?`
    ).bind(RESOURCE_ALERT_STATE_KEY).first();
    const hadStoredState = !!stateRow;
    const parsedState = parseResourceAlertState(stateRow);
    let alertState = parsedState.servers || {};

    const now = Date.now();
    const alertNodes = [];
    const recoveredNodes = [];
    const validStateKeys = new Set(configuredRuleServers.map(item => item.key));
    let stateChanged = hadStoredState && parsedState.signature !== configSignature;

    for (const key of Object.keys(alertState)) {
      if (!validStateKeys.has(key)) {
        delete alertState[key];
        stateChanged = true;
      }
    }

    for (const { key, rule, server } of evaluatedRuleServers) {
      const active = activeMap.get(key);
      const alert = active?.alert;
      const currentState = alertState[key];
      const currentStatus = currentState
        ? getResourceAlertStateStatus(currentState)
        : '';
      const ruleIntervalMs = getResourceAlertRuleIntervalMs(rule);

      if (alert) {
        const isActiveAlert = currentStatus === RESOURCE_ALERT_STATE_ACTIVE;
        const recoveredAt = currentStatus === RESOURCE_ALERT_STATE_RECOVERED
          ? getResourceAlertStateTimestamp(currentState, 'recoveredAt')
          : 0;
        if (recoveredAt > 0 && now - recoveredAt < ruleIntervalMs) {
          continue;
        }

        if (!isActiveAlert) {
          alertNodes.push({ rule, server, alert });
          alertState[key] = {
            status: RESOURCE_ALERT_STATE_ACTIVE,
            alertAt: now,
            lastTriggeredAt: now,
            metrics: getStoredResourceAlertMetrics(alert)
          };
          stateChanged = true;
        } else {
          const lastTriggeredAt = getResourceAlertStateTimestamp(currentState, 'lastTriggeredAt');
          if (lastTriggeredAt === 0 || now - lastTriggeredAt >= ruleIntervalMs) {
            alertState[key] = {
              ...currentState,
              status: RESOURCE_ALERT_STATE_ACTIVE,
              alertAt: getResourceAlertStateTimestamp(currentState, 'alertAt') || now,
              lastTriggeredAt: now,
              metrics: getStoredResourceAlertMetrics(alert)
            };
            stateChanged = true;
          }
        }
      } else if (currentState) {
        if (currentStatus === RESOURCE_ALERT_STATE_ACTIVE) {
          const evaluation = expandResourceAlertEvaluation(evaluationMap.get(key));
          if (!canRecoverResourceAlert(evaluation)) {
            continue;
          }

          recoveredNodes.push({ rule, server, metrics: evaluation?.metrics || [] });
          alertState[key] = {
            ...currentState,
            status: RESOURCE_ALERT_STATE_RECOVERED,
            recoveredAt: now,
            metrics: evaluation?.metrics || currentState.metrics
          };
          stateChanged = true;
        } else {
          const recoveredAt = getResourceAlertStateTimestamp(currentState, 'recoveredAt');
          if (recoveredAt === 0 || now - recoveredAt >= ruleIntervalMs) {
            delete alertState[key];
            stateChanged = true;
          }
        }
      }
    }

    if (stateChanged) {
      await saveResourceAlertState(db, configSignature, alertState, hadStoredState);
    }

    const notificationPayloads = buildResourceAlertNotificationPayloads(alertNodes, recoveredNodes, siteSettings);
    for (const payload of notificationPayloads) {
      const notificationError = await sendNotification(siteSettings, payload.msg, payload.context);
      if (notificationError) {
        console.warn('[ResourceAlert] notification failed:', notificationError);
      }
    }
  } catch (e) {
    console.error('资源负载告警检测失败:', e);
  }
}

export async function checkExpiringServers(db, options = {}) {
  const siteSettings = await loadSiteSettings(db);
  const now = Number(options?.now || Date.now());

  if (options?.scheduled && !isExpireNotificationTimeDue(siteSettings, now)) {
    return false;
  }

  try {
    const allServers = await getAllServers(db);
    const expiringServers = [];
    const reminderDays = getExpireReminderDays(siteSettings.expire_reminder);
    const shouldNotify = reminderDays > 0 && hasNotificationTarget(siteSettings);
    const renewedServers = [];
    const currentDateSerial = getZonedDateSerial(now, siteSettings.notification_timezone);

    for (const s of allServers) {
      if (!s.expire_date) continue;

      const billingCycle = normalizeBillingCycle(detectBillingCycle(s.price) || s.billing_cycle);
      // 续费时机 = 到期日 - min(提醒天数, 5)，最长提前 5 天
      const renewal = renewExpireDateIfNeeded(s.expire_date, billingCycle, s.auto_renewal, now, Math.min(reminderDays, 5));
      if (renewal.renewed) {
        await db.prepare(
          'UPDATE servers SET expire_date = ?, billing_cycle = ? WHERE id = ?'
        ).bind(renewal.expire_date, billingCycle, s.id).run();
        s.expire_date = renewal.expire_date;
        s.billing_cycle = billingCycle;
        renewedServers.push({ name: s.name, expire_date: renewal.expire_date });
        debug(`[Cron] 服务器 ${s.name} 已自动续费，到期日期更新为 ${s.expire_date}`);
      }

      // 勾选自动续费的节点只走「续费成功」提醒，不计入到期提醒
      if (isEnabledFlag(s.auto_renewal)) continue;

      if (!shouldNotify) continue;

      const expireDateSerial = parseDateSerial(s.expire_date);
      if (!Number.isFinite(expireDateSerial) || !Number.isFinite(currentDateSerial)) continue;

      const days = expireDateSerial - currentDateSerial;

      debug(`[Cron] 检测到服务器 ${s.name} 到期日期 ${s.expire_date}，剩余天数 ${days} 天`);

      if (days > 0 && days <= reminderDays) {
        expiringServers.push({ name: s.name, expire_date: s.expire_date, days });
      }
    }

    const messages = getNotificationMessages(siteSettings);
    if (renewedServers.length > 0) {
      clearServersListCache();

      // 续费成功提醒：与「到期提醒」开关解耦，只要配置了通知渠道就发送
      if (hasNotificationTarget(siteSettings)) {
        const renewalList = renewedServers.map(s => `${s.name}  ${messages.renewedUntil(s.expire_date)}`).join('\n');
        debug(`[Cron] 发送自动续费成功通知: ${renewalList}`);
        try {
          await sendNotification(siteSettings, renewalList, {
            event: messages.events.renewed,
            emoji: '✅',
            clients: renewedServers.map(s => s.name),
            count: renewedServers.length,
            message: renewalList
          });
        } catch (e) {
          console.error('自动续费成功通知发送失败:', e);
        }
      }
    }

    if (expiringServers.length > 0) {
      const serverList = expiringServers.map(s => `${s.name}  ${messages.daysLeft(s.days)}  ${s.expire_date}`).join('\n');
      const msg = serverList;
      debug(`[Cron] 发送到期提醒通知: ${msg}`);
      try {
        await sendNotification(siteSettings, msg, {
          event: messages.events.expiring,
          emoji: '⚠️',
          clients: expiringServers.map(s => s.name),
          count: expiringServers.length,
          message: serverList
        });
      } catch (e) {
        console.error('服务器到期提醒通知发送失败:', e);
      }
    }
    return true;
  } catch (e) {
    console.error('到期检测失败:', e);
    return false;
  }
}
