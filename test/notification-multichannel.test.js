import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Miniflare } from 'miniflare';

import worker from '../src/index.js';
import { handleAdminAPI } from '../src/handlers/admin.js';
import { generateToken } from '../src/middleware/auth.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { hashPassword } from '../src/utils/common.js';
import { createApiToken, clearHarnessCaches } from '../src/services/harnessStorage.js';
import {
  IMPORTABLE_SITE_FIELDS,
  SETTINGS_EXCLUDED_FIELDS,
  SITE_FIELDS,
  clearSiteSettingsCache,
  loadSiteSettings,
  saveSiteOptions
} from '../src/utils/settings.js';
import {
  buildSmtpUri,
  hasNotificationTarget,
  parseSmtpUri,
  resolveNotificationChannels,
  sendNotification,
  sendNotificationDetailed
} from '../src/services/notification.js';
import {
  NOTIFICATION_CHANNELS_MAX,
  NOTIFICATION_SECRET_MASK,
  maskNotificationChannels,
  prepareNotificationChannelsForSave,
  validateNotificationChannel
} from '../src/shared/notificationChannels.js';

const miniflare = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: {
    NOTIFY_DB: 'notification-multichannel-test-db'
  }
});

const db = await miniflare.getD1Database('NOTIFY_DB');

after(async () => {
  await miniflare.dispose();
});

const JWT_SECRET = 'm'.repeat(40);
const FAST_RETRY_OPTS = { timeoutMs: 3000, sleep: async () => {} };

async function resetDb(siteOptions = {}) {
  clearAllCaches(db);
  clearHarnessCaches(db);
  clearSiteSettingsCache();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await db.prepare('DELETE FROM settings').run();
  const pwdHash = await hashPassword('AdminPass123!');
  await saveSiteOptions(db, {
    username: 'admin',
    password: pwdHash,
    jwt_secret: JWT_SECRET,
    is_public: 'true',
    ...siteOptions
  });
}

function makeEnv() {
  return {
    API_SECRET: 'demo_probe_secret_placeholder',
    DB: db
  };
}

async function adminPost(env, body) {
  const sys = await loadSiteSettings(env.DB);
  const token = await generateToken(env, sys);
  const res = await handleAdminAPI(new Request('https://panel.example.com/admin/api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body)
  }), env, sys, () => loadSiteSettings(env.DB), { waitUntil() {} });
  return { status: res.status, json: await res.json() };
}

