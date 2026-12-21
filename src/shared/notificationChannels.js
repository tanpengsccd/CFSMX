// 单一权威多渠道通知模型与前后端共享契约（Item 103）
// 零外部依赖纯模块：可供 Worker 后端、单测与前端表单校验直接复用。

import { isSecretMaskSentinel, maskSecretPreview } from './secretMask.js';

export const NOTIFICATION_CHANNELS_MAX = 20;
export const NOTIFICATION_SECRET_MASK = '***configured***';

export const NOTIFICATION_CHANNEL_TYPES = Object.freeze([
  'telegram',
  'feishu',
  'dingtalk',
  'wecom',
  'bark',
  'smtp',
  'serverchan',
  'wxpusher',
  'gotify',
  'onebot',
  'webhook'
]);

export const NOTIFICATION_CHANNEL_TYPE_SET = new Set(NOTIFICATION_CHANNEL_TYPES);

export const NOTIFICATION_CHANNEL_DEFAULT_NAMES = Object.freeze({
  telegram: 'Telegram',
  feishu: '飞书',
  dingtalk: '钉钉',
  wecom: '企业微信',
  bark: 'Bark',
  smtp: 'SMTP 邮件',
  serverchan: 'Server酱',
  wxpusher: 'WxPusher',
  gotify: 'Gotify',
  onebot: 'OneBot',
  webhook: 'Webhook'
});

// 每种通道类型下需要脱敏与回填的敏感 config 子字段
export const NOTIFICATION_CHANNEL_SECRET_FIELDS = Object.freeze({
  telegram: Object.freeze(['bot_token']),
  feishu: Object.freeze(['webhook_url']),
  dingtalk: Object.freeze(['webhook_url']),
  wecom: Object.freeze(['webhook_url']),
  bark: Object.freeze(['url']),
  smtp: Object.freeze(['pass']),
  serverchan: Object.freeze(['send_key']),
  wxpusher: Object.freeze(['spt']),
  gotify: Object.freeze(['app_token']),
  onebot: Object.freeze(['access_token']),
  webhook: Object.freeze(['url', 'headers'])
});

export const NOTIFICATION_WEBHOOK_METHODS = Object.freeze(['GET', 'POST']);
export const NOTIFICATION_WEBHOOK_FORMATS = Object.freeze(['json', 'form', 'text']);
export const DEFAULT_NOTIFICATION_WEBHOOK_BODY = '{\n  "title": "{{emoji}} {{event}}",\n  "content": "{{notification}}"\n}';

const LEGACY_DEFAULT_NOTIFICATION_WEBHOOK_BODIES = [
  '{\n  "event": "{{event}}",\n  "client": "{{client}}",\n  "message": "{{message}}",\n  "time": "{{time}}"\n}',
  '{\n  "title": "{{title}}",\n  "event": "{{event}}",\n  "client": "{{client}}",\n  "clients": "{{clients}}",\n  "count": "{{count}}",\n  "message": "{{message}}",\n  "notification": "{{notification}}",\n  "time": "{{time}}"\n}',
  '{\n  "title": "{{event}}",\n  "content": "{{notification}}"\n}'
];

