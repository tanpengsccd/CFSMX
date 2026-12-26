import { verifyPreviewTicket } from '../middleware/auth.js';
import { THEME_PREVIEW_AUTH_TTL_SECONDS } from '../utils/config.js';
import { safeImageUrl } from '../shared/appearanceUrl.js';
import {
  ADMIN_THEME_FOLLOW,
  loadSettings,
  normalizeAdminTheme,
  normalizeGithubTreeThemeUrl
} from '../utils/settings.js';
import {
  DEFAULT_SITE_TITLE,
  THEME_ASSET_CACHE_TTL_SECONDS,
  THEME_COMMIT_CACHE_TTL_SECONDS,
  THEME_HTML_BRANCH_CACHE_TTL_SECONDS
} from '../utils/config.js';
import {
  parseCspOrigins,
  parseFrameAncestorOrigins,
  buildApiDomainsWithWs,
  buildCspHeader,
  buildBackgroundStyle,
  stripCspMeta,
  injectApiBase
} from '../utils/csp.js';
import { checkAuth } from '../middleware/auth.js';
import { isLegacyBuiltinEmeraldThemeUrl } from '../shared/themeFallback.js';
import { serializeGuestHiddenMetrics } from '../shared/guestHiddenMetrics.js';

const IMMUTABLE_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const PREVIEW_COOKIE = 'cfsmx_theme_preview';
const LEGACY_PREVIEW_COOKIE = 'cfsm_theme_preview';
const PREVIEW_ADMIN_COOKIE = 'cfsmx_admin_theme_preview';
const LEGACY_PREVIEW_ADMIN_COOKIE = 'cfsm_admin_theme_preview';
const PREVIEW_AUTH_COOKIE = 'cfsmx_theme_preview_auth';
const LEGACY_PREVIEW_AUTH_COOKIE = 'cfsm_theme_preview_auth';
const THEME_ASSET_HEADER = 'X-CFSMX-Theme-Asset';

let filesCache = null;

async function loadFrontendFiles(env) {
  if (filesCache) return filesCache;

  try {
    const files = {};

    if (env.ASSETS) {
      try {
        const mainFiles = ['dashboard.html'];
        for (const filename of mainFiles) {
          try {
            const res = await env.ASSETS.fetch(new Request(`http://static/${filename}`));
            if (res.ok) {
              files[filename] = await res.text();
            }
          } catch (e) {
            // ignore missing asset binding files
          }
        }
      } catch (e) {
        console.log('[INFO] No ASSETS binding');
      }
    }

    filesCache = files;
    return filesCache;
  } catch (e) {
    console.error('[ERROR] Failed to load frontend files:', e);
    return {};
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function insertBeforeHeadClose(html, content) {
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, () => `${content}\n</head>`);
  }
  return `${content}\n${html}`;
}

function injectTitle(html, title) {
  const safeTitle = escapeHtml(title || DEFAULT_SITE_TITLE);
  if (/<title>.*?<\/title>/is.test(html)) {
    return html.replace(/<title>.*?<\/title>/is, () => `<title>${safeTitle}</title>`);
  }
  return insertBeforeHeadClose(html, `<title>${safeTitle}</title>`);
}

function injectFavicon(html, favicon) {
  const value = safeImageUrl(favicon);
  if (!value) return html;

  const safeFavicon = escapeHtml(value);
  // iOS 添加到主屏幕只认 apple-touch-icon，且不支持 ico/svg，因此复用同一地址（应为 png）。
  const iconTag = `<link rel="icon" href="${safeFavicon}">`;
  const appleTouchIconTag = `<link rel="apple-touch-icon" href="${safeFavicon}">`;

  let hasIcon = false;
  let hasAppleTouchIcon = false;

  // 默认 index.html 自带 icon / apple-touch-icon 标签时就地替换；主题缺失对应标签时再补插到 </head> 前。
  let result = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const relMatch = tag.match(/(?:^|\s)rel\s*=\s*["']([^"']*)["']/i);
    if (!relMatch) return tag;

    const rel = relMatch[1].trim().toLowerCase().replace(/\s+/g, ' ');
    if (rel === 'icon' || rel === 'shortcut icon') {
      if (hasIcon) return '';
      hasIcon = true;
      return iconTag;
    }
    if (rel === 'apple-touch-icon' || rel === 'apple-touch-icon-precomposed') {
      if (hasAppleTouchIcon) return '';
      hasAppleTouchIcon = true;
      return appleTouchIconTag;
    }
    return tag;
  });

  const missing = [];
  if (!hasIcon) missing.push(iconTag);
  if (!hasAppleTouchIcon) missing.push(appleTouchIconTag);
  return missing.length ? insertBeforeHeadClose(result, missing.join('\n')) : result;
}

