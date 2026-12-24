import { hasAccessSession } from '../services/cfAccessService.js';
const ALGORITHM = { name: 'HMAC', hash: 'SHA-256' };
import { verifyPasswordHash } from '../utils/common.js';
import { isValidJwtSecret } from '../utils/settings.js';

export const AUTH_COOKIE_NAME = 'cfsmx_auth';
export const LEGACY_AUTH_COOKIE_NAME = 'cfsm_auth';
// 与登录态同步出现的标记 cookie，供 Cloudflare 安全规则放行已登录用户使用。
// 注意：它是全员共享的静态值，只能当作降噪标记，不能当作访问凭证。
// 为防破坏用户现网 `http.cookie contains "cfsm_ua="` WAF 规则，登录时同时下发 cfsmx_ua 与 cfsm_ua，
// 读取侧优先读 cfsmx_ua 并回退兼容 cfsm_ua，登出时同时清除两者。
export const UA_COOKIE_NAME = 'cfsmx_ua';
export const LEGACY_UA_COOKIE_NAME = 'cfsm_ua';
export const AUTH_COOKIE_MAX_AGE = 604800;
const TOKEN_QUERY_KEYS = ['token', 'auth_token', 'ws_token'];

async function generateKeyFromSecret(secret) {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  return await crypto.subtle.importKey('raw', keyData, ALGORITHM, false, ['sign', 'verify']);
}

async function signJwt(payload, secret) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = btoa(JSON.stringify(header)).replace(/=/g, '');
  const encodedPayload = btoa(JSON.stringify(payload)).replace(/=/g, '');
  
  const data = `${encodedHeader}.${encodedPayload}`;
  const key = await generateKeyFromSecret(secret);
  
  const encoder = new TextEncoder();
  const dataBytes = encoder.encode(data);
  const signature = await crypto.subtle.sign(ALGORITHM, key, dataBytes);
  
  const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, '');
  
  return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}

async function verifyJwt(token, secret) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }
    
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    
    const key = await generateKeyFromSecret(secret);
    
    const data = `${encodedHeader}.${encodedPayload}`;
    const encoder = new TextEncoder();
    const dataBytes = encoder.encode(data);
    
    const signatureBytes = new Uint8Array(atob(encodedSignature).split('').map(c => c.charCodeAt(0)));
    
    const isValid = await crypto.subtle.verify(ALGORITHM, key, signatureBytes, dataBytes);
    
    if (!isValid) {
      return null;
    }
    
    const payload = JSON.parse(atob(encodedPayload));
    
    if (payload.exp && Date.now() > payload.exp * 1000) {
      return null;
    }
    
    return payload;
  } catch (e) {
    console.error('JWT verification error:', e);
    return null;
  }
}

function getJwtSecret(env, sys) {
  if (isValidJwtSecret(sys?.jwt_secret)) {
    return sys.jwt_secret;
  }

  const fallback = env.API_SECRET || 'default_jwt_secret_for_server_monitor';
  return fallback.padEnd(32, 'x').substring(0, 64);
}

function getCookieValue(request, name) {
  const cookie = request?.headers?.get('Cookie') || '';
  const prefix = `${name}=`;
  for (const part of cookie.split(';')) {
    const item = part.trim();
    if (!item.startsWith(prefix)) continue;
    try {
      return decodeURIComponent(item.slice(prefix.length));
    } catch (_) {
      return item.slice(prefix.length);
    }
  }
  return '';
}

function extractBearerToken(request) {
  const authHeader = request?.headers?.get('Authorization') || '';
  const parts = authHeader.trim().split(/\s+/);
  return parts[0] === 'Bearer' && parts[1] ? parts[1] : '';
}

async function verifyToken(token, env, sys) {
  if (!token) return false;
  const secret = getJwtSecret(env, sys);

  try {
    const payload = await verifyJwt(token, secret);
    return payload !== null;
  } catch (e) {
    console.error('Auth check error:', e);
    return false;
  }
}

// 预览签名与管理员 JWT 隔离，并绑定站点、主题与页面/资源用途。
function previewKey(env, sys, request, theme, scope, purpose) {
  return JSON.stringify(['theme-preview', new URL(request.url).origin, theme, scope, purpose, getJwtSecret(env, sys)]);
}

export async function issuePreviewTicket(request, env, sys, theme, scope, ttl) {
  const nonce = crypto.randomUUID();
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const db = env.DB;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS theme_preview_tickets (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS theme_preview_expiry ON theme_preview_tickets(expires)'),
    db.prepare('DELETE FROM theme_preview_tickets WHERE expires <= ?').bind(Math.floor(Date.now() / 1000)),
    db.prepare('INSERT INTO theme_preview_tickets(nonce,expires) VALUES (?,?)').bind(nonce, exp)
  ]);
  return signJwt({ nonce, exp }, previewKey(env, sys, request, theme, scope, 'page'));
}