const SMTP_ALLOWED_SECURE = Object.freeze(['auto', 'tls', 'starttls']);
const SMTP_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SERVERCHAN_MAX_KEY_PATTERN = /^scx-([1-9][0-9]{0,19})-(.+)$/;
const SERVERCHAN_SC3_KEY_PATTERN = /^sctp(\d+)t/;
const SERVERCHAN_DIRECT_TURBO_KEY_PATTERN = /^SCT[^\s/:]+$/;
const WXPUSHER_SPT_PATTERN = /^SPT_[^\s/?#]+$/;
const HAS_CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/;

function normalizeBool(value, fallback = false) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (value === null || value === undefined || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function normalizeWebhookMethod(value) {
  const method = String(value || '').trim().toUpperCase();
  return NOTIFICATION_WEBHOOK_METHODS.includes(method) ? method : 'POST';
}

function normalizeWebhookFormat(value) {
  const format = String(value || '').trim().toLowerCase();
  return NOTIFICATION_WEBHOOK_FORMATS.includes(format) ? format : 'json';
}

function normalizeWebhookHeaders(value) {
  return String(value ?? '').slice(0, 4000);
}

function normalizeWebhookBody(value) {
  const body = String(value ?? '').trim();
  if (LEGACY_DEFAULT_NOTIFICATION_WEBHOOK_BODIES.includes(body)) {
    return DEFAULT_NOTIFICATION_WEBHOOK_BODY;
  }
  return (body || DEFAULT_NOTIFICATION_WEBHOOK_BODY).slice(0, 8000);
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

export function normalizeSmtpAddress(value) {
  return String(value || '').replace(/[\r\n]/g, '').trim();
}

export function isSmtpNotificationTarget(token) {
  return String(token || '').trim().toLowerCase().indexOf('smtp:') === 0;
}

export function parseSmtpUri(rawToken) {
  const url = new URL(String(rawToken || '').trim());
  const host = url.hostname || '';
  const secureParam = (url.searchParams.get('secure') || 'auto').toLowerCase();
  const secure = SMTP_ALLOWED_SECURE.includes(secureParam) ? secureParam : 'auto';
  const port = url.port ? Number(url.port) : (secure === 'tls' ? 465 : 587);
  const user = safeDecodeURIComponent(url.username || '');
  const pass = safeDecodeURIComponent(url.password || '');
  const from = normalizeSmtpAddress(url.searchParams.get('from') || user);
  const to = (url.searchParams.get('to') || '')
    .split(',')
    .map(normalizeSmtpAddress)
    .filter(Boolean)
    .join(',');

  return { host, port, secure, user, pass, from, to };
}

export function buildSmtpUri(config = {}) {
  const host = String(config.host || '').trim();
  const secureParam = String(config.secure || 'auto').trim().toLowerCase();
  const secure = SMTP_ALLOWED_SECURE.includes(secureParam) ? secureParam : 'auto';
  const port = Number(config.port) || (secure === 'tls' ? 465 : 587);
  const user = encodeURIComponent(String(config.user || ''));
  const pass = encodeURIComponent(String(config.pass || ''));
  const params = new URLSearchParams();
  const from = normalizeSmtpAddress(config.from || config.user || '');
  const to = Array.isArray(config.to)
    ? config.to.map(normalizeSmtpAddress).filter(Boolean).join(',')
    : String(config.to || '').split(',').map(normalizeSmtpAddress).filter(Boolean).join(',');
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  params.set('secure', secure);
  return `smtp://${user}:${pass}@${host}:${port}?${params.toString()}`;
}

export function buildServerChanUrl(sendkey) {
  const key = String(sendkey ?? '').trim();
  if (!key) {
    throw new Error('缺少 Server酱 SendKey');
  }
  if (key.startsWith('scx-')) {
    const match = key.match(SERVERCHAN_MAX_KEY_PATTERN);
    if (!match) {
      throw new Error('无效的 Server酱 Max SendKey 格式');
    }
    return `https://${match[1]}.max.ft07.com/${key}.send`;
  }
  if (key.startsWith('sctp')) {
    const match = key.match(SERVERCHAN_SC3_KEY_PATTERN);
    if (!match) {
      throw new Error('无效的 Server酱³ SendKey 格式');
    }
    return `https://${match[1]}.push.ft07.com/send/${key}.send`;
  }
  if (HAS_CONTROL_OR_WHITESPACE_RE.test(key) || key.includes('/')) {
    throw new Error('无效的 Server酱 SendKey 格式');
  }
  return `https://sctapi.ftqq.com/${key}.send`;
}

export function resolveOfficialServerChanUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'sctapi.ftqq.com') {
    const sendMatch = parsed.pathname.match(/^\/([^/]+)\.send$/);
    if (sendMatch && (sendMatch[1].startsWith('scx-') || sendMatch[1].startsWith('sctp'))) {
      const canonical = buildServerChanUrl(sendMatch[1]);
      return parsed.search ? `${canonical}${parsed.search}` : canonical;
    }
    return rawUrl;
  }
  if (hostname === 'max.ft07.com' || hostname.endsWith('.max.ft07.com')) {
    const sendMatch = parsed.pathname.match(/^\/([^/]+)\.send$/);
    if (!sendMatch || !sendMatch[1].startsWith('scx-')) {
      throw new Error('无效的 Server酱 Max 推送地址');
    }
    const canonical = buildServerChanUrl(sendMatch[1]);
    if (new URL(canonical).hostname !== hostname) {
      throw new Error('无效的 Server酱 Max 推送地址');
    }
    return parsed.search ? `${canonical}${parsed.search}` : canonical;
  }
  if (hostname === 'push.ft07.com' || hostname.endsWith('.push.ft07.com')) {
    const sendMatch = parsed.pathname.match(/^\/send\/([^/]+)\.send$/);
    if (!sendMatch || !sendMatch[1].startsWith('sctp')) {
      throw new Error('无效的 Server酱³ 推送地址');
    }
    const canonical = buildServerChanUrl(sendMatch[1]);
    if (new URL(canonical).hostname !== hostname) {
      throw new Error('无效的 Server酱³ 推送地址');
    }
    return parsed.search ? `${canonical}${parsed.search}` : canonical;
  }
  return null;
}

export function isServerChanNotificationTarget(rawToken) {
  const trimmed = String(rawToken ?? '').trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('server:') ||
    trimmed.startsWith('scx-') ||
    trimmed.startsWith('sctp') ||
    SERVERCHAN_DIRECT_TURBO_KEY_PATTERN.test(trimmed)
  ) {
    return true;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const hostname = new URL(trimmed).hostname.toLowerCase();
      return (
        hostname === 'sctapi.ftqq.com' ||
        hostname === 'max.ft07.com' ||
        hostname.endsWith('.max.ft07.com') ||
        hostname === 'push.ft07.com' ||
        hostname.endsWith('.push.ft07.com')
      );
    } catch (_) {
      return false;
    }
  }
  return false;
}

