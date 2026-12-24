import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after } from 'node:test';
import { Miniflare } from 'miniflare';

import worker from '../src/index.js';
import { clearAllCaches } from '../src/utils/cache.js';
import {
  DEFAULT_NOTIFICATION_TEMPLATE,
  DEFAULT_USER_AGENT,
  normalizeNotificationTemplate,
  saveAppearanceOptions,
  saveSiteOptions
} from '../src/utils/settings.js';
import { DEFAULT_SITE_TITLE, THEME_STORE_URL } from '../src/utils/config.js';
import {
  AUTO_DISCOVERY_SERVER_ID_HEADER,
  AUTO_DISCOVERY_STATUS_HEADER
} from '../src/utils/autoDiscovery.js';
import {
  AUTH_COOKIE_NAME,
  LEGACY_AUTH_COOKIE_NAME,
  LEGACY_UA_COOKIE_NAME,
  UA_COOKIE_NAME,
  buildAuthCookie,
  buildClearAuthCookies,
  buildClearUaCookies,
  buildUaCookies,
  checkAuth,
  generateToken,
  getUaCookieValue
} from '../src/middleware/auth.js';
import {
  encryptTurnstileData,
  isTurnstileVerified,
  ticketHeaders
} from '../src/utils/turnstileTicket.js';
import {
  BACKUP_FORMAT,
  buildServerBackupFilename,
  createServerBackupPayload,
  formatServerBackup,
  parseServerBackup
} from '../src/shared/backup.js';
import * as sharedInstall from '../src/shared/installCommand.js';
import * as frontendInstallReexport from '../src/frontend/utils/install-command.js';
import {
  detectLegacyEmeraldThemeFields,
  getLegacyEmeraldThemeStatus,
  isLegacyBuiltinEmeraldThemeUrl
} from '../src/shared/themeFallback.js';
import {
  clearHarnessCaches,
  createApiToken,
  ensureHarnessTables,
  sha256Hex
} from '../src/services/harnessStorage.js';
import {
  createBridgeDispatcher,
  parseBridgeConfig
} from '../scripts/mcp-stdio-bridge.mjs';

const miniflare = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: {
    REBRAND_DB: 'cfsmx-rebrand-compat-test-db'
  }
});

const db = await miniflare.getD1Database('REBRAND_DB');

after(async () => {
  await miniflare.dispose();
});

const ORIGIN = 'https://panel.example.com';
const BUILTIN_HTML = '<!DOCTYPE html><html><head><title>CFSMX Builtin</title></head><body><div id="cfsmx-builtin"></div></body></html>';

function createEnv(extra = {}) {
  return {
    API_SECRET: 'cfsmx_rebrand_test_secret_2026',
    API_USER_NAME: 'admin',
    CORS_ALLOWED_ORIGINS: 'https://embed.example.com',
    DB: db,
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/dashboard.html') {
          return new Response(BUILTIN_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        return new Response('Not Found', { status: 404 });
      }
    },
    ...extra
  };
}

function encodeBase64UrlBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signLegacyOAuthToken(prefix, payload, jwtSecret) {
  const secret = `${jwtSecret}:cfsm_oauth_v1`;
  const encodedPayload = encodeBase64UrlBytes(new TextEncoder().encode(JSON.stringify(payload)));
  const signingInput = `${prefix}${encodedPayload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign({ name: 'HMAC', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${encodeBase64UrlBytes(new Uint8Array(sig))}`;
}

async function deriveLegacyClientSecret(clientId, jwtSecret) {
  const secret = `${jwtSecret}:cfsm_oauth_v1`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    { name: 'HMAC', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(`client_secret:${clientId}`)
  );
  return `cfsm_cs_${encodeBase64UrlBytes(new Uint8Array(sig))}`;
}