export async function verifyPreviewTicket(request, env, sys, theme, scope, token, asset) {
  const key = purpose => previewKey(env, sys, request, theme, scope, purpose);
  const payload = await verifyJwt(token, key(asset ? 'asset' : 'page'));
  if (!payload?.nonce || !payload.exp) return null;
  if (asset) return { valid: true };
  const consumed = await env.DB.prepare(
    'DELETE FROM theme_preview_tickets WHERE nonce = ? AND expires > ? RETURNING nonce'
  ).bind(payload.nonce, Math.floor(Date.now() / 1000)).first();
  if (!consumed) return null;
  return { valid: true, assetToken: await signJwt(payload, key('asset')) };
}

export async function generateToken(env, sys) {
  const payload = {
    sub: 'admin',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 604800
  };

  const secret = getJwtSecret(env, sys);
  return signJwt(payload, secret);
}

// Return the credential that actually authenticated the request so sensitive
// multi-step operations can bind to the same session across Cookie/Bearer use.
export async function getAuthenticatedToken(request, env, sys) {
  for (const token of [
    extractBearerToken(request),
    getCookieValue(request, AUTH_COOKIE_NAME),
    getCookieValue(request, LEGACY_AUTH_COOKIE_NAME)
  ]) {
    if (await verifyToken(token, env, sys)) return token;
  }
  return '';
}

export async function checkAuth(request, env, sys) {
  return hasAccessSession(request) || Boolean(await getAuthenticatedToken(request, env, sys));
}

export async function checkWebSocketAuth(request, env, sys) {
  if (await checkAuth(request, env, sys)) {
    return true;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return false;
  }

  for (const key of TOKEN_QUERY_KEYS) {
    if (await verifyToken(url.searchParams.get(key), env, sys)) {
      return true;
    }
  }
  return false;
}

export function buildAuthCookie(request, token, maxAge = AUTH_COOKIE_MAX_AGE) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(token || '')}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function buildClearAuthCookie(request, cookieName = AUTH_COOKIE_NAME) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function buildClearAuthCookies(request) {
  return [
    buildClearAuthCookie(request, AUTH_COOKIE_NAME),
    buildClearAuthCookie(request, LEGACY_AUTH_COOKIE_NAME)
  ];
}

export function getUaCookieValue(request) {
  return getCookieValue(request, UA_COOKIE_NAME) || getCookieValue(request, LEGACY_UA_COOKIE_NAME);
}

// ua 允许分号、逗号、空格等字符，必须编码后再写入 Cookie 头。
export function buildUaCookie(request, ua, maxAge = AUTH_COOKIE_MAX_AGE, cookieName = UA_COOKIE_NAME) {
  const value = encodeURIComponent(String(ua ?? '').trim());
  if (!value) return '';
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

// 登录时同时下发 cfsmx_ua 与旧版 cfsm_ua，避免破坏现网已配置的 `http.cookie contains "cfsm_ua="` WAF 放行规则。
export function buildUaCookies(request, ua, maxAge = AUTH_COOKIE_MAX_AGE) {
  const primary = buildUaCookie(request, ua, maxAge, UA_COOKIE_NAME);
  if (!primary) return [];
  const legacy = buildUaCookie(request, ua, maxAge, LEGACY_UA_COOKIE_NAME);
  return legacy ? [primary, legacy] : [primary];
}

export function buildClearUaCookie(request, cookieName = UA_COOKIE_NAME) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function buildClearUaCookies(request) {
  return [
    buildClearUaCookie(request, UA_COOKIE_NAME),
    buildClearUaCookie(request, LEGACY_UA_COOKIE_NAME)
  ];
}

// 第三方 App / iOS 小组件的共享口令头。它只放宽只读可见范围（私有站点、隐藏服务器），
// 不参与后台管理鉴权，避免把「能看」变成「能改」。
export const APP_PASSWORD_HEADER = 'X-App-Password';

// 常量时间比较，避免通过响应耗时逐位试探口令。
function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function hasAppPasswordAccess(request, sys) {
  const expected = String(sys?.app_password ?? '');
  if (!expected) return false;
  const provided = String(request?.headers?.get(APP_PASSWORD_HEADER) ?? '').trim();
  if (!provided) return false;
  return constantTimeEquals(provided, expected);
}

export async function validateCredentials(username, password, env, sys) {
  try {
    const validUsername = (sys && sys.username && sys.username.length > 0)
      ? sys.username
      : (typeof env.API_USER_NAME === 'string' && env.API_USER_NAME.length > 0)
        ? env.API_USER_NAME
        : 'admin';

    if (sys && sys.password && sys.password.length > 0) {
      if (username !== validUsername) {
        return { valid: false, needsPasswordUpgrade: false };
      }

      const result = await verifyPasswordHash(password, sys.password);
      return {
        valid: result.valid,
        needsPasswordUpgrade: result.needsRehash === true
      };
    }

    const valid = (
      typeof env.API_SECRET === 'string' &&
      env.API_SECRET.length > 0 &&
      username === validUsername &&
      password === env.API_SECRET
    );
    return { valid, needsPasswordUpgrade: false };
  } catch (e) {
    console.error('Credential validation error:', e);
    return { valid: false, needsPasswordUpgrade: false };
  }
}

export function simpleAuthResponse() {
  return new Response(JSON.stringify({ error: 'Unauthorized', code: 401 }), {
    status: 401,
    headers: { 'Content-Type': 'application/json' }
  });
}