export function resolveServerChanTarget(rawToken, { allowCustomUrl = false } = {}) {
  const trimmed = String(rawToken ?? '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('server:')) {
    const target = trimmed.slice('server:'.length).trim();
    if (!target) {
      throw new Error('缺少 Server酱推送地址或 SendKey');
    }
    if (/^https?:\/\//i.test(target)) {
      return resolveOfficialServerChanUrl(target) || target;
    }
    return buildServerChanUrl(target);
  }

  if (
    trimmed.startsWith('scx-') ||
    trimmed.startsWith('sctp') ||
    SERVERCHAN_DIRECT_TURBO_KEY_PATTERN.test(trimmed)
  ) {
    return buildServerChanUrl(trimmed);
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const official = resolveOfficialServerChanUrl(trimmed);
    if (official) return official;
    if (allowCustomUrl) {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    }
    return null;
  }

  if (allowCustomUrl) {
    return buildServerChanUrl(trimmed);
  }
  return null;
}

export function sanitizeServerChanErrorMessage(message, sensitiveValues = []) {
  let text = String(message || '请求失败');
  for (const secret of sensitiveValues) {
    if (secret) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  return text.replace(/\b(?:scx-[^\s/]+|sctp[^\s/]+|SCT[^\s/]+)/g, '[REDACTED]');
}

function isFeishuHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'open.feishu.cn' || h.endsWith('.feishu.cn') || h === 'open.larksuite.com' || h.endsWith('.larksuite.com');
}

function isDingTalkHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'oapi.dingtalk.com' || h === 'api.dingtalk.com';
}

function isWeComHostname(hostname) {
  return String(hostname || '').toLowerCase() === 'qyapi.weixin.qq.com';
}

function parseHttpUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function stripPrefixInsensitive(value, prefix) {
  const trimmed = String(value ?? '').trim();
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

function normalizeBarkUrl(rawUrl) {
  const stripped = stripPrefixInsensitive(rawUrl, 'bark:');
  if (!stripped || isSecretMaskSentinel(stripped)) return stripped;
  if (/^https?:\/\//i.test(stripped)) return stripped;
  // 纯 <key> 或 <key>/... 自动拼接官方 Bark 地址
  if (!HAS_CONTROL_OR_WHITESPACE_RE.test(stripped) && !stripped.includes('://')) {
    return `https://api.day.app/${stripped.replace(/^\/+/, '')}`;
  }
  return stripped;
}

function normalizeWxPusherSpt(rawSpt) {
  const trimmed = String(rawSpt ?? '').trim();
  if (!trimmed || isSecretMaskSentinel(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    const match = trimmed.match(/\/message\/(SPT_[^/?#\s]+)/);
    if (match) return match[1];
  }
  return trimmed;
}

function normalizeGotifyConfig(rawConfig = {}) {
  let serverUrl = String(rawConfig.server_url ?? '').trim();
  let appToken = String(rawConfig.app_token ?? '').trim();

  if (serverUrl && !isSecretMaskSentinel(serverUrl)) {
    const parsed = parseHttpUrl(serverUrl);
    if (parsed) {
      const queryToken = parsed.searchParams.get('token');
      if (queryToken) {
        if (!appToken || isSecretMaskSentinel(appToken)) {
          appToken = queryToken.trim();
        }
        parsed.searchParams.delete('token');
      }
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (cleanPath.endsWith('/message')) {
        parsed.pathname = cleanPath.slice(0, -'/message'.length) || '/';
      }
      serverUrl = parsed.toString().replace(/\/+$/, '');
    }
  }

  return {
    server_url: serverUrl,
    app_token: appToken
  };
}

export function buildGotifyEndpoint(config = {}) {
  const serverUrl = String(config.server_url || '').trim();
  const appToken = String(config.app_token || '').trim();
  const parsed = parseHttpUrl(serverUrl);
  if (!parsed) throw new Error('Gotify 服务器地址无效');
  if (!appToken) throw new Error('缺少 Gotify App Token');

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = trimmedPath.endsWith('/message')
    ? trimmedPath
    : `${trimmedPath}/message`;
  parsed.searchParams.set('token', appToken);
  return parsed.toString();
}

function normalizeOneBotConfig(rawConfig = {}) {
  let apiUrl = stripPrefixInsensitive(rawConfig.api_url ?? '', 'onebot:');
  let accessToken = String(rawConfig.access_token ?? '').trim();
  let rawTargetId = String(rawConfig.target_id ?? '').trim();
  let targetType = String(rawConfig.target_type ?? '').trim().toLowerCase();
  let inferredFromUrl = '';

  if (apiUrl && !isSecretMaskSentinel(apiUrl)) {
    const parsed = parseHttpUrl(apiUrl);
    if (parsed) {
      const queryToken = parsed.searchParams.get('access_token');
      if (queryToken) {
        if (!accessToken || isSecretMaskSentinel(accessToken)) {
          accessToken = queryToken.trim();
        }
        parsed.searchParams.delete('access_token');
      }
      if (/\/send_group_msg\/?$/i.test(parsed.pathname)) {
        inferredFromUrl = 'group';
      } else if (/\/send_private_msg\/?$/i.test(parsed.pathname)) {
        inferredFromUrl = 'private';
      }
      apiUrl = parsed.toString();
    }
  }

  // 修复历史 Bug：自动剥离 group: / private: 前缀并校准 target_type
  if (/^group:/i.test(rawTargetId)) {
    rawTargetId = rawTargetId.slice('group:'.length).trim();
    if (!targetType || targetType === 'private') {
      targetType = 'group';
    }
  } else if (/^private:/i.test(rawTargetId)) {
    rawTargetId = rawTargetId.slice('private:'.length).trim();
    if (!targetType) {
      targetType = 'private';
    }
  }

  if (targetType !== 'group' && targetType !== 'private') {
    targetType = inferredFromUrl || 'private';
  }

  return {
    api_url: apiUrl,
    access_token: accessToken,
    target_type: targetType,
    target_id: rawTargetId
  };
}

export function buildOneBotEndpoint(config = {}) {
  const apiUrl = String(config.api_url || '').trim();
  const parsed = parseHttpUrl(apiUrl);
  if (!parsed) throw new Error('OneBot 接口地址无效');

  const isGroup = config.target_type === 'group';
  const targetSegment = isGroup ? '/send_group_msg' : '/send_private_msg';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (/\/send_(?:group|private)_msg$/i.test(cleanPath)) {
    parsed.pathname = cleanPath.replace(/\/send_(?:group|private)_msg$/i, targetSegment);
  } else {
    parsed.pathname = `${cleanPath}${targetSegment}`;
  }

  const accessToken = String(config.access_token || '').trim();
  if (accessToken) {
    parsed.searchParams.set('access_token', accessToken);
  }
  return parsed.toString();
}

function normalizeSmtpConfig(rawConfig = {}) {
  let source = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  if (typeof source.uri === 'string' && isSmtpNotificationTarget(source.uri)) {
    try {
      source = { ...parseSmtpUri(source.uri), ...source };
    } catch (_) {}
  }

  const secureParam = String(source.secure ?? 'auto').trim().toLowerCase();
  const secure = SMTP_ALLOWED_SECURE.includes(secureParam) ? secureParam : 'auto';
  const rawPort = source.port;
  let port;
  if (rawPort === undefined || rawPort === null || rawPort === '') {
    port = secure === 'tls' ? 465 : 587;
  } else {
    port = Number(rawPort);
  }

  const user = String(source.user ?? source.username ?? '').trim();
  const pass = String(source.pass ?? source.password ?? '');
  const from = normalizeSmtpAddress(source.from ?? '');
  const to = Array.isArray(source.to)
    ? source.to.map(normalizeSmtpAddress).filter(Boolean).join(',')
    : String(source.to ?? '').split(',').map(normalizeSmtpAddress).filter(Boolean).join(',');

  return {
    host: String(source.host ?? '').trim(),
    port: Number.isFinite(port) ? port : rawPort,
    secure,
    user,
    pass,
    from,
    to
  };
}

function normalizeChannelId(rawId, index) {
  const cleaned = String(rawId || '').trim().replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64);
  return cleaned || `ch_${index + 1}`;
}

function normalizeChannelName(rawName, type) {
  const trimmed = String(rawName ?? '').trim().slice(0, 80);
  return trimmed || NOTIFICATION_CHANNEL_DEFAULT_NAMES[type] || type;
}

export function normalizeChannelConfig(type, rawConfig = {}) {
  const cfg = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  switch (type) {
    case 'telegram':
      return {
        bot_token: String(cfg.bot_token ?? '').trim(),
        chat_id: String(cfg.chat_id ?? '').trim()
      };
    case 'feishu':
    case 'dingtalk':
    case 'wecom':
      return {
        webhook_url: String(cfg.webhook_url ?? '').trim()
      };
    case 'bark':
      return {
        url: normalizeBarkUrl(cfg.url ?? '')
      };
    case 'smtp':
      return normalizeSmtpConfig(cfg);
    case 'serverchan':
      return {
        send_key: stripPrefixInsensitive(cfg.send_key ?? '', 'server:')
      };
    case 'wxpusher':
      return {
        spt: normalizeWxPusherSpt(cfg.spt ?? '')
      };
    case 'gotify':
      return normalizeGotifyConfig(cfg);
    case 'onebot':
      return normalizeOneBotConfig(cfg);
    case 'webhook':
      return {
        url: String(cfg.url ?? '').trim(),
        method: normalizeWebhookMethod(cfg.method),
        format: normalizeWebhookFormat(cfg.format),
        headers: normalizeWebhookHeaders(cfg.headers),
        body: normalizeWebhookBody(cfg.body)
      };
    default:
      return {};
  }
}

export function normalizeNotificationChannel(rawChannel, index = 0) {
  if (!rawChannel || typeof rawChannel !== 'object' || Array.isArray(rawChannel)) {
    return null;
  }
  const type = String(rawChannel.type || '').trim().toLowerCase();
  if (!NOTIFICATION_CHANNEL_TYPE_SET.has(type)) {
    return null;
  }
  return {
    id: normalizeChannelId(rawChannel.id, index),
    type,
    name: normalizeChannelName(rawChannel.name, type),
    enabled: normalizeBool(rawChannel.enabled, true),
    config: normalizeChannelConfig(type, rawChannel.config)
  };
}

function deduplicateChannelIds(channels) {
  const seen = new Set();
  return channels.map((ch, idx) => {
    let id = ch.id || `ch_${idx + 1}`;
    if (seen.has(id)) {
      let attempt = idx + 1;
      let candidate = `${id.slice(0, 56)}_${attempt}`;
      while (seen.has(candidate)) {
        attempt += 1;
        candidate = `${id.slice(0, 56)}_${attempt}`;
      }
      id = candidate;
    }
    seen.add(id);
    return id === ch.id ? ch : { ...ch, id };
  });
}

// ============================================================================
// 校验逻辑（Layer 1 语义校验，供保存前与发送前共用）
// ============================================================================

export function validateNotificationChannel(channel) {
  if (!channel || typeof channel !== 'object') {
    return { valid: false, error: '通知渠道对象无效' };
  }
  const type = String(channel.type || '').trim().toLowerCase();
  if (!NOTIFICATION_CHANNEL_TYPE_SET.has(type)) {
    return { valid: false, error: `不支持的通知渠道类型: ${channel.type || '(empty)'}` };
  }
  const cfg = channel.config && typeof channel.config === 'object' ? channel.config : {};

  switch (type) {
    case 'telegram': {
      const botToken = String(cfg.bot_token || '').trim();
      const chatId = String(cfg.chat_id || '').trim();
      if (!botToken) return { valid: false, error: 'Telegram 缺少 bot_token' };
      if (HAS_CONTROL_OR_WHITESPACE_RE.test(botToken)) {
        return { valid: false, error: 'Telegram bot_token 不能包含空白或控制字符' };
      }
      if (!chatId) return { valid: false, error: 'Telegram 缺少 chat_id' };
      if (HAS_CONTROL_OR_WHITESPACE_RE.test(chatId)) {
        return { valid: false, error: 'Telegram chat_id 不能包含空白或控制字符' };
      }
      return { valid: true };
    }

    case 'feishu': {
      const parsed = parseHttpUrl(cfg.webhook_url);
      if (!parsed) return { valid: false, error: '飞书 webhook_url 无效' };
      if (!isFeishuHostname(parsed.hostname)) {
        return { valid: false, error: '飞书 webhook_url 域名须为 open.feishu.cn 或飞书/Lark 官方域名' };
      }
      return { valid: true };
    }

    case 'dingtalk': {
      const parsed = parseHttpUrl(cfg.webhook_url);
      if (!parsed) return { valid: false, error: '钉钉 webhook_url 无效' };
      if (!isDingTalkHostname(parsed.hostname)) {
        return { valid: false, error: '钉钉 webhook_url 域名须为 oapi.dingtalk.com 或 api.dingtalk.com' };
      }
      return { valid: true };
    }

    case 'wecom': {
      const parsed = parseHttpUrl(cfg.webhook_url);
      if (!parsed) return { valid: false, error: '企业微信 webhook_url 无效' };
      if (!isWeComHostname(parsed.hostname)) {
        return { valid: false, error: '企业微信 webhook_url 域名须为 qyapi.weixin.qq.com' };
      }
      return { valid: true };
    }

    case 'bark': {
      const url = normalizeBarkUrl(cfg.url);
      const parsed = parseHttpUrl(url);
      if (!parsed || !parsed.pathname || parsed.pathname === '/') {
        return { valid: false, error: 'Bark 推送地址无效（需提供完整 URL 或有效 Key）' };
      }
      return { valid: true };
    }

    case 'smtp': {
      const host = String(cfg.host || '').trim();
      if (!host) return { valid: false, error: 'SMTP 缺少主机地址 (host)' };
      const secureParam = String(cfg.secure || 'auto').trim().toLowerCase();
      if (!SMTP_ALLOWED_SECURE.includes(secureParam)) {
        return { valid: false, error: 'SMTP 加密方式仅支持 auto、tls 或 starttls' };
      }
      const port = Number(cfg.port);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        return { valid: false, error: 'SMTP 端口无效' };
      }
      if (port === 25) {
        return { valid: false, error: 'Cloudflare Workers 不支持 25 端口，请使用 465(implicit TLS) 或 587(STARTTLS)' };
      }
      if (secureParam === 'auto' && port !== 465 && port !== 587) {
        return { valid: false, error: '非 465/587 端口必须显式指定加密方式 (tls 或 starttls)' };
      }
      const user = String(cfg.user || '').trim();
      const pass = String(cfg.pass || '');
      if (!user) return { valid: false, error: 'SMTP 缺少用户名 (user)' };
      if (!pass) return { valid: false, error: 'SMTP 缺少密码 (pass)' };
      const from = normalizeSmtpAddress(cfg.from || user);
      if (!SMTP_EMAIL_PATTERN.test(from)) {
        return { valid: false, error: 'SMTP 发件人地址 (from) 无效' };
      }
      const toList = String(cfg.to || '').split(',').map(normalizeSmtpAddress).filter(Boolean);
      if (toList.length === 0) return { valid: false, error: 'SMTP 缺少收件人 (to)' };
      if (toList.some(addr => !SMTP_EMAIL_PATTERN.test(addr))) {
        return { valid: false, error: 'SMTP 收件人地址 (to) 无效' };
      }
      return { valid: true };
    }

    case 'serverchan': {
      const sendKey = stripPrefixInsensitive(cfg.send_key || '', 'server:');
      if (!sendKey) return { valid: false, error: 'Server酱缺少 send_key' };
      try {
        const resolved = resolveServerChanTarget(sendKey, { allowCustomUrl: true });
        if (!resolved) {
          return { valid: false, error: 'Server酱 send_key 或推送地址无效' };
        }
      } catch (e) {
        return {
          valid: false,
          error: `Server酱通知配置错误: ${sanitizeServerChanErrorMessage(e?.message || '格式无效', [sendKey])}`
        };
      }
      return { valid: true };
    }

    case 'wxpusher': {
      const spt = normalizeWxPusherSpt(cfg.spt || '');
      if (!spt || !WXPUSHER_SPT_PATTERN.test(spt)) {
        return { valid: false, error: 'WxPusher spt 无效（须以 SPT_ 开头或为完整官方推送 URL）' };
      }
      return { valid: true };
    }

    case 'gotify': {
      const normalized = normalizeGotifyConfig(cfg);
      const parsed = parseHttpUrl(normalized.server_url);
      if (!parsed) return { valid: false, error: 'Gotify server_url 无效' };
      if (!normalized.app_token) return { valid: false, error: 'Gotify 缺少 app_token' };
      if (HAS_CONTROL_OR_WHITESPACE_RE.test(normalized.app_token)) {
        return { valid: false, error: 'Gotify app_token 不能包含空白或控制字符' };
      }
      return { valid: true };
    }

    case 'onebot': {
      const normalized = normalizeOneBotConfig(cfg);
      const parsed = parseHttpUrl(normalized.api_url);
      if (!parsed) return { valid: false, error: 'OneBot api_url 无效' };
      if (normalized.target_type !== 'private' && normalized.target_type !== 'group') {
        return { valid: false, error: 'OneBot target_type 仅支持 private 或 group' };
      }
      if (!normalized.target_id) {
        return { valid: false, error: 'OneBot 缺少 target_id（私聊 QQ 号或群号）' };
      }
      if (HAS_CONTROL_OR_WHITESPACE_RE.test(normalized.target_id)) {
        return { valid: false, error: 'OneBot target_id 不能包含空白或控制字符' };
      }
      return { valid: true };
    }

    case 'webhook': {
      const rawUrl = String(cfg.url || '').trim();
      if (!rawUrl) return { valid: false, error: 'Webhook 缺少 url' };
      const testUrl = rawUrl.replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, 'placeholder');
      const parsed = parseHttpUrl(testUrl);
      if (!parsed) return { valid: false, error: 'Webhook url 无效（须为 http:// 或 https:// 地址）' };
      const rawHeaders = String(cfg.headers || '').trim();
      if (rawHeaders.startsWith('{')) {
        try {
          const parsedHeaders = JSON.parse(rawHeaders.replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, 'placeholder'));
          if (!parsedHeaders || typeof parsedHeaders !== 'object' || Array.isArray(parsedHeaders)) {
            return { valid: false, error: 'Webhook headers JSON 必须为键值对象' };
          }
        } catch (_) {
          return { valid: false, error: 'Webhook headers JSON 格式无效' };
        }
      }
      return { valid: true };
    }

    default:
      return { valid: false, error: `不支持的通知渠道类型: ${type}` };
  }
}

// 判断渠道是否至少填入了主目标字段（用于区分“空白占位渠道”与“填了内容但格式异常需报具体错误的渠道”）
export function hasChannelPrimaryTarget(channel) {
  if (!channel || typeof channel !== 'object') return false;
  const cfg = channel.config && typeof channel.config === 'object' ? channel.config : {};
  switch (channel.type) {
    case 'telegram':
      return Boolean(String(cfg.bot_token || '').trim());
    case 'feishu':
    case 'dingtalk':
    case 'wecom':
      return Boolean(String(cfg.webhook_url || '').trim());
    case 'bark':
      return Boolean(String(cfg.url || '').trim());
    case 'smtp':
      return Boolean(String(cfg.host || '').trim() || String(cfg.user || '').trim() || String(cfg.to || '').trim());
    case 'serverchan':
      return Boolean(String(cfg.send_key || '').trim());
    case 'wxpusher':
      return Boolean(String(cfg.spt || '').trim());
    case 'gotify':
      return Boolean(String(cfg.server_url || '').trim() || String(cfg.app_token || '').trim());
    case 'onebot':
      return Boolean(String(cfg.api_url || '').trim());
    case 'webhook':
      return Boolean(String(cfg.url || '').trim());
    default:
      return false;
  }
}

// ============================================================================
// 老 D1 凭据精准识别与向后兼容合成
// ============================================================================

export function detectLegacyBuiltinChannel(rawToken, rawChatId = '') {
  const token = String(rawToken ?? '').trim();
  const chatId = String(rawChatId ?? '').trim();
  if (!token) return null;

  if (isSmtpNotificationTarget(token)) {
    let config;
    try {
      config = parseSmtpUri(token);
    } catch (_) {
      config = { host: '', port: 587, secure: 'auto', user: '', pass: '', from: '', to: '' };
    }
    return {
      id: 'legacy_smtp',
      type: 'smtp',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.smtp,
      config
    };
  }

  if (/^onebot:/i.test(token)) {
    return {
      id: 'legacy_onebot',
      type: 'onebot',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.onebot,
      config: normalizeOneBotConfig({
        api_url: token,
        access_token: '',
        target_type: '',
        target_id: chatId
      })
    };
  }

  if (token.includes('open.feishu.cn') || (() => {
    const u = parseHttpUrl(token);
    return u ? isFeishuHostname(u.hostname) : false;
  })()) {
    return {
      id: 'legacy_feishu',
      type: 'feishu',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.feishu,
      config: { webhook_url: token }
    };
  }

  if (token.includes('oapi.dingtalk.com') || token.includes('api.dingtalk.com')) {
    return {
      id: 'legacy_dingtalk',
      type: 'dingtalk',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.dingtalk,
      config: { webhook_url: token }
    };
  }

  if (token.includes('https://api.day.app/') || /^bark:/i.test(token)) {
    return {
      id: 'legacy_bark',
      type: 'bark',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.bark,
      config: { url: normalizeBarkUrl(token) }
    };
  }

  if (token.includes('qyapi.weixin.qq.com')) {
    return {
      id: 'legacy_wecom',
      type: 'wecom',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.wecom,
      config: { webhook_url: token }
    };
  }

  if (isServerChanNotificationTarget(token)) {
    return {
      id: 'legacy_serverchan',
      type: 'serverchan',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.serverchan,
      config: { send_key: stripPrefixInsensitive(token, 'server:') }
    };
  }

  if (token.includes('wxpusher.zjiecode.com/api/send/message/SPT_')) {
    return {
      id: 'legacy_wxpusher',
      type: 'wxpusher',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.wxpusher,
      config: { spt: normalizeWxPusherSpt(token) }
    };
  }

  if (token.includes('/message?token=')) {
    return {
      id: 'legacy_gotify',
      type: 'gotify',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.gotify,
      config: normalizeGotifyConfig({ server_url: token, app_token: '' })
    };
  }

  return {
    id: 'legacy_telegram',
    type: 'telegram',
    name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.telegram,
    config: {
      bot_token: token,
      chat_id: chatId
    }
  };
}

export function hasExplicitNotificationChannels(settings = {}) {
  const raw = settings?.notification_channels;
  if (Array.isArray(raw)) return true;
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed);
    } catch (_) {
      return false;
    }
  }
  return false;
}