test('src/shared extraction decouples backend from src/frontend and supports cfsmx-backup / cfsm-backup formats', () => {
  assert.equal(sharedInstall.buildCustomInstallCommand, frontendInstallReexport.buildCustomInstallCommand);
  assert.equal(sharedInstall.buildUninstallCommand, frontendInstallReexport.buildUninstallCommand);
  assert.equal(sharedInstall.buildAutoDiscoveryInstallCommand, frontendInstallReexport.buildAutoDiscoveryInstallCommand);

  // Backend files outside src/frontend must not import from src/frontend
  const backendDirs = ['src/handlers', 'src/services', 'src/middleware', 'src/utils', 'src/durable', 'src/database', 'src/shared'];
  for (const dir of backendDirs) {
    const absDir = path.resolve(dir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const content = fs.readFileSync(path.join(absDir, entry.name), 'utf8');
      assert.doesNotMatch(content, /from\s+['"][^'"]*frontend\//, `${dir}/${entry.name} must not import from src/frontend`);
    }
  }

  // Backup format defaults to cfsmx-backup and parses all supported historical formats
  const created = createServerBackupPayload({
    servers: [{ id: 's1', name: 'Node-1' }],
    settings: { site: { is_public: 'true' } }
  });
  assert.equal(created.format, BACKUP_FORMAT);
  assert.equal(created.format, 'cfsmx-backup');
  assert.match(buildServerBackupFilename(new Date('2026-12-20T00:00:00Z')), /^cfsmx-backup-2026-12-20\.json$/);

  const parsedNew = parseServerBackup(formatServerBackup({ servers: [{ id: 's1' }], settings: { site: {} } }));
  assert.equal(parsedNew.servers.length, 1);
  assert.deepEqual(parsedNew.settings, { site: {} });

  const parsedLegacy = parseServerBackup(JSON.stringify({
    format: 'cfsm-backup',
    version: 1,
    servers: [{ id: 's2' }],
    settings: { appearance: { site_title: 'Legacy' } }
  }));
  assert.equal(parsedLegacy.servers[0].id, 's2');
  assert.equal(parsedLegacy.settings.appearance.site_title, 'Legacy');

  const parsedNoFormat = parseServerBackup(JSON.stringify({ servers: [{ id: 's3' }] }));
  assert.equal(parsedNoFormat.servers[0].id, 's3');

  const parsedUnknown = parseServerBackup(JSON.stringify({ format: 'unrelated-tool', servers: [{ id: 's4' }] }));
  assert.deepEqual(parsedUnknown.servers, []);
});

test('legacy external Emerald Light URL detection is exact and never matches other third-party themes', () => {
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://github.com/tanpengsccd/cf-server-monitor-theme-emerald-light/tree/main'), true);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://github.com/TanPengSCCD/CF-Server-Monitor-Theme-Emerald-Light/tree/dist/sub'), true);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://raw.githubusercontent.com/tanpengsccd/cf-server-monitor-theme-emerald-light/main/index.html'), true);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://raw.githubusercontent.com/TANPENGSCCD/CF-SERVER-MONITOR-THEME-EMERALD-LIGHT/refs/heads/main'), true);

  // Must NOT match forks, other owners, other repos, or untrusted domains
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://github.com/tanpengsccd/cf-server-monitor-theme-emerald-light-fork/tree/main'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://github.com/acme/cf-server-monitor-theme-emerald-light/tree/main'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://github.com/tanpengsccd/other-theme/tree/main'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('https://evil.example.com/tanpengsccd/cf-server-monitor-theme-emerald-light/tree/main'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('builtin'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl('follow'), false);
  assert.equal(isLegacyBuiltinEmeraldThemeUrl(''), false);

  assert.deepEqual(
    detectLegacyEmeraldThemeFields({
      theme_url: 'https://github.com/tanpengsccd/cf-server-monitor-theme-emerald-light/tree/dist',
      admin_theme: 'follow'
    }),
    ['theme_url']
  );
  assert.deepEqual(
    getLegacyEmeraldThemeStatus({
      theme_url: 'https://github.com/tanpengsccd/cf-server-monitor-theme-emerald-light/tree/dist',
      admin_theme: 'https://github.com/TanPengSCCD/cf-server-monitor-theme-emerald-light/tree/main'
    }),
    {
      legacy_emerald_theme_detected: true,
      legacy_emerald_theme_fields: ['theme_url', 'admin_theme']
    }
  );
});

test('legacy Emerald Light falls back to built-in ASSETS with zero GitHub origin fetches while preserving third-party themes', async () => {
  clearAllCaches(db);
  clearHarnessCaches(db);
  const env = createEnv();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();

  const legacyUrl = 'https://github.com/tanpengsccd/cf-server-monitor-theme-emerald-light/tree/dist';
  const thirdPartyUrl = 'https://github.com/acme/custom-theme/tree/0123456789abcdef0123456789abcdef01234567';
  await saveSiteOptions(db, { theme_url: legacyUrl, jwt_secret: 'k'.repeat(40) });
  await saveAppearanceOptions(db, { admin_theme: legacyUrl, site_title: 'CFSMX' });

  const adminJwt = await generateToken(env, { jwt_secret: 'k'.repeat(40) });
  const { token: apiTok } = await createApiToken(db, { name: 'Settings Reader', scope: 'read' });

  const outboundUrls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    outboundUrls.push(s);
    if (s.includes('/acme/custom-theme/') && s.endsWith('/index.html')) {
      return new Response('<!DOCTYPE html><html><body>THIRD_PARTY_THEME</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Should not fetch legacy repo', { status: 500 });
  };

  try {
    // 1. Visitor / and Admin /admin render built-in dashboard.html with ZERO outbound GitHub fetch
    const homeRes = await worker.fetch(new Request(`${ORIGIN}/`), env, { waitUntil() {} });
    assert.equal(homeRes.status, 200);
    assert.match(await homeRes.text(), /cfsmx-builtin/);

    const adminRes = await worker.fetch(new Request(`${ORIGIN}/admin`), env, { waitUntil() {} });
    assert.equal(adminRes.status, 200);
    assert.match(await adminRes.text(), /cfsmx-builtin/);

    // Stale cached /assets/* and /admin/assets/* return 404 without hitting GitHub
    const staleAsset = await worker.fetch(new Request(`${ORIGIN}/assets/legacy-emerald.js`), env, { waitUntil() {} });
    assert.equal(staleAsset.status, 404);
    const staleAdminAsset = await worker.fetch(new Request(`${ORIGIN}/admin/assets/legacy-emerald.css`), env, { waitUntil() {} });
    assert.equal(staleAdminAsset.status, 404);
    assert.equal(outboundUrls.length, 0, `Expected zero outbound fetches, got: ${outboundUrls.join(', ')}`);

    // 2. Public /api/config NEVER exposes legacy_emerald_theme_* or repo URL
    const pubCfg = await (await worker.fetch(new Request(`${ORIGIN}/api/config`), env, { waitUntil() {} })).json();
    assert.equal(pubCfg.legacy_emerald_theme_detected, undefined);
    assert.equal(pubCfg.legacy_emerald_theme_fields, undefined);
    assert.equal(pubCfg.admin_theme, 'builtin');
    assert.equal(pubCfg.admin_theme_mode, 'builtin');
    assert.doesNotMatch(JSON.stringify(pubCfg), /emerald-light/i);

    // 3. Admin get_settings and REST GET /api/v1/settings expose non-intrusive read-only flags
    const adminSettings = await (await worker.fetch(new Request(`${ORIGIN}/admin/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify({ action: 'get_settings' })
    }), env, { waitUntil() {} })).json();
    assert.equal(adminSettings.legacy_emerald_theme_detected, true);
    assert.deepEqual(adminSettings.legacy_emerald_theme_fields, ['theme_url', 'admin_theme']);

    const restSettings = await (await worker.fetch(new Request(`${ORIGIN}/api/v1/settings`, {
      headers: { Authorization: `Bearer ${apiTok}` }
    }), env, { waitUntil() {} })).json();
    assert.equal(restSettings.data.legacy_emerald_theme_detected, true);
    assert.deepEqual(restSettings.data.legacy_emerald_theme_fields, ['theme_url', 'admin_theme']);

    // 预览票据独立于管理会话，未登录的预览窗口只能消费一次。
    const preview = await worker.fetch(new Request(ORIGIN + '/admin/api', {
      method: 'POST', headers: { Cookie: 'cfsmx_auth=' + encodeURIComponent(adminJwt), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start_theme_preview', theme_url: legacyUrl })
    }), env, { waitUntil() {} });
    assert.equal(preview.status, 200);
    const { preview_url } = await preview.json();
    const cookie = preview.headers.get('set-cookie').split(';')[0];
    assert.ok(!decodeURIComponent(cookie).includes(adminJwt));
    const attempt = () => worker.fetch(new Request(preview_url, { headers: { Cookie: cookie } }), env, { waitUntil() {} });
    const ticket = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
    const verify = await worker.fetch(new Request(ORIGIN + '/admin/api', {
      method: 'POST', headers: { Authorization: 'Bearer ' + ticket, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify' })
    }), env, { waitUntil() {} });
    assert.equal(verify.status, 401);
    const pages = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(pages.map(page => page.status).sort(), [200, 401]);

    // 4. Saving settings while legacy theme_url is still submitted skips GitHub probe
    const saveRes = await worker.fetch(new Request(`${ORIGIN}/admin/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify({
        action: 'save_settings',
        settings: { site_title: 'Updated CFSMX', theme_url: legacyUrl, password: 'AdminPassword123!' }
      })
    }), env, { waitUntil() {} });
    assert.equal(saveRes.status, 200);
    assert.equal(outboundUrls.length, 0);

    // 5. Other third-party GitHub themes still load normally from raw.githubusercontent.com
    await saveSiteOptions(db, { theme_url: thirdPartyUrl });
    const thirdPartyRes = await worker.fetch(new Request(`${ORIGIN}/`), env, { waitUntil() {} });
    assert.equal(thirdPartyRes.status, 200);
    assert.match(await thirdPartyRes.text(), /THIRD_PARTY_THEME/);
    assert.equal(outboundUrls.some(u => u.includes('/acme/custom-theme/')), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('dual-track auth: cookies (cfsmx_* / cfsm_*), API tokens (cfsmx_ / cfsm_), Turnstile tickets, and REST scope headers', async () => {
  clearAllCaches(db);
  clearHarnessCaches(db);
  const env = createEnv();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  const sys = await saveSiteOptions(db, {
    jwt_secret: 's'.repeat(40),
    ua: 'CustomAgent/2.0',
    turnstile_enabled: 'true',
    turnstile_site_key: 'site_key_demo',
    turnstile_secret_key: 'secret_key_demo'
  });

  // 1. Auth & UA cookie dual-track
  const jwt = await generateToken(env, sys);
  const reqNewCookie = new Request(`${ORIGIN}/admin/api`, { headers: { Cookie: `${AUTH_COOKIE_NAME}=${jwt}` } });
  const reqLegacyCookie = new Request(`${ORIGIN}/admin/api`, { headers: { Cookie: `${LEGACY_AUTH_COOKIE_NAME}=${jwt}` } });
  assert.equal(await checkAuth(reqNewCookie, env, sys), true);
  assert.equal(await checkAuth(reqLegacyCookie, env, sys), true);
  assert.match(buildAuthCookie(reqNewCookie, jwt), /^cfsmx_auth=/);

  const uaCookies = buildUaCookies(reqNewCookie, 'CustomAgent/2.0');
  assert.equal(uaCookies.length, 2);
  assert.match(uaCookies[0], /^cfsmx_ua=CustomAgent%2F2\.0;/);
  assert.match(uaCookies[1], /^cfsm_ua=CustomAgent%2F2\.0;/);
  assert.equal(getUaCookieValue(new Request(ORIGIN, { headers: { Cookie: `${UA_COOKIE_NAME}=a; ${LEGACY_UA_COOKIE_NAME}=b` } })), 'a');
  assert.equal(getUaCookieValue(new Request(ORIGIN, { headers: { Cookie: `${LEGACY_UA_COOKIE_NAME}=b` } })), 'b');

  const clearAuth = buildClearAuthCookies(reqNewCookie);
  assert.equal(clearAuth.some(c => c.startsWith('cfsmx_auth=; Max-Age=0')), true);
  assert.equal(clearAuth.some(c => c.startsWith('cfsm_auth=; Max-Age=0')), true);
  const clearUa = buildClearUaCookies(reqNewCookie);
  assert.equal(clearUa.some(c => c.startsWith('cfsmx_ua=; Max-Age=0')), true);
  assert.equal(clearUa.some(c => c.startsWith('cfsm_ua=; Max-Age=0')), true);

  // Logout clears both cfsmx_* and cfsm_* cookies
  const logoutRes = await worker.fetch(new Request(`${ORIGIN}/admin/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'logout' })
  }), env, { waitUntil() {} });
  const setCookies = logoutRes.headers.getSetCookie ? logoutRes.headers.getSetCookie() : [logoutRes.headers.get('Set-Cookie') || ''];
  const joined = setCookies.join('\n');
  for (const name of ['cfsmx_auth', 'cfsm_auth', 'cfsmx_ua', 'cfsm_ua', 'cfsmx_theme_preview_auth', 'cfsm_theme_preview_auth']) {
    assert.match(joined, new RegExp(`${name}=; Max-Age=0`), `logout should clear ${name}`);
  }

  // 2. Turnstile ticket dual-track (cfsmx_ts / cfsm_ts & cfsmx-ts. / cfsm-ts.)
  const baseHeaders = { 'CF-Connecting-IP': '203.0.113.5', 'User-Agent': 'TestBrowser/1.0' };
  const ticket = await encryptTurnstileData(new Request(ORIGIN, { headers: baseHeaders }), env, sys);
  assert.match(ticketHeaders(ticket)['Set-Cookie'], /^cfsmx_ts=/);
  const ticketUrlSafe = ticket.replaceAll('+', '-').replaceAll('/', '_');
  for (const extra of [
    { Cookie: `cfsmx_ts=${ticket}` },
    { Cookie: `cfsm_ts=${ticket}` },
    { 'Sec-WebSocket-Protocol': `cfsmx-v1, cfsmx-ts.${ticketUrlSafe}` },
    { 'Sec-WebSocket-Protocol': `cfsm-v1, cfsm-ts.${ticketUrlSafe}` }
  ]) {
    const verified = await isTurnstileVerified(new Request(ORIGIN, { headers: { ...baseHeaders, ...extra } }), env, sys);
    assert.equal(verified, true);
  }

  // 3. API Token dual-track: newly minted cfsmx_ AND legacy pre-existing cfsm_ in D1 both authenticate
  const created = await createApiToken(db, { name: 'New CFSMX', scope: 'read' });
  assert.ok(created.token.startsWith('cfsmx_'));

  await ensureHarnessTables(db);
  const legacyRawToken = 'cfsm_legacy_existing_token_0123456789abcdef';
  const legacyHash = await sha256Hex(legacyRawToken);
  await db.prepare(`
    INSERT INTO api_tokens (id, name, token_prefix, token_hash, scope, expires_at, created_at, last_used_at, last_used_ip)
    VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, '')
  `).bind('legacy-tok-id', 'Legacy Token', 'cfsm_legacy_...', legacyHash, 'full', Date.now()).run();
  clearHarnessCaches(db);

  const newMeRes = await worker.fetch(new Request(`${ORIGIN}/api/v1/me`, {
    headers: { Authorization: `Bearer ${created.token}`, Origin: 'https://embed.example.com' }
  }), env, { waitUntil() {} });
  assert.equal(newMeRes.status, 200);
  assert.equal(newMeRes.headers.get('X-CFSMX-Token-Scope'), 'read');
  assert.equal(newMeRes.headers.get('X-CFSM-Token-Scope'), 'read');

  const legacyMeRes = await worker.fetch(new Request(`${ORIGIN}/api/v1/me`, {
    headers: { Authorization: `Bearer ${legacyRawToken}` }
  }), env, { waitUntil() {} });
  assert.equal(legacyMeRes.status, 200);
  assert.equal(legacyMeRes.headers.get('X-CFSMX-Token-Scope'), 'full');
  assert.equal(legacyMeRes.headers.get('X-CFSM-Token-Scope'), 'full');

  const unauthRes = await worker.fetch(new Request(`${ORIGIN}/api/v1/me`), env, { waitUntil() {} });
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get('WWW-Authenticate'), 'Bearer realm="CFSMX"');
});

test('dual-track OAuth 2.1 accepts legacy cfsm_cid / cfsm_cs_ / cfsm_oat / cfsm_ort signed with :cfsm_oauth_v1 salt', async () => {
  clearAllCaches(db);
  clearHarnessCaches(db);
  const jwtSecret = 'o'.repeat(40);
  const env = createEnv();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await saveSiteOptions(db, { jwt_secret: jwtSecret });

  // Insert an existing revocable api_tokens backing row (legacy cfsm_ raw secret)
  await ensureHarnessTables(db);
  const backingRaw = 'cfsm_oauth_backing_secret_0123456789abcdef';
  const backingHash = await sha256Hex(backingRaw);
  const backingId = 'legacy-oauth-backing-1';
  await db.prepare(`
    INSERT INTO api_tokens (id, name, token_prefix, token_hash, scope, expires_at, created_at, last_used_at, last_used_ip)
    VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, '')
  `).bind(backingId, 'OAuth: Legacy Client', 'cfsm_oauth_b...', backingHash, 'read', Date.now()).run();
  clearHarnessCaches(db);

  const nowSec = Math.floor(Date.now() / 1000);
  const legacyClientId = await signLegacyOAuthToken('cfsm_cid.', {
    v: 1,
    n: 'Legacy Client',
    u: ['https://claude.ai/api/mcp/auth_callback'],
    m: 'client_secret_basic',
    iat: nowSec - 100
  }, jwtSecret);
  const legacyClientSecret = await deriveLegacyClientSecret(legacyClientId, jwtSecret);
  const legacyAccessToken = await signLegacyOAuthToken('cfsm_oat.', {
    v: 1,
    tid: backingId,
    sc: 'read',
    aud: `${ORIGIN}/mcp`,
    cid: legacyClientId,
    iat: nowSec - 10,
    exp: nowSec + 3600
  }, jwtSecret);
  const legacyRefreshToken = await signLegacyOAuthToken('cfsm_ort.', {
    v: 1,
    rt: backingRaw,
    tid: backingId,
    cid: legacyClientId,
    res: `${ORIGIN}/mcp`,
    iat: nowSec - 10
  }, jwtSecret);

  // 1. Legacy cfsm_oat.* access token authenticates on /mcp
  const mcpPing = await worker.fetch(new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyAccessToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  }), env, { waitUntil() {} });
  assert.equal(mcpPing.status, 200);

  // 2. Legacy cfsm_ort.* + legacy cfsm_cid.* + legacy cfsm_cs_* refreshes into a new cfsmx_oat.* access token
  const refreshRes = await worker.fetch(new Request(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${encodeURIComponent(legacyClientId)}:${encodeURIComponent(legacyClientSecret)}`)}`
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: legacyRefreshToken
    }).toString()
  }), env, { waitUntil() {} });
  assert.equal(refreshRes.status, 200);
  const refreshed = await refreshRes.json();
  assert.ok(refreshed.access_token.startsWith('cfsmx_oat.'));

  // 3. Legacy cfsm_oat.* can be revoked via /oauth/revoke
  const revokeRes = await worker.fetch(new Request(`${ORIGIN}/oauth/revoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${encodeURIComponent(legacyClientId)}:${encodeURIComponent(legacyClientSecret)}`)}`
    },
    body: new URLSearchParams({ token: legacyAccessToken }).toString()
  }), env, { waitUntil() {} });
  assert.equal(revokeRes.status, 200);

  const afterRevoke = await worker.fetch(new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${refreshed.access_token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })
  }), env, { waitUntil() {} });
  assert.equal(afterRevoke.status, 401);
});