async function apiV1(env, token, method, path, body = undefined) {
  const res = await worker.fetch(new Request(`https://panel.example.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }), env, { waitUntil() {} });
  return { status: res.status, json: await res.json() };
}

async function mcpPost(env, token, payload) {
  const res = await worker.fetch(new Request('https://panel.example.com/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
  return { status: res.status, json: await res.json() };
}

// ============================================================================
// 1. 11 种显式通知渠道解析、校验与投递（含 OneBot group: 前缀修复）
// ============================================================================

test('all 11 channel types normalize, validate, and deliver properly', async () => {
  const fetchCalls = [];
  const smtpCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({
      url: String(url),
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body
    });
    return new Response('{"ok":true}', { status: 200 });
  };

  try {
    const channels = [
      {
        id: 'ch_tg',
        type: 'telegram',
        name: 'TG Main',
        enabled: true,
        config: { bot_token: '123456:demo_tg_token', chat_id: '-100999' }
      },
      {
        id: 'ch_fs',
        type: 'feishu',
        name: 'Feishu Ops',
        enabled: true,
        config: { webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo_fs' }
      },
      {
        id: 'ch_dt',
        type: 'dingtalk',
        name: 'DingTalk Ops',
        enabled: true,
        config: { webhook_url: 'https://oapi.dingtalk.com/robot/send?access_token=demo_dt' }
      },
      {
        id: 'ch_wc',
        type: 'wecom',
        name: 'WeCom Ops',
        enabled: true,
        config: { webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo_wc' }
      },
      {
        id: 'ch_bark',
        type: 'bark',
        name: 'Bark iOS',
        enabled: true,
        // 纯 Key 自动拼官方 https://api.day.app/<key>
        config: { url: 'bark:demo_bark_key_01' }
      },
      {
        id: 'ch_smtp',
        type: 'smtp',
        name: 'SMTP Ops',
        enabled: true,
        config: {
          host: 'smtp.example.com',
          port: 465,
          secure: 'tls',
          user: 'alerts@example.com',
          pass: 'demo_smtp_pass',
          from: 'alerts@example.com',
          to: 'ops1@example.com, ops2@example.com'
        }
      },
      {
        id: 'ch_sc',
        type: 'serverchan',
        name: 'ServerChan Max',
        enabled: true,
        config: { send_key: 'server:scx-12345-DemoKeyToken' }
      },
      {
        id: 'ch_wx',
        type: 'wxpusher',
        name: 'WxPusher Ops',
        enabled: true,
        config: { spt: 'https://wxpusher.zjiecode.com/api/send/message/SPT_demo_wx_token' }
      },
      {
        id: 'ch_gotify',
        type: 'gotify',
        name: 'Gotify Ops',
        enabled: true,
        // 完整 URL 自动拆分 server_url + app_token
        config: { server_url: 'https://gotify.example.com/message?token=demo_gotify_tok', app_token: '' }
      },
      {
        id: 'ch_onebot',
        type: 'onebot',
        name: 'OneBot Group',
        enabled: true,
        // 自动剥离 group: 前缀并拼 send_group_msg
        config: {
          api_url: 'onebot:http://192.0.2.10:3000',
          access_token: 'demo_ob_tok',
          target_type: 'private',
          target_id: 'group:888999'
        }
      },
      {
        id: 'ch_wh',
        type: 'webhook',
        name: 'Custom Hook',
        enabled: true,
        config: {
          url: 'https://hooks.example.com/notify?ev={{event}}',
          method: 'POST',
          format: 'json',
          headers: '{"X-Auth":"demo_wh_secret"}',
          body: '{"event":"{{event}}","msg":"{{message}}"}'
        }
      }
    ];

    const detailed = await sendNotificationDetailed(
      { notification_channels: JSON.stringify(channels) },
      { event: '节点告警', emoji: '❌', message: 'node-alpha 离线', clients: ['node-alpha'], count: 1 },
      {},
      {
        fetchRetryOptions: FAST_RETRY_OPTS,
        smtpSendMail: async (cfg, msg) => {
          smtpCalls.push({ cfg, msg });
        }
      }
    );

    assert.equal(detailed.ok, true);
    assert.equal(detailed.total, 11);
    assert.equal(detailed.succeeded, 11);
    assert.equal(detailed.failed, 0);
    assert.equal(fetchCalls.length, 10);
    assert.equal(smtpCalls.length, 1);

    // 验证 Telegram
    const tgReq = fetchCalls.find(c => c.url === 'https://api.telegram.org/bot123456:demo_tg_token/sendMessage');
    assert.ok(tgReq);
    assert.equal(JSON.parse(tgReq.body).chat_id, '-100999');

    // 验证 Feishu / DingTalk / WeCom
    assert.ok(fetchCalls.some(c => c.url.includes('open.feishu.cn/open-apis/bot/v2/hook/demo_fs')));
    assert.ok(fetchCalls.some(c => c.url.includes('oapi.dingtalk.com/robot/send?access_token=demo_dt')));
    assert.ok(fetchCalls.some(c => c.url.includes('qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo_wc')));

    // 验证 Bark（自动剥离 bark: 并拼接官方域名）
    const barkReq = fetchCalls.find(c => c.url === 'https://api.day.app/demo_bark_key_01');
    assert.ok(barkReq);
    assert.equal(JSON.parse(barkReq.body).group, 'CFSMX');

    // 验证 SMTP（底层参数与收件人数组）
    assert.equal(smtpCalls[0].cfg.host, 'smtp.example.com');
    assert.equal(smtpCalls[0].cfg.port, 465);
    assert.equal(smtpCalls[0].cfg.secureTransport, 'tls');
    assert.deepEqual(smtpCalls[0].cfg.to, ['ops1@example.com', 'ops2@example.com']);

    // 验证 ServerChan（自动剥离 server: 并路由到 Max 节点）
    assert.ok(fetchCalls.some(c => c.url === 'https://12345.max.ft07.com/scx-12345-DemoKeyToken.send'));

    // 验证 WxPusher（从 URL 提取 SPT_）
    const wxReq = fetchCalls.find(c => c.url === 'https://wxpusher.zjiecode.com/api/send/message/simple-push');
    assert.ok(wxReq);
    assert.equal(JSON.parse(wxReq.body).spt, 'SPT_demo_wx_token');

    // 验证 Gotify（自动拆分并重新组装 /message?token=...）
    const gotifyReq = fetchCalls.find(c => c.url === 'https://gotify.example.com/message?token=demo_gotify_tok');
    assert.ok(gotifyReq);
    assert.equal(JSON.parse(gotifyReq.body).priority, 5);

    // 验证 OneBot（修复历史 group: 前缀 Bug：发送 group_id: '888999' 且走 /send_group_msg）
    const obReq = fetchCalls.find(c => c.url === 'http://192.0.2.10:3000/send_group_msg?access_token=demo_ob_tok');
    assert.ok(obReq);
    assert.equal(obReq.headers.Authorization, 'Bearer demo_ob_tok');
    const obBody = JSON.parse(obReq.body);
    assert.equal(obBody.group_id, '888999');
    assert.equal(obBody.user_id, undefined);

    // 验证 Webhook（URL、Header、Body 模板渲染）
    const whReq = fetchCalls.find(c => c.url.startsWith('https://hooks.example.com/notify?ev='));
    assert.ok(whReq);
    assert.equal(whReq.headers['X-Auth'], 'demo_wh_secret');
    assert.equal(JSON.parse(whReq.body).msg, 'node-alpha 离线');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SMTP hard validation rejects port 25 and non-465/587 auto TLS; URI round-trip works', () => {
  assert.equal(
    validateNotificationChannel({
      type: 'smtp',
      config: { host: 'smtp.example.com', port: 25, secure: 'starttls', user: 'a@example.com', pass: 'p', from: 'a@example.com', to: 'b@example.com' }
    }).valid,
    false
  );
  assert.equal(
    validateNotificationChannel({
      type: 'smtp',
      config: { host: 'smtp.example.com', port: 2525, secure: 'auto', user: 'a@example.com', pass: 'p', from: 'a@example.com', to: 'b@example.com' }
    }).valid,
    false
  );
  assert.equal(
    validateNotificationChannel({
      type: 'smtp',
      config: { host: 'smtp.example.com', port: 2525, secure: 'starttls', user: 'a@example.com', pass: 'p', from: 'a@example.com', to: 'b@example.com' }
    }).valid,
    true
  );

  const uri = buildSmtpUri({
    host: 'smtp.example.com',
    port: 587,
    secure: 'starttls',
    user: 'ops+1@example.com',
    pass: 'p@ss:word/1',
    from: 'noreply@example.com',
    to: 'a@example.com,b@example.com'
  });
  const parsed = parseSmtpUri(uri);
  assert.equal(parsed.host, 'smtp.example.com');
  assert.equal(parsed.port, 587);
  assert.equal(parsed.secure, 'starttls');
  assert.equal(parsed.user, 'ops+1@example.com');
  assert.equal(parsed.pass, 'p@ss:word/1');
  assert.equal(parsed.from, 'noreply@example.com');
  assert.equal(parsed.to, 'a@example.com,b@example.com');
});

test('legacy OneBot group: prefix bug is fixed end-to-end', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers || {}, body: JSON.parse(options.body) });
    return new Response('{"status":"ok"}', { status: 200 });
  };

  try {
    const legacySettings = {
      tg_bot_token: 'onebot:http://192.0.2.20:3000/send_group_msg?access_token=legacy_ob_secret',
      tg_chat_id: 'group:654321'
    };
    const resolved = resolveNotificationChannels(legacySettings);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].type, 'onebot');
    assert.equal(resolved[0].config.target_type, 'group');
    assert.equal(resolved[0].config.target_id, '654321');
    assert.equal(resolved[0].config.access_token, 'legacy_ob_secret');
    assert.equal(resolved[0].config.api_url, 'http://192.0.2.20:3000/send_group_msg');

    const err = await sendNotification(legacySettings, 'hello group');
    assert.equal(err, undefined);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.group_id, '654321');
    assert.equal(calls[0].headers.Authorization, 'Bearer legacy_ob_secret');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ============================================================================
// 2. Promise.allSettled 并发投递与单通道失败隔离
// ============================================================================

test('Promise.allSettled isolates failing channels and still delivers to healthy ones concurrently', async () => {
  const originalFetch = globalThis.fetch;
  const hitUrls = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    hitUrls.push(s);
    if (s.includes('open.feishu.cn')) {
      return new Response('boom', { status: 400 });
    }
    return new Response('{"ok":true}', { status: 200 });
  };

  try {
    const settings = {
      notification_channels: JSON.stringify([
        { id: 'ch_1', type: 'telegram', name: 'TG Alert', enabled: true, config: { bot_token: '111:demo', chat_id: '42' } },
        { id: 'ch_2', type: 'feishu', name: 'Feishu Broken', enabled: true, config: { webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/bad' } },
        { id: 'ch_3', type: 'bark', name: 'Bark OK', enabled: true, config: { url: 'https://api.day.app/demo_bark_ok' } },
        { id: 'ch_4', type: 'wecom', name: 'WeCom Disabled', enabled: false, config: { webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=skip' } }
      ])
    };

    const detailed = await sendNotificationDetailed(settings, 'cpu high', {}, { fetchRetryOptions: FAST_RETRY_OPTS });
    assert.equal(detailed.ok, false);
    assert.equal(detailed.total, 3);
    assert.equal(detailed.succeeded, 2);
    assert.equal(detailed.failed, 1);
    assert.equal(hitUrls.length, 3);
    assert.equal(hitUrls.some(u => u.includes('qyapi.weixin.qq.com')), false, 'disabled channel must not be called');

    const r1 = detailed.results.find(r => r.id === 'ch_1');
    const r2 = detailed.results.find(r => r.id === 'ch_2');
    const r3 = detailed.results.find(r => r.id === 'ch_3');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false);
    assert.match(r2.error, /HTTP 400/);
    assert.equal(r3.ok, true);

    // sendNotification() 保持向后兼容：部分失败返回清晰的逐渠道汇总文本
    const errText = await sendNotification(settings, 'cpu high', {}, { fetchRetryOptions: FAST_RETRY_OPTS });
    assert.equal(typeof errText, 'string');
    assert.match(errText, /Feishu Broken/);
    assert.match(errText, /HTTP 400/);

    // 0 个启用渠道返回明确提示
    const emptyRes = await sendNotificationDetailed({ notification_channels: '[]' }, 'hello');
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.total, 0);
    assert.match(emptyRes.error, /未配置启用的通知渠道/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ============================================================================
// 3. 老 D1 零中断向后兼容与防升级后意外向旧弃用通道群发
// ============================================================================

test('legacy D1 synthesis prevents accidental broadcast to deprecated residual channels', () => {
  // 场景 A：旧站点启用了自定义 Webhook，但库里仍残留早期 tg_bot_token
  const webhookActive = resolveNotificationChannels({
    tg_bot_token: '123456:legacy_tg_token',
    tg_chat_id: '777',
    notification_webhook_enabled: 'true',
    notification_webhook_url: 'https://hooks.example.com/alert',
    notification_webhook_method: 'POST',
    notification_webhook_format: 'json'
  });
  assert.equal(webhookActive.length, 2);
  const tgA = webhookActive.find(c => c.type === 'telegram');
  const whA = webhookActive.find(c => c.type === 'webhook');
  assert.equal(whA.enabled, true, 'active legacy webhook must stay enabled');
  assert.equal(tgA.enabled, false, 'residual legacy tg_bot_token must be disabled to prevent accidental broadcast');
  assert.equal(hasNotificationTarget({
    tg_bot_token: '123456:legacy_tg_token',
    tg_chat_id: '777',
    notification_webhook_enabled: 'true',
    notification_webhook_url: 'https://hooks.example.com/alert'
  }), true);

  // 场景 B：旧站点未启用自定义 Webhook，但库里残留旧 webhook_url
  const builtinActive = resolveNotificationChannels({
    tg_bot_token: 'smtp://ops@example.com:demo_pass@smtp.example.com:465?to=admin@example.com&secure=tls',
    notification_webhook_enabled: 'false',
    notification_webhook_url: 'https://hooks.example.com/old'
  });
  assert.equal(builtinActive.length, 2);
  const smtpB = builtinActive.find(c => c.type === 'smtp');
  const whB = builtinActive.find(c => c.type === 'webhook');
  assert.equal(smtpB.enabled, true);
  assert.equal(smtpB.config.host, 'smtp.example.com');
  assert.equal(smtpB.config.port, 465);
  assert.equal(smtpB.config.secure, 'tls');
  assert.equal(whB.enabled, false);

  // 场景 C：新 UI 显式保存空数组 '[]' 后不再回退老字段
  const cleared = resolveNotificationChannels({
    notification_channels: '[]',
    tg_bot_token: '123456:legacy_tg_token',
    tg_chat_id: '777',
    notification_webhook_enabled: 'true',
    notification_webhook_url: 'https://hooks.example.com/alert'
  });
  assert.deepEqual(cleared, []);
  assert.equal(hasNotificationTarget({
    notification_channels: '[]',
    tg_bot_token: '123456:legacy_tg_token',
    tg_chat_id: '777'
  }), false);
});

// ============================================================================
// 4. 脱敏掩码、按 id 回填防覆盖、/api/config 零泄露、便携备份排除密钥
// ============================================================================

test('REST/MCP masking, save_settings/PATCH backfill, /api/config zero-leak, and portable backup exclusion', async () => {
  await resetDb({
    tg_bot_token: '999999:LEGACY_SECRET_TOKEN',
    tg_chat_id: '-1008888'
  });
  const env = makeEnv();
  const { token: fullToken } = await createApiToken(db, { name: 'Notify Full', scope: 'full' });
  const { token: readToken } = await createApiToken(db, { name: 'Notify Read', scope: 'read' });

  // 1. 老站点首次读取 GET /api/v1/settings：自动合成 legacy_telegram 且敏感字段掩码
  const maskedLegacy = await apiV1(env, readToken, 'GET', '/api/v1/settings');
  assert.equal(maskedLegacy.status, 200);
  const legacyChannels = maskedLegacy.json.data.settings.notification_channels;
  assert.equal(Array.isArray(legacyChannels), true);
  assert.equal(legacyChannels.length, 1);
  assert.equal(legacyChannels[0].id, 'legacy_telegram');
  assert.equal(legacyChannels[0].type, 'telegram');
  assert.equal(legacyChannels[0].enabled, true);
  assert.equal(legacyChannels[0].config.bot_token, NOTIFICATION_SECRET_MASK);
  assert.equal(legacyChannels[0].config.chat_id, '-1008888');

  // 2. 通过 PATCH /api/v1/settings 传回掩码 '***configured***' + 新增多种渠道：自动回填原密钥不覆盖
  const patchRes = await apiV1(env, fullToken, 'PATCH', '/api/v1/settings', {
    notification_channels: [
      {
        id: 'legacy_telegram',
        type: 'telegram',
        name: 'Primary TG',
        enabled: true,
        config: { bot_token: NOTIFICATION_SECRET_MASK, chat_id: '-1008888' }
      },
      {
        id: 'ch_smtp_1',
        type: 'smtp',
        name: 'SMTP Ops',
        enabled: true,
        config: {
          host: 'smtp.example.com',
          port: 587,
          secure: 'starttls',
          user: 'sender@example.com',
          pass: 'SMTP_REAL_SECRET',
          from: 'sender@example.com',
          to: 'ops@example.com'
        }
      },
      {
        id: 'ch_wh_1',
        type: 'webhook',
        name: 'Webhook Ops',
        enabled: true,
        config: {
          url: 'https://hooks.example.com/secret-path',
          method: 'POST',
          format: 'json',
          headers: '{"Authorization":"Bearer WH_REAL_SECRET"}',
          body: '{"msg":"{{message}}"}'
        }
      },
      {
        id: 'ch_gotify_1',
        type: 'gotify',
        name: 'Gotify Ops',
        enabled: true,
        config: { server_url: 'https://gotify.example.com/message?token=GOTIFY_REAL_SECRET', app_token: '' }
      },
      {
        id: 'ch_ob_1',
        type: 'onebot',
        name: 'OneBot Ops',
        enabled: true,
        config: {
          api_url: 'http://192.0.2.30:3000/send_group_msg?access_token=OB_REAL_SECRET',
          access_token: '',
          target_type: 'group',
          target_id: 'group:112233'
        }
      }
    ]
  });
  assert.equal(patchRes.status, 200);

  // 验证 REST include_secrets=true 与 admin get_settings 均保留了回填后的真实密钥
  const unmasked = await apiV1(env, fullToken, 'GET', '/api/v1/settings?include_secrets=true');
  assert.equal(unmasked.status, 200);
  const fullChannels = unmasked.json.data.settings.notification_channels;
  assert.equal(fullChannels.find(c => c.id === 'legacy_telegram').config.bot_token, '999999:LEGACY_SECRET_TOKEN');
  assert.equal(fullChannels.find(c => c.id === 'ch_smtp_1').config.pass, 'SMTP_REAL_SECRET');
  assert.equal(fullChannels.find(c => c.id === 'ch_wh_1').config.url, 'https://hooks.example.com/secret-path');
  assert.equal(fullChannels.find(c => c.id === 'ch_wh_1').config.headers, '{"Authorization":"Bearer WH_REAL_SECRET"}');
  assert.equal(fullChannels.find(c => c.id === 'ch_gotify_1').config.server_url, 'https://gotify.example.com');
  assert.equal(fullChannels.find(c => c.id === 'ch_gotify_1').config.app_token, 'GOTIFY_REAL_SECRET');
  assert.equal(fullChannels.find(c => c.id === 'ch_ob_1').config.access_token, 'OB_REAL_SECRET');
  assert.equal(fullChannels.find(c => c.id === 'ch_ob_1').config.target_id, '112233');

  // 验证 MCP cfsmx_get_settings 默认脱敏（保留非敏感展示项，所有敏感字段为 ***configured***）
  const mcpMasked = await mcpPost(env, readToken, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'cfsmx_get_settings', arguments: {} }
  });
  assert.equal(mcpMasked.status, 200);
  const mcpChannels = mcpMasked.json.result.structuredContent.settings.notification_channels;
  const mcpBlob = JSON.stringify(mcpChannels);
  for (const leaked of ['999999:LEGACY_SECRET_TOKEN', 'SMTP_REAL_SECRET', 'hooks.example.com/secret-path', 'WH_REAL_SECRET', 'GOTIFY_REAL_SECRET', 'OB_REAL_SECRET']) {
    assert.equal(mcpBlob.includes(leaked), false, `MCP masked response must not leak ${leaked}`);
  }
  const maskedSmtp = mcpChannels.find(c => c.id === 'ch_smtp_1');
  assert.equal(maskedSmtp.config.host, 'smtp.example.com');
  assert.equal(maskedSmtp.config.port, 587);
  assert.equal(maskedSmtp.config.secure, 'starttls');
  assert.equal(maskedSmtp.config.from, 'sender@example.com');
  assert.equal(maskedSmtp.config.to, 'ops@example.com');
  assert.equal(maskedSmtp.config.pass, NOTIFICATION_SECRET_MASK);
  const maskedWh = mcpChannels.find(c => c.id === 'ch_wh_1');
  assert.equal(maskedWh.config.url, NOTIFICATION_SECRET_MASK);
  assert.equal(maskedWh.config.headers, NOTIFICATION_SECRET_MASK);
  assert.equal(maskedWh.config.method, 'POST');
  assert.equal(maskedWh.config.format, 'json');

  // 验证未知 id 传 '***configured***' 被拒绝（绝不把掩码写入 D1）
  const badMaskRes = await apiV1(env, fullToken, 'PATCH', '/api/v1/settings', {
    notification_channels: [
      { id: 'ch_unknown', type: 'bark', enabled: true, config: { url: NOTIFICATION_SECRET_MASK } }
    ]
  });
  assert.equal(badMaskRes.status, 400);

  // 验证校验拦截：SMTP 端口 25、超过 20 条渠道、非法飞书域名均返回 HTTP 400
  const port25Res = await adminPost(env, {
    action: 'save_settings',
    settings: {
      notification_channels: [
        {
          id: 'ch_bad_smtp',
          type: 'smtp',
          enabled: true,
          config: { host: 'smtp.example.com', port: 25, secure: 'starttls', user: 'a@example.com', pass: 'p', from: 'a@example.com', to: 'b@example.com' }
        }
      ]
    }
  });
  assert.equal(port25Res.status, 400);
  assert.match(port25Res.json.error, /25/);

  const tooMany = Array.from({ length: NOTIFICATION_CHANNELS_MAX + 1 }, (_, i) => ({
    id: `ch_${i}`,
    type: 'bark',
    enabled: false,
    config: { url: `https://api.day.app/key_${i}` }
  }));
  const tooManyRes = await apiV1(env, fullToken, 'PATCH', '/api/v1/settings', {
    notification_channels: tooMany
  });
  assert.equal(tooManyRes.status, 400);

  // 3. 公开 GET /api/config（匿名与登录态）绝对禁止暴露 notification_channels
  const pubCfgRes = await worker.fetch(new Request('https://panel.example.com/api/config'), env, { waitUntil() {} });
  assert.equal(pubCfgRes.status, 200);
  const pubCfg = await pubCfgRes.json();
  assert.equal('notification_channels' in pubCfg, false);
  assert.equal(JSON.stringify(pubCfg).includes('LEGACY_SECRET_TOKEN'), false);

  const sys = await loadSiteSettings(db);
  const jwt = await generateToken(env, sys);
  const authCfgRes = await worker.fetch(new Request('https://panel.example.com/api/config', {
    headers: { Authorization: `Bearer ${jwt}` }
  }), env, { waitUntil() {} });
  const authCfg = await authCfgRes.json();
  assert.equal('notification_channels' in authCfg, false);

  // 4. 便携备份排除 notification_channels（防密钥外泄）
  assert.equal(SITE_FIELDS.includes('notification_channels'), true);
  assert.equal(SETTINGS_EXCLUDED_FIELDS.includes('notification_channels'), true);
  assert.equal(IMPORTABLE_SITE_FIELDS.includes('notification_channels'), false);

  const adminExport = await adminPost(env, { action: 'export_servers' });
  assert.equal(adminExport.status, 200);
  assert.equal('notification_channels' in adminExport.json.settings.site, false);

  const v1Export = await apiV1(env, fullToken, 'GET', '/api/v1/backup/export');
  assert.equal(v1Export.status, 200);
  assert.equal('notification_channels' in v1Export.json.data.settings.site, false);

  // 验证 maskNotificationChannels 覆盖所有 9 个敏感子字段
  const allMasked = maskNotificationChannels([
    { id: '1', type: 'telegram', enabled: true, config: { bot_token: 's1', chat_id: 'c1' } },
    { id: '2', type: 'feishu', enabled: true, config: { webhook_url: 'https://open.feishu.cn/x' } },
    { id: '3', type: 'bark', enabled: true, config: { url: 'https://api.day.app/k' } },
    { id: '4', type: 'smtp', enabled: true, config: { host: 'h', port: 465, secure: 'tls', user: 'u', pass: 'p', from: 'f', to: 't' } },
    { id: '5', type: 'serverchan', enabled: true, config: { send_key: 'SCT123' } },
    { id: '6', type: 'wxpusher', enabled: true, config: { spt: 'SPT_123' } },
    { id: '7', type: 'gotify', enabled: true, config: { server_url: 'https://gotify.example.com', app_token: 't1' } },
    { id: '8', type: 'onebot', enabled: true, config: { api_url: 'http://192.0.2.1:3000', access_token: 'a1', target_type: 'group', target_id: '100' } },
    { id: '9', type: 'webhook', enabled: true, config: { url: 'https://hooks.example.com/a', method: 'POST', format: 'json', headers: 'X-K: V', body: '{}' } }
  ]);
  assert.equal(allMasked[0].config.bot_token, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[1].config.webhook_url, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[2].config.url, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[3].config.pass, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[4].config.send_key, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[5].config.spt, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[6].config.app_token, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[7].config.access_token, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[8].config.url, NOTIFICATION_SECRET_MASK);
  assert.equal(allMasked[8].config.headers, NOTIFICATION_SECRET_MASK);
});