export function resolveNotificationChannels(settings = {}) {
  if (!settings || typeof settings !== 'object') return [];

  const raw = settings.notification_channels;
  if (Array.isArray(raw)) {
    return deduplicateChannelIds(
      raw.slice(0, NOTIFICATION_CHANNELS_MAX)
        .map((ch, idx) => normalizeNotificationChannel(ch, idx))
        .filter(Boolean)
    );
  }

  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return deduplicateChannelIds(
          parsed.slice(0, NOTIFICATION_CHANNELS_MAX)
            .map((ch, idx) => normalizeNotificationChannel(ch, idx))
            .filter(Boolean)
        );
      }
    } catch (_) {
      // 非法 JSON 回退至旧字段合成，避免单次损坏数据阻断告警
    }
  }

  // 老 D1 站点零中断向后兼容合成（防升级后意外向旧弃用通道群发）
  const webhookEnabled = normalizeBool(settings.notification_webhook_enabled, false);
  const rawToken = String(settings.tg_bot_token ?? '').trim();
  const rawChatId = String(settings.tg_chat_id ?? '').trim();
  const rawWebhookUrl = String(settings.notification_webhook_url ?? '').trim();

  const channels = [];
  const builtin = detectLegacyBuiltinChannel(rawToken, rawChatId);
  if (builtin) {
    channels.push({
      ...builtin,
      enabled: !webhookEnabled
    });
  }

  if (rawWebhookUrl) {
    channels.push({
      id: 'legacy_webhook',
      type: 'webhook',
      name: NOTIFICATION_CHANNEL_DEFAULT_NAMES.webhook,
      enabled: webhookEnabled,
      config: normalizeChannelConfig('webhook', {
        url: rawWebhookUrl,
        method: settings.notification_webhook_method,
        format: settings.notification_webhook_format,
        headers: settings.notification_webhook_headers,
        body: settings.notification_webhook_body
      })
    });
  }

  return channels;
}