test('dual-track MCP server and stdio bridge expose cfsmx_* and silently execute legacy cfsm_* aliases', async () => {
  clearAllCaches(db);
  clearHarnessCaches(db);
  const env = createEnv();
  const { token } = await createApiToken(db, { name: 'MCP Dual', scope: 'full' });

  const mcpCall = async (method, params = {}) => {
    const res = await worker.fetch(new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    }), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    return res.json();
  };

  const init = await mcpCall('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.result.serverInfo.name, 'cfsmx-mcp');

  const tools = (await mcpCall('tools/list')).result.tools;
  assert.equal(tools.length, 22);
  assert.equal(tools.every(t => t.name.startsWith('cfsmx_')), true);

  // Both cfsmx_get_overview and legacy cfsm_get_overview succeed
  const newOverview = await mcpCall('tools/call', { name: 'cfsmx_get_overview', arguments: {} });
  const legacyOverview = await mcpCall('tools/call', { name: 'cfsm_get_overview', arguments: {} });
  assert.equal(newOverview.result.isError, undefined);
  assert.equal(legacyOverview.result.isError, undefined);
  assert.equal(newOverview.result.structuredContent.counts.total, legacyOverview.result.structuredContent.counts.total);

  // Resources list exposes cfsmx://, resources/read accepts both cfsmx:// and legacy cfsm://
  const resources = (await mcpCall('resources/list')).result.resources;
  assert.equal(resources.every(r => r.uri.startsWith('cfsmx://')), true);
  const newRes = await mcpCall('resources/read', { uri: 'cfsmx://overview' });
  const legacyRes = await mcpCall('resources/read', { uri: 'cfsm://overview' });
  assert.equal(newRes.result.contents[0].uri, 'cfsmx://overview');
  assert.equal(legacyRes.result.contents[0].uri, 'cfsm://overview');

  // Bridge config env priority: CFSMX_* wins over CFSM_*, and CFSM_* works as fallback
  const cfgNew = parseBridgeConfig([], {
    CFSMX_URL: 'https://new.example.com',
    CFSMX_TOKEN: 'cfsmx_tok',
    CFSM_URL: 'https://old.example.com',
    CFSM_TOKEN: 'cfsm_tok',
    CFSMX_ALIAS: 'prod-x',
    CFSMX_MCP_DEBUG: '1'
  });
  assert.equal(cfgNew.sites[0].baseUrl, 'https://new.example.com');
  assert.equal(cfgNew.sites[0].token, 'cfsmx_tok');
  assert.equal(cfgNew.sites[0].alias, 'prod-x');
  assert.equal(cfgNew.debug, true);

  const cfgLegacy = parseBridgeConfig([], {
    CFSM_URL: 'https://old.example.com',
    CFSM_TOKEN: 'cfsm_tok',
    CFSM_ALIAS: 'legacy-site',
    CFSM_MCP_DEBUG: '1'
  });
  assert.equal(cfgLegacy.sites[0].baseUrl, 'https://old.example.com');
  assert.equal(cfgLegacy.sites[0].alias, 'legacy-site');
  assert.equal(cfgLegacy.debug, true);

  // Multi-site bridge accepts both cfsmx_list_sites / cfsm_list_sites and cfsmx:// / cfsm://
  const forwarded = [];
  const dispatcher = createBridgeDispatcher({
    sites: [
      { alias: 'a', baseUrl: 'https://a.example.com', mcpUrl: 'https://a.example.com/mcp', token: 'cfsmx_a' },
      { alias: 'b', baseUrl: 'https://b.example.com', mcpUrl: 'https://b.example.com/mcp', token: 'cfsmx_b' }
    ],
    cacheTtlMs: 60000,
    debug: false
  }, async (url, initOpts) => {
    const body = JSON.parse(initOpts.body);
    forwarded.push({ url, body });
    if (body.method === 'resources/list') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resources: [{ uri: 'cfsmx://overview', name: 'Overview' }] } }));
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: true, uri: body.params?.uri } }));
  });

  const bridgeInit = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(bridgeInit.result.serverInfo.name, 'cfsmx-mcp-multisite');

  const listNew = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'cfsmx_list_sites', arguments: {} } });
  const listOld = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cfsm_list_sites', arguments: {} } });
  assert.equal(listNew.result.structuredContent.sites.length, 2);
  assert.equal(listOld.result.structuredContent.sites.length, 2);

  const resList = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
  assert.equal(resList.result.resources[0].uri, 'cfsmx://a/overview');
  await dispatcher.handleMessage({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'cfsmx://b/overview' } });
  await dispatcher.handleMessage({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: 'cfsm://b/overview' } });
  assert.equal(forwarded.at(-2).url, 'https://b.example.com/mcp');
  assert.equal(forwarded.at(-2).body.params.uri, 'cfsmx://overview');
  assert.equal(forwarded.at(-1).url, 'https://b.example.com/mcp');
  assert.equal(forwarded.at(-1).body.params.uri, 'cfsm://overview');
});