// ============================================================================
// 5. 单通道测试 / 全通道并发测试 / 省略参数回退 D1 / 兼容老请求体（Admin + REST + MCP）
// ============================================================================

test('send_test_notification across /admin/api, REST /api/v1/notifications/test, and MCP', async () => {
  await resetDb({
    notification_channels: JSON.stringify([
      {
        id: 'ch_tg_saved',
        type: 'telegram',
        name: 'Saved TG',
        enabled: true,
        config: { bot_token: '222:SAVED_TG_SECRET', chat_id: '1001' }
      },
      {
        id: 'ch_bark_saved',
        type: 'bark',
        name: 'Saved Bark',
        enabled: true,
        config: { url: 'https://api.day.app/SAVED_BARK_SECRET' }
      },
      {
        id: 'ch_feishu_disabled',
        type: 'feishu',
        name: 'Saved Disabled Feishu',
        enabled: false,
        config: { webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/SAVED_FS_SECRET' }
      }
    ])
  });

  const env = makeEnv();
  const { token: fullToken } = await createApiToken(db, { name: 'Test Notify Full', scope: 'full' });

  const originalFetch = globalThis.fetch;
  const hitUrls = [];
  let failBark = false;
  globalThis.fetch = async (url) => {
    const s = String(url);
    hitUrls.push(s);
    if (failBark && s.includes('SAVED_BARK_SECRET')) {
      return new Response('bark down', { status: 400 });
    }
    return new Response('{"ok":true}', { status: 200 });
  };

  try {
    // 1. /admin/api 省略所有渠道参数：自动回退 D1 并发测试全部已启用渠道（修复原 admin.js:741 缺陷）
    hitUrls.length = 0;
    const allAdminRes = await adminPost(env, { action: 'send_test_notification' });
    assert.equal(allAdminRes.status, 200);
    assert.equal(allAdminRes.json.success, true);
    assert.equal(allAdminRes.json.total, 2);
    assert.equal(allAdminRes.json.succeeded, 2);
    assert.equal(allAdminRes.json.failed, 0);
    assert.equal(allAdminRes.json.results.length, 2);
    assert.equal(hitUrls.length, 2);
    assert.ok(hitUrls.some(u => u.includes('222:SAVED_TG_SECRET')));
    assert.ok(hitUrls.some(u => u.includes('SAVED_BARK_SECRET')));

    // 2. /admin/api 单通道测试（按 channel_id 测试已保存但禁用的渠道）
    hitUrls.length = 0;
    const singleById = await adminPost(env, {
      action: 'send_test_notification',
      channel_id: 'ch_feishu_disabled'
    });
    assert.equal(singleById.status, 200);
    assert.equal(singleById.json.success, true);
    assert.equal(singleById.json.total, 1);
    assert.equal(singleById.json.results[0].id, 'ch_feishu_disabled');
    assert.equal(singleById.json.results[0].ok, true);
    assert.deepEqual(hitUrls, ['https://open.feishu.cn/open-apis/bot/v2/hook/SAVED_FS_SECRET']);

    // 3. /admin/api 单通道草稿测试 + 掩码 '***configured***' 自动回填
    hitUrls.length = 0;
    const singleDraftMasked = await adminPost(env, {
      action: 'send_test_notification',
      channel: {
        id: 'ch_tg_saved',
        type: 'telegram',
        name: 'TG Draft',
        config: { bot_token: NOTIFICATION_SECRET_MASK, chat_id: '2002' }
      }
    });
    assert.equal(singleDraftMasked.status, 200);
    assert.equal(singleDraftMasked.json.success, true);
    assert.equal(hitUrls.length, 1);
    assert.ok(hitUrls[0].includes('222:SAVED_TG_SECRET'));

    // 4. REST POST /api/v1/notifications/test 部分失败回执
    hitUrls.length = 0;
    failBark = true;
    const restPartial = await apiV1(env, fullToken, 'POST', '/api/v1/notifications/test', {});
    assert.equal(restPartial.status, 200);
    assert.equal(restPartial.json.ok, true);
    assert.equal(restPartial.json.data.success, false);
    assert.equal(restPartial.json.data.sent, false);
    assert.equal(restPartial.json.data.total, 2);
    assert.equal(restPartial.json.data.succeeded, 1);
    assert.equal(restPartial.json.data.failed, 1);
    assert.equal(restPartial.json.data.results.find(r => r.id === 'ch_tg_saved').ok, true);
    assert.equal(restPartial.json.data.results.find(r => r.id === 'ch_bark_saved').ok, false);
    failBark = false;

    // 5. MCP cfsmx_send_test_notification 单通道 ID 测试 + 未知 ID 返回错误
    hitUrls.length = 0;
    const mcpSingle = await mcpPost(env, fullToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'cfsmx_send_test_notification',
        arguments: { channel_id: 'ch_bark_saved' }
      }
    });
    assert.equal(mcpSingle.status, 200);
    assert.equal(mcpSingle.json.result.isError, undefined);
    assert.equal(mcpSingle.json.result.structuredContent.success, true);
    assert.equal(mcpSingle.json.result.structuredContent.results.length, 1);
    assert.equal(mcpSingle.json.result.structuredContent.results[0].id, 'ch_bark_saved');

    const mcpMissing = await mcpPost(env, fullToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'cfsmx_send_test_notification',
        arguments: { channel_id: 'ch_nonexistent' }
      }
    });
    assert.equal(mcpMissing.json.result.isError, true);

    // 6. 100% 兼容老请求体（仅传 tg_bot_token + tg_chat_id）
    hitUrls.length = 0;
    const legacyTest = await adminPost(env, {
      action: 'send_test_notification',
      tg_bot_token: '333:LEGACY_TEST_TOKEN',
      tg_chat_id: '3003',
      notification_webhook_enabled: 'false'
    });
    assert.equal(legacyTest.status, 200);
    assert.equal(legacyTest.json.success, true);
    assert.equal(legacyTest.json.results.length, 1);
    assert.equal(legacyTest.json.results[0].type, 'telegram');
    assert.ok(hitUrls[0].includes('333:LEGACY_TEST_TOKEN'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('prepareNotificationChannelsForSave allows disabled incomplete drafts while validating enabled channels', () => {
  const res = prepareNotificationChannelsForSave([
    { id: 'ch_ok', type: 'bark', enabled: true, config: { url: 'demo_key' } },
    { id: 'ch_draft', type: 'telegram', enabled: false, config: { bot_token: '', chat_id: '' } }
  ], {});
  assert.equal(res.ok, true);
  assert.equal(res.channels.length, 2);
  assert.equal(res.channels[0].config.url, 'https://api.day.app/demo_key');
  assert.equal(res.channels[1].enabled, false);
});