export function hasNotificationTarget(settings = {}) {
  const channels = resolveNotificationChannels(settings);
  return channels.some(ch => ch.enabled && validateNotificationChannel(ch).valid);
}

// ============================================================================
// 脱敏掩码与 D1 原值回填（防掩码覆盖原密钥）
// ============================================================================

export function maskNotificationChannel(channel) {
  if (!channel || typeof channel !== 'object') return channel;
  const secretFields = NOTIFICATION_CHANNEL_SECRET_FIELDS[channel.type] || [];
  const config = { ...(channel.config || {}) };
  for (const key of secretFields) {
    const val = config[key];
    if (val !== undefined && val !== null && String(val).trim().length > 0) {
      config[key] = maskSecretPreview(String(val));
    }
  }
  return {
    ...channel,
    config
  };
}

export function maskNotificationChannels(channels = []) {
  return (Array.isArray(channels) ? channels : []).map(maskNotificationChannel);
}

export function backfillSingleChannelSecrets(rawChannel, existingById) {
  if (!rawChannel || typeof rawChannel !== 'object' || Array.isArray(rawChannel)) {
    return { ok: false, error: '通知渠道对象格式无效' };
  }
  const type = String(rawChannel.type || '').trim().toLowerCase();
  if (!NOTIFICATION_CHANNEL_TYPE_SET.has(type)) {
    return { ok: false, error: `不支持的通知渠道类型: ${rawChannel.type || '(empty)'}` };
  }

  const secretFields = NOTIFICATION_CHANNEL_SECRET_FIELDS[type] || [];
  const rawConfig = rawChannel.config && typeof rawChannel.config === 'object' && !Array.isArray(rawChannel.config)
    ? { ...rawChannel.config }
    : {};

  const id = String(rawChannel.id || '').trim();
  const existing = id ? existingById.get(id) : null;
  const matchedExisting = existing && existing.type === type ? existing : null;

  for (const key of secretFields) {
    const val = rawConfig[key];
    if (typeof val === 'string' && isSecretMaskSentinel(val)) {
      const savedVal = matchedExisting?.config?.[key];
      if (savedVal !== undefined && savedVal !== null && String(savedVal).trim().length > 0) {
        rawConfig[key] = savedVal;
      } else {
        return {
          ok: false,
          error: `渠道「${rawChannel.name || NOTIFICATION_CHANNEL_DEFAULT_NAMES[type] || type}」的敏感字段 ${key} 不能为未配置的掩码占位值`
        };
      }
    }
  }

  return {
    ok: true,
    channel: {
      ...rawChannel,
      type,
      config: rawConfig
    }
  };
}