test('install-agent.sh and install-agent.ps1 prioritize CFSMX_REPORT_URL and fall back to CFSM_REPORT_URL', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfsmx-agent-env-'));
  try {
    const fakeSh = path.join(tmpDir, 'fake-upstream.sh');
    fs.writeFileSync(fakeSh, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });

    const runSh = (extraEnv) => spawnSync('sh', [path.resolve('public/install-agent.sh'), 'install', '-secret=demo', '-instance=x1'], {
      env: {
        PATH: process.env.PATH,
        CFSMX_UPSTREAM_SCRIPT: fakeSh,
        CFSMX_NON_INTERACTIVE: '1',
        ...extraEnv
      },
      encoding: 'utf8'
    });

    const shNew = runSh({
      CFSMX_REPORT_URL: 'https://ingest.example.com/u/NewPath',
      CFSM_REPORT_URL: 'https://legacy.example.com/u/OldPath'
    });
    assert.equal(shNew.status, 0, shNew.stderr);
    assert.match(shNew.stdout, /-url=https:\/\/ingest\.example\.com\/u\/NewPath/);

    const shLegacy = runSh({
      CFSM_REPORT_URL: 'https://legacy.example.com/u/OldPath'
    });
    assert.equal(shLegacy.status, 0, shLegacy.stderr);
    assert.match(shLegacy.stdout, /-url=https:\/\/legacy\.example\.com\/u\/OldPath/);

    // PowerShell wrapper (if pwsh is in PATH)
    const pwshProbe = spawnSync('pwsh', ['-NoProfile', '-Command', 'Write-Output OK'], { encoding: 'utf8' });
    if (pwshProbe.status === 0) {
      const fakePs1 = path.join(tmpDir, 'fake-upstream.ps1');
      const psArgsFile = path.join(tmpDir, 'ps-args.txt');
      fs.writeFileSync(fakePs1, '[System.IO.File]::WriteAllLines($env:CFSMX_STUB_ARGS_FILE, [string[]]$args)\nexit 0\n');

      const runPs1 = (extraEnv) => {
        if (fs.existsSync(psArgsFile)) fs.rmSync(psArgsFile, { force: true });
        const res = spawnSync('pwsh', [
          '-NoProfile', '-NonInteractive',
          '-File', path.resolve('public/install-agent.ps1'),
          'install', '-secret=demo', '-instance=x1'
        ], {
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            CFSMX_UPSTREAM_SCRIPT: fakePs1,
            CFSMX_STUB_ARGS_FILE: psArgsFile,
            CFSMX_NON_INTERACTIVE: '1',
            ...extraEnv
          },
          encoding: 'utf8'
        });
        return {
          status: res.status,
          stderr: res.stderr,
          argsText: fs.existsSync(psArgsFile) ? fs.readFileSync(psArgsFile, 'utf8') : ''
        };
      };

      const psNew = runPs1({
        CFSMX_REPORT_URL: 'https://ingest.example.com/u/PsNew',
        CFSM_REPORT_URL: 'https://legacy.example.com/u/PsOld'
      });
      assert.equal(psNew.status, 0, psNew.stderr);
      assert.match(psNew.argsText, /-url=https:\/\/ingest\.example\.com\/u\/PsNew/);

      const psLegacy = runPs1({
        CFSM_REPORT_URL: 'https://legacy.example.com/u/PsOld'
      });
      assert.equal(psLegacy.status, 0, psLegacy.stderr);
      assert.match(psLegacy.argsText, /-url=https:\/\/legacy\.example\.com\/u\/PsOld/);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Tier 1 branding defaults and Tier 3B strict freeze guardrails remain intact', () => {
  // Tier 1 defaults
  assert.equal(DEFAULT_SITE_TITLE, 'CFSMX');
  assert.match(DEFAULT_NOTIFICATION_TEMPLATE, /【CFSMX】/);
  assert.equal(
    normalizeNotificationTemplate('{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n{{time}}'),
    DEFAULT_NOTIFICATION_TEMPLATE
  );
  assert.equal(normalizeNotificationTemplate('Custom {{event}} {{message}}'), 'Custom {{event}} {{message}}');

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.name, 'cfsmx');
  const manifest = JSON.parse(fs.readFileSync(path.resolve('public/manifest.json'), 'utf8'));
  assert.equal(manifest.name, 'CFSMX');
  assert.equal(manifest.short_name, 'CFSMX');

  // Tier 3B frozen invariants
  assert.equal(DEFAULT_USER_AGENT, 'cfsm');
  assert.equal(THEME_STORE_URL, 'https://raw.githubusercontent.com/huilang-me/CFSM-Theme-Store/refs/heads/main/themes.json');
  assert.equal(AUTO_DISCOVERY_STATUS_HEADER, 'X-CFSM-Auto-Discovery');
  assert.equal(AUTO_DISCOVERY_SERVER_ID_HEADER, 'X-CFSM-Server-Id');

  const wranglerToml = fs.readFileSync(path.resolve('wrangler.toml'), 'utf8');
  assert.match(wranglerToml, /^name\s*=\s*"cf-server-monitor"/m);
  assert.match(wranglerToml, /^database_name\s*=\s*"server-monitor-db"/m);
  assert.match(wranglerToml, /^name\s*=\s*"METRICS_BROADCASTER"/m);
  assert.match(wranglerToml, /^workers_dev\s*=\s*false/m);
  assert.match(wranglerToml, /^preview_urls\s*=\s*false/m);
  assert.doesNotMatch(wranglerToml, /kv_namespaces/);
  assert.doesNotMatch(wranglerToml, /run_worker_first/);

  const passkeySrc = fs.readFileSync(path.resolve('src/handlers/passkey.js'), 'utf8');
  assert.match(passkeySrc, /rpName:\s*'CFSMX'/);
  assert.match(passkeySrc, /new TextEncoder\(\)\.encode\('cfsm-admin'\)/);

  const edgeSrc = fs.readFileSync(path.resolve('src/services/cfEdgeProtection.js'), 'utf8');
  assert.match(edgeSrc, /script\s*=\s*'cf-server-monitor'/);

  const dockerCmd = sharedInstall.buildCustomInstallCommand({
    host: ORIGIN,
    targetOs: 'docker',
    serverId: 'srv-1',
    secret: 'sec-1'
  });
  assert.match(dockerCmd, /ghcr\.io\/huilang-me\/cfsm-agent:latest/);

  const linuxCfsmUserCmd = sharedInstall.buildCustomInstallCommand({
    host: ORIGIN,
    targetOs: 'linux',
    installMode: 'cfsm-user',
    serverId: 'srv-1',
    secret: 'sec-1'
  });
  assert.match(linuxCfsmUserCmd, /runuser -u cfsm/);
});