function getEnvApiBases(env) {
  return parseCspOrigins(env?.API_BASE || '');
}

export function injectAppearanceSettings(html, settings, env = {}, { isAdmin = false } = {}) {
  let modifiedHtml = stripCspMeta(html);

  modifiedHtml = injectTitle(modifiedHtml, settings.site_title || DEFAULT_SITE_TITLE);
  modifiedHtml = injectFavicon(modifiedHtml, settings.favicon);
  // 旧版 Gen-2 外置主题继续保留原标记，给新客户端同时提供新版标记。
  if (isAdmin) {
    const gen2 = /<meta\b(?=[^>]*\bname=["']cfsmx?-theme-gen["'])(?=[^>]*\bcontent=["']2["'])[^>]*>/i.exec(modifiedHtml);
    if (gen2) {
      if (!/cfsmx-theme-gen/i.test(gen2[0])) {
        modifiedHtml = insertBeforeHeadClose(modifiedHtml, '<meta name="cfsmx-theme-gen" content="2">');
      }
      if (!/<meta\b[^>]*\bname=["']cfsmx-admin-entry["']/i.test(modifiedHtml)) {
        modifiedHtml = insertBeforeHeadClose(modifiedHtml, '<meta name="cfsmx-admin-entry" content="1">');
      }
    }
  }

  const envApiBases = getEnvApiBases(env);
  modifiedHtml = injectApiBase(modifiedHtml, envApiBases);
  if (settings.guest_hidden_metrics !== undefined) {
    const serialized = serializeGuestHiddenMetrics(settings.guest_hidden_metrics);
    modifiedHtml = modifiedHtml.replace(/<meta\b[^>]*name=["']cfsmx-guest-hidden-metrics["'][^>]*>\s*/gi, '');
    if (serialized !== '[]') {
      modifiedHtml = insertBeforeHeadClose(
        modifiedHtml,
        `<meta name="cfsmx-guest-hidden-metrics" content="${escapeHtml(serialized)}">`
      );
    }
  }

  const cspStatic = settings.csp_static || '';
  const cspApi = settings.csp_api || '';
  const staticDomains = parseCspOrigins(cspStatic);
  const rawApiDomains = [
    ...envApiBases,
    ...parseCspOrigins(cspApi)
  ];
  const apiDomains = buildApiDomainsWithWs(rawApiDomains);
  const frameAncestors = parseFrameAncestorOrigins(
    isAdmin ? settings.csp_admin_frame_ancestors : settings.csp_frame_ancestors
  );
  const csp = buildCspHeader({ staticDomains, apiDomains, frameAncestors });

  if (settings.custom_head) {
    modifiedHtml = insertBeforeHeadClose(modifiedHtml, settings.custom_head);
  }

  if (settings.custom_script) {
    if (/<\/body>/i.test(modifiedHtml)) {
      modifiedHtml = modifiedHtml.replace(/<\/body>/i, `<script>${settings.custom_script}</script>\n</body>`);
    } else {
      modifiedHtml += `\n<script>${settings.custom_script}</script>`;
    }
  }

  if (settings.custom_bg || settings.custom_bg_mobile) {
    modifiedHtml = insertBeforeHeadClose(modifiedHtml, buildBackgroundStyle(settings.custom_bg, settings.custom_bg_mobile));
  }

  return {
    html: modifiedHtml,
    csp,
    allowFraming: frameAncestors.length > 0
  };
}

function getContentType(path) {
  const cleanPath = String(path || '').split('?')[0].toLowerCase();
  if (cleanPath.endsWith('.html')) return 'text/html;charset=UTF-8';
  if (cleanPath.endsWith('.js') || cleanPath.endsWith('.mjs')) return 'application/javascript;charset=UTF-8';
  if (cleanPath.endsWith('.css')) return 'text/css;charset=UTF-8';
  if (cleanPath.endsWith('.json')) return 'application/json;charset=UTF-8';
  if (cleanPath.endsWith('.svg')) return 'image/svg+xml';
  if (cleanPath.endsWith('.png')) return 'image/png';
  if (cleanPath.endsWith('.jpg') || cleanPath.endsWith('.jpeg')) return 'image/jpeg';
  if (cleanPath.endsWith('.webp') || cleanPath.endsWith('.webpg')) return 'image/webp';
  if (cleanPath.endsWith('.gif')) return 'image/gif';
  if (cleanPath.endsWith('.ico')) return 'image/x-icon';
  if (cleanPath.endsWith('.avif')) return 'image/avif';
  if (cleanPath.endsWith('.woff')) return 'font/woff';
  if (cleanPath.endsWith('.woff2')) return 'font/woff2';
  if (cleanPath.endsWith('.ttf')) return 'font/ttf';
  if (cleanPath.endsWith('.otf')) return 'font/otf';
  if (cleanPath.endsWith('.map')) return 'application/json;charset=UTF-8';
  return 'application/octet-stream';
}

function normalizeThemeUrl(value) {
  return normalizeGithubTreeThemeUrl(value);
}

function resolveEffectiveExternalThemeUrl(value) {
  const normalized = normalizeThemeUrl(value);
  if (!normalized) return '';
  // 旧外置 Emerald Light 主题已并入内置版：自动回落内置，严禁向 raw.githubusercontent.com 外网回源
  if (isLegacyBuiltinEmeraldThemeUrl(normalized)) return '';
  return normalized;
}

export function resolveConfiguredAdminThemeUrl(settings = {}) {
  const adminTheme = normalizeAdminTheme(settings?.admin_theme);
  if (adminTheme === 'builtin') {
    return { themeUrl: '', requireAdminHtml: false };
  }
  if (adminTheme === ADMIN_THEME_FOLLOW) {
    const followUrl = resolveEffectiveExternalThemeUrl(settings?.theme_url);
    return {
      themeUrl: followUrl,
      requireAdminHtml: Boolean(followUrl)
    };
  }
  const externalAdminUrl = resolveEffectiveExternalThemeUrl(adminTheme);
  return {
    themeUrl: externalAdminUrl,
    requireAdminHtml: false
  };
}

export function resolveConfiguredAdminThemeMode(settings = {}) {
  const resolved = resolveConfiguredAdminThemeUrl(settings);
  return resolved.themeUrl ? 'third_party' : 'builtin';
}

function parseThemeUrl(themeUrl) {
  const normalized = normalizeThemeUrl(themeUrl);
  if (!normalized) return null;

  const url = new URL(normalized);
  const parts = url.pathname.split('/').filter(Boolean);
  const owner = parts[0];
  const repo = parts[1];
  const ref = parts[3];
  const themePathParts = parts.slice(4);
  const encodedThemePath = [owner, repo, ref, ...themePathParts]
    .map(part => encodeURIComponent(part))
    .join('/');

  return {
    themeUrl: normalized,
    ref,
    rawBase: `https://raw.githubusercontent.com/${encodedThemePath}`,
    cacheBase: `https://cfsmx-theme-cache.local/${encodedThemePath}`
  };
}

function isCommitRef(ref) {
  return /^[a-f0-9]{40}$/i.test(ref);
}

function getThemeWorkerCacheTtl(parsedTheme) {
  return isCommitRef(parsedTheme.ref) ? THEME_COMMIT_CACHE_TTL_SECONDS : THEME_ASSET_CACHE_TTL_SECONDS;
}

function getThemeHtmlWorkerCacheTtl(parsedTheme) {
  return isCommitRef(parsedTheme.ref) ? THEME_COMMIT_CACHE_TTL_SECONDS : THEME_HTML_BRANCH_CACHE_TTL_SECONDS;
}

function getThemeHtmlCacheUrl(parsedTheme, filename) {
  const ttl = getThemeHtmlWorkerCacheTtl(parsedTheme);
  return `${parsedTheme.cacheBase}/${filename}?ttl=${ttl}`;
}

const missingAssets = new Map();
const MISS_TTL = 60_000;
let nextThemePurge = 0;

async function purgeThemeHtmlWorkerCache(parsedTheme) {
  if (!parsedTheme || isCommitRef(parsedTheme.ref)) return;
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (!cache || typeof cache.delete !== 'function' || Date.now() < nextThemePurge) return;
  nextThemePurge = Date.now() + MISS_TTL;
  await Promise.all([
    cache.delete(new Request(getThemeHtmlCacheUrl(parsedTheme, 'index.html'), { method: 'GET' })).catch(() => {}),
    cache.delete(new Request(getThemeHtmlCacheUrl(parsedTheme, 'admin.html'), { method: 'GET' })).catch(() => {}),
    cache.delete(new Request(`${parsedTheme.cacheBase}/index.html`, { method: 'GET' })).catch(() => {}),
    cache.delete(new Request(`${parsedTheme.cacheBase}/admin.html`, { method: 'GET' })).catch(() => {})
  ]);
}

function getThemeAssetBrowserCacheControl(parsedTheme) {
  if (isCommitRef(parsedTheme.ref)) {
    return IMMUTABLE_ASSET_CACHE_CONTROL;
  }
  return `public, max-age=${THEME_ASSET_CACHE_TTL_SECONDS}`;
}

function getCookie(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  for (const part of cookie.split(';')) {
    const [key, ...valueParts] = part.trim().split('=');
    if (key === name) {
      return valueParts.join('=');
    }
  }
  return '';
}

function getPreviewThemeUrlFromCookie(request) {
  const value = getCookie(request, PREVIEW_COOKIE) || getCookie(request, LEGACY_PREVIEW_COOKIE);
  if (!value) return '';
  try {
    return normalizeThemeUrl(decodeURIComponent(value));
  } catch (_) {
    return '';
  }
}

function getAdminPreviewThemeUrlFromCookie(request) {
  const value = getCookie(request, PREVIEW_ADMIN_COOKIE) || getCookie(request, LEGACY_PREVIEW_ADMIN_COOKIE);
  if (!value) return '';
  try {
    return normalizeThemeUrl(decodeURIComponent(value));
  } catch (_) {
    return '';
  }
}

function buildPreviewCookie(request, themeUrl, cookieName = PREVIEW_COOKIE) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=${encodeURIComponent(themeUrl)}; Max-Age=${THEME_ASSET_CACHE_TTL_SECONDS}; Path=/; SameSite=Lax${secure}`;
}

function buildClearPreviewCookie(request, cookieName = PREVIEW_COOKIE) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
}

function appendClearPreviewCookies(headers, request, primaryName, legacyName) {
  headers.append('Set-Cookie', buildClearPreviewCookie(request, primaryName));
  if (legacyName) {
    headers.append('Set-Cookie', buildClearPreviewCookie(request, legacyName));
  }
}

const previewGrants = new WeakMap();
async function checkPreviewAuth(request, env, settings, theme, scope, asset = false) {
  const token = getCookie(request, PREVIEW_AUTH_COOKIE) || getCookie(request, LEGACY_PREVIEW_AUTH_COOKIE);
  if (token) {
    try {
      const grant = await verifyPreviewTicket(request, env, settings, theme, scope, decodeURIComponent(token), asset);
      if (grant?.assetToken) previewGrants.set(request, grant.assetToken);
      if (grant?.valid) return true;
    } catch { /* 无效票据仍可由正常管理会话独立鉴权。 */ }
  }
  return checkAuth(request, env, settings);
}

function getPreviewThemeUrlFromQuery(url) {
  if (!url.searchParams.has('theme_url')) return '';
  return normalizeThemeUrl(url.searchParams.get('theme_url'));
}

function getAdminPreviewThemeUrlFromQuery(url) {
  if (!url.searchParams.has('admin_theme_url')) return '';
  return normalizeThemeUrl(url.searchParams.get('admin_theme_url'));
}

function normalizeAssetPath(pathname, prefix = '/assets/') {
  if (!pathname.startsWith(prefix)) return '';
  const raw = pathname.slice(prefix.length);
  if (!raw) return '';

  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.includes('\\')) return '';
    const parts = decoded.split('/').filter(Boolean);
    if (parts.length === 0 || parts.some(part => part === '.' || part === '..')) return '';
    return parts.map(part => encodeURIComponent(part)).join('/');
  } catch (_) {
    return '';
  }
}

function normalizeThemeAssetUrls(html, assetPrefix = '/assets/') {
  return html.replace(/\b(src|href)=(["'])\.?\/?assets\//gi, `$1=$2${assetPrefix}`);
}

function stripBrowserCacheHeaders(response) {
  const headers = new Headers(response.headers);
  headers.delete('Cache-Control');
  headers.delete('CDN-Cache-Control');
  headers.delete('Pragma');
  headers.delete('Expires');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function fetchWithCache(rawUrl, contentType, workerCacheUrl, workerCacheTtl = THEME_ASSET_CACHE_TTL_SECONDS) {
  const cacheKey = new Request(workerCacheUrl || rawUrl, { method: 'GET' });
  const cache = typeof caches !== 'undefined' ? caches.default : null;

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return stripBrowserCacheHeaders(cached);
    }
  }

  const originResponse = await fetch(rawUrl, {
    headers: { 'User-Agent': 'CFSMX-Theme-Proxy' }
  });

  if (!originResponse.ok) {
    return new Response('Theme file not found', {
      status: originResponse.status,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
    });
  }

  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', `public, max-age=${workerCacheTtl}`);
  headers.set('CDN-Cache-Control', `public, max-age=${workerCacheTtl}`);
  headers.set('X-Content-Type-Options', 'nosniff');

  const etag = originResponse.headers.get('ETag');
  if (etag) headers.set('ETag', etag);

  const response = new Response(originResponse.body, {
    status: 200,
    headers
  });

  if (cache) {
    await cache.put(cacheKey, response.clone()).catch(() => {});
  }

  return stripBrowserCacheHeaders(response);
}

async function serveThemeAsset(request, themeUrl, prefix = '/assets/') {
  const parsedTheme = parseThemeUrl(themeUrl);
  const url = new URL(request.url);
  const assetPath = normalizeAssetPath(url.pathname, prefix);

  if (!parsedTheme || !assetPath) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
        [THEME_ASSET_HEADER]: '1'
      }
    });
  }

  const cacheKey = `${parsedTheme.cacheBase}/assets/${assetPath}`;
  const missing = () => new Response(null, {
    status: 404, headers: { [THEME_ASSET_HEADER]: '1', 'Cache-Control': 'no-store' }
  });
  if (missingAssets.get(cacheKey) > Date.now()) return missing();
  const response = await fetchWithCache(
    `${parsedTheme.rawBase}/assets/${assetPath}`,
    getContentType(assetPath),
    cacheKey,
    getThemeWorkerCacheTtl(parsedTheme)
  );
  if (response.status === 404) {
    missingAssets.delete(cacheKey);
    if (missingAssets.size >= 500) missingAssets.delete(missingAssets.keys().next().value);
    missingAssets.set(cacheKey, Date.now() + MISS_TTL);
    if (/\.(?:m?js|css)$/i.test(assetPath)) await purgeThemeHtmlWorkerCache(parsedTheme);
    return missing();
  }
  const headers = new Headers(response.headers);
  headers.set(THEME_ASSET_HEADER, '1');
  if (response.ok) {
    headers.set('Cache-Control', getThemeAssetBrowserCacheControl(parsedTheme));
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function loadThemeIndex(themeUrl) {
  const parsedTheme = parseThemeUrl(themeUrl);
  if (!parsedTheme) return null;

  const response = await fetchWithCache(
    `${parsedTheme.rawBase}/index.html`,
    'text/html;charset=UTF-8',
    getThemeHtmlCacheUrl(parsedTheme, 'index.html'),
    getThemeHtmlWorkerCacheTtl(parsedTheme)
  );

  if (!response.ok) return null;
  return normalizeThemeAssetUrls(await response.text(), '/assets/');
}

async function loadAdminThemeHtml(themeUrl, { requireAdminHtml = true, assetPrefix = '/assets/' } = {}) {
  const parsedTheme = parseThemeUrl(themeUrl);
  if (!parsedTheme) return null;

  const ttl = getThemeHtmlWorkerCacheTtl(parsedTheme);
  const adminRes = await fetchWithCache(
    `${parsedTheme.rawBase}/admin.html`,
    'text/html;charset=UTF-8',
    getThemeHtmlCacheUrl(parsedTheme, 'admin.html'),
    ttl
  );
  if (adminRes.ok) {
    return normalizeThemeAssetUrls(await adminRes.text(), assetPrefix);
  }

  if (requireAdminHtml) {
    return null;
  }

  const indexRes = await fetchWithCache(
    `${parsedTheme.rawBase}/index.html`,
    'text/html;charset=UTF-8',
    getThemeHtmlCacheUrl(parsedTheme, 'index.html'),
    ttl
  );
  if (!indexRes.ok) return null;
  return normalizeThemeAssetUrls(await indexRes.text(), assetPrefix);
}

function buildHtmlResponse(
  html,
  settings,
  request,
  env = {},
  previewThemeUrl = '',
  previewAdminThemeUrl = '',
  { isAdmin = false } = {}
) {
  const rendered = injectAppearanceSettings(html, settings, env, { isAdmin });
  const headers = new Headers({
    'Content-Type': 'text/html;charset=UTF-8',
    'Cache-Control': 'no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': rendered.csp
  });
  if (!rendered.allowFraming) {
    headers.set('X-Frame-Options', 'DENY');
  }

  const grant = previewGrants.get(request);
  if (grant) {
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    headers.append('Set-Cookie', PREVIEW_AUTH_COOKIE + '=' + encodeURIComponent(grant) +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + THEME_PREVIEW_AUTH_TTL_SECONDS + secure);
    headers.set('Cache-Control', 'private, no-store');
  }
  if (previewThemeUrl) {
    headers.append('Set-Cookie', buildPreviewCookie(request, previewThemeUrl, PREVIEW_COOKIE));
  } else if (getPreviewThemeUrlFromCookie(request)) {
    appendClearPreviewCookies(headers, request, PREVIEW_COOKIE, LEGACY_PREVIEW_COOKIE);
  }

  if (previewAdminThemeUrl) {
    headers.append('Set-Cookie', buildPreviewCookie(request, previewAdminThemeUrl, PREVIEW_ADMIN_COOKIE));
  } else if (getAdminPreviewThemeUrlFromCookie(request)) {
    appendClearPreviewCookies(headers, request, PREVIEW_ADMIN_COOKIE, LEGACY_PREVIEW_ADMIN_COOKIE);
  }

  return new Response(rendered.html, { headers });
}

function buildThemeIndexErrorResponse() {
  return new Response('Theme index.html is unavailable', {
    status: 502,
    headers: {
      'Content-Type': 'text/plain;charset=UTF-8',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function buildPreviewUnauthorizedResponse(request, isAsset = false) {
  const headers = new Headers({
    'Content-Type': 'text/plain;charset=UTF-8',
    'X-Content-Type-Options': 'nosniff'
  });
  appendClearPreviewCookies(headers, request, PREVIEW_COOKIE, LEGACY_PREVIEW_COOKIE);
  appendClearPreviewCookies(headers, request, PREVIEW_ADMIN_COOKIE, LEGACY_PREVIEW_ADMIN_COOKIE);

  if (isAsset) {
    headers.set(THEME_ASSET_HEADER, '1');
  }

  return new Response('Theme preview requires admin login', {
    status: 401,
    headers
  });
}

function resolveThemeUrlForAsset(request, settings) {
  const url = new URL(request.url);
  const queryThemeUrl = getPreviewThemeUrlFromQuery(url);
  if (queryThemeUrl) {
    return { themeUrl: isLegacyBuiltinEmeraldThemeUrl(queryThemeUrl) ? '' : queryThemeUrl, preview: true };
  }

  const cookieThemeUrl = getPreviewThemeUrlFromCookie(request);
  if (cookieThemeUrl) {
    return { themeUrl: isLegacyBuiltinEmeraldThemeUrl(cookieThemeUrl) ? '' : cookieThemeUrl, preview: true };
  }

  return {
    themeUrl: resolveEffectiveExternalThemeUrl(settings?.theme_url),
    preview: false
  };
}

function resolveAdminThemeForAsset(request, settings) {
  const url = new URL(request.url);
  const queryAdminThemeUrl = getAdminPreviewThemeUrlFromQuery(url);
  if (queryAdminThemeUrl) {
    return { themeUrl: isLegacyBuiltinEmeraldThemeUrl(queryAdminThemeUrl) ? '' : queryAdminThemeUrl, preview: true };
  }

  const cookieAdminThemeUrl = getAdminPreviewThemeUrlFromCookie(request);
  if (cookieAdminThemeUrl) {
    return { themeUrl: isLegacyBuiltinEmeraldThemeUrl(cookieAdminThemeUrl) ? '' : cookieAdminThemeUrl, preview: true };
  }

  const configured = resolveConfiguredAdminThemeUrl(settings);
  return {
    themeUrl: configured.themeUrl,
    preview: false
  };
}

function shouldUseBuiltinFrontend(path) {
  return path === '/admin' || path.startsWith('/admin/');
}

export async function serveFrontend(request, env, settings = null) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!settings) {
    settings = await loadSettings(env.DB);
  }

  if (request.method === 'GET' && path.startsWith('/admin/assets/')) {
    const resolvedAdmin = resolveAdminThemeForAsset(request, settings);
    if (!resolvedAdmin.themeUrl) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
      });
    }
    if (resolvedAdmin.preview && !await checkPreviewAuth(request, env, settings, resolvedAdmin.themeUrl, 'admin', true)) {
      return buildPreviewUnauthorizedResponse(request, true);
    }
    return serveThemeAsset(request, resolvedAdmin.themeUrl, '/admin/assets/');
  }

  if (request.method === 'GET' && path.startsWith('/assets/')) {
    const resolvedTheme = resolveThemeUrlForAsset(request, settings);
    if (!resolvedTheme.themeUrl) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
      });
    }
    if (resolvedTheme.preview && !await checkPreviewAuth(request, env, settings, resolvedTheme.themeUrl, 'visitor', true)) {
      return buildPreviewUnauthorizedResponse(request, true);
    }
    return serveThemeAsset(request, resolvedTheme.themeUrl, '/assets/');
  }

  const configuredThemeUrl = resolveEffectiveExternalThemeUrl(settings.theme_url);

  if (shouldUseBuiltinFrontend(path)) {
    const isEmergencyBypass = url.searchParams.get('adminTheme') === 'builtin';
    if (!isEmergencyBypass) {
      const rawPreviewAdminThemeUrl = getAdminPreviewThemeUrlFromQuery(url);
      if (rawPreviewAdminThemeUrl && !await checkPreviewAuth(request, env, settings, rawPreviewAdminThemeUrl, 'admin')) {
        return buildPreviewUnauthorizedResponse(request);
      }

      const previewAdminThemeUrl = isLegacyBuiltinEmeraldThemeUrl(rawPreviewAdminThemeUrl) ? '' : rawPreviewAdminThemeUrl;
      const configuredAdmin = resolveConfiguredAdminThemeUrl(settings);
      const effectiveAdminUrl = rawPreviewAdminThemeUrl ? previewAdminThemeUrl : configuredAdmin.themeUrl;
      const requireAdminHtml = rawPreviewAdminThemeUrl ? false : configuredAdmin.requireAdminHtml;

      if (effectiveAdminUrl) {
        const sharesVisitorAssets = !previewAdminThemeUrl && effectiveAdminUrl === configuredThemeUrl;
        const assetPrefix = sharesVisitorAssets ? '/assets/' : '/admin/assets/';
        const adminHtml = await loadAdminThemeHtml(effectiveAdminUrl, {
          requireAdminHtml,
          assetPrefix
        });
        if (adminHtml) {
          return buildHtmlResponse(adminHtml, settings, request, env, '', previewAdminThemeUrl, { isAdmin: true });
        }
      }
    }

    const files = await loadFrontendFiles(env);
    const html = files['dashboard.html'];
    if (html) {
      return buildHtmlResponse(html, settings, request, env, '', '', { isAdmin: true });
    }
    return new Response('Frontend not available. Please build the frontend first with `npm run build:frontend`.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
    });
  }

  const rawPreviewThemeUrl = getPreviewThemeUrlFromQuery(url);
  if (rawPreviewThemeUrl && !await checkPreviewAuth(request, env, settings, rawPreviewThemeUrl, 'visitor')) {
    return buildPreviewUnauthorizedResponse(request);
  }

  const previewThemeUrl = isLegacyBuiltinEmeraldThemeUrl(rawPreviewThemeUrl) ? '' : rawPreviewThemeUrl;
  const effectiveThemeUrl = rawPreviewThemeUrl ? previewThemeUrl : configuredThemeUrl;

  if (effectiveThemeUrl) {
    const themeHtml = await loadThemeIndex(effectiveThemeUrl);
    if (themeHtml) {
      return buildHtmlResponse(themeHtml, settings, request, env, previewThemeUrl);
    }
    return buildThemeIndexErrorResponse();
  }

  const files = await loadFrontendFiles(env);
  const html = files['dashboard.html'];

  if (html) {
    return buildHtmlResponse(html, settings, request, env);
  }

  return new Response('Frontend not available. Please build the frontend first with `npm run build:frontend`.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
  });
}