/**
 * 写入（save_settings / PATCH /api/v1/settings）与草稿测试前的完整预处理管道：
 * 1. 解析输入（支持 JS 数组、JSON 数组字符串、空字符串 ''）
 * 2. 上限检查（最多 20 条）
 * 3. 按 id 回填 '***configured***' 敏感子字段（从 D1 现有已解析渠道中查找）
 * 4. 归一化每个渠道（剥离前缀、拆分 Gotify/OneBot token、剥离 OneBot group: 前缀）
 * 5. 对每条已启用渠道执行 Layer 1 合法性校验
 */
export function prepareNotificationChannelsForSave(rawInput, existingSettings = {}, { validateEnabledOnly = true } = {}) {
  if (rawInput === undefined) {
    return { ok: true, provided: false };
  }
  if (rawInput === '' || rawInput === null) {
    return { ok: true, provided: true, storageValue: '', channels: [] };
  }

  let list;
  if (Array.isArray(rawInput)) {
    list = rawInput;
  } else if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: true, provided: true, storageValue: '', channels: [] };
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { ok: false, error: 'notification_channels 必须为 JSON 数组' };
      }
      list = parsed;
    } catch (_) {
      return { ok: false, error: 'notification_channels 不是合法的 JSON 字符串' };
    }
  } else {
    return { ok: false, error: 'notification_channels 必须为数组或 JSON 数组字符串' };
  }

  if (list.length > NOTIFICATION_CHANNELS_MAX) {
    return { ok: false, error: `通知渠道最多支持 ${NOTIFICATION_CHANNELS_MAX} 条` };
  }

  const existingChannels = resolveNotificationChannels(existingSettings);
  const existingById = new Map(existingChannels.map(ch => [ch.id, ch]));

  const normalized = [];
  for (let i = 0; i < list.length; i += 1) {
    const backfilled = backfillSingleChannelSecrets(list[i], existingById);
    if (!backfilled.ok) {
      return { ok: false, error: backfilled.error };
    }
    const ch = normalizeNotificationChannel(backfilled.channel, i);
    if (!ch) {
      return { ok: false, error: `第 ${i + 1} 条通知渠道格式无效` };
    }
    normalized.push(ch);
  }

  const deduplicated = deduplicateChannelIds(normalized);

  for (let i = 0; i < deduplicated.length; i += 1) {
    const ch = deduplicated[i];
    if (validateEnabledOnly && !ch.enabled) continue;
    const check = validateNotificationChannel(ch);
    if (!check.valid) {
      return {
        ok: false,
        error: `渠道「${ch.name}」配置无效: ${check.error}`
      };
    }
  }

  return {
    ok: true,
    provided: true,
    channels: deduplicated,
    storageValue: JSON.stringify(deduplicated)
  };
}

export function normalizeStoredNotificationChannelsValue(value) {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value)) {
    const normalized = deduplicateChannelIds(
      value.slice(0, NOTIFICATION_CHANNELS_MAX)
        .map((ch, idx) => normalizeNotificationChannel(ch, idx))
        .filter(Boolean)
    );
    return JSON.stringify(normalized);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const normalized = deduplicateChannelIds(
          parsed.slice(0, NOTIFICATION_CHANNELS_MAX)
            .map((ch, idx) => normalizeNotificationChannel(ch, idx))
            .filter(Boolean)
        );
        return JSON.stringify(normalized);
      }
    } catch (_) {}
  }
  return '';
}