test('WS upgrade forwards X-CFSMX-* internal headers and negotiates both cfsmx-v1 and legacy cfsm-v1 subprotocols', async () => {
  clearAllCaches(db);
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await saveSiteOptions(db, { is_public: 'true', turnstile_enabled: 'false', frontend_ws_timeout_minutes: '15' });

  const capturedHeaders = [];
  const env = createEnv({
    METRICS_BROADCASTER: {
      idFromName(name) { return name; },
      get() {
        return {
          async fetch(req) {
            capturedHeaders.push(Object.fromEntries(req.headers.entries()));
            const proto = req.headers.get('Sec-WebSocket-Protocol');
            const headers = new Headers({ 'X-CFSMX-Shield-State': JSON.stringify({ active: false }) });
            if (proto === 'cfsmx-v1' || proto === 'cfsm-v1') {
              headers.set('Sec-WebSocket-Protocol', proto);
            }
            return new Response(null, { status: 200, headers });
          }
        };
      }
    }
  });

  const resNew = await worker.fetch(new Request(`${ORIGIN}/api/ws?subscribe=all`, {
    headers: {
      Upgrade: 'websocket',
      'CF-Connecting-IP': '198.51.100.20',
      'Sec-WebSocket-Protocol': 'cfsmx-v1, cfsmx-ts.dummy'
    }
  }), env, { waitUntil() {} });
  assert.equal(resNew.status, 200);
  assert.equal(resNew.headers.get('Sec-WebSocket-Protocol'), 'cfsmx-v1');
  assert.equal(capturedHeaders[0]['x-cfsmx-timeout'], '15');
  assert.equal(capturedHeaders[0]['x-cfsmx-client-ip'], '198.51.100.20');
  assert.equal(capturedHeaders[0]['x-cfsmx-view'], 'public');
  assert.equal(capturedHeaders[0]['x-cfsmx-authenticated'], '0');
  assert.ok('x-cfsmx-shield-config' in capturedHeaders[0]);

  const resLegacy = await worker.fetch(new Request(`${ORIGIN}/api/ws?subscribe=all`, {
    headers: {
      Upgrade: 'websocket',
      'CF-Connecting-IP': '198.51.100.21',
      'Sec-WebSocket-Protocol': 'cfsm-v1, cfsm-ts.dummy'
    }
  }), env, { waitUntil() {} });
  assert.equal(resLegacy.status, 200);
  assert.equal(resLegacy.headers.get('Sec-WebSocket-Protocol'), 'cfsm-v1');
});
