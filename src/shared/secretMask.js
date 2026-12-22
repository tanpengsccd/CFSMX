// 共享首尾脱敏与哨兵识别模块（前后端零依赖共用）
// 统一保护管理端与 REST/MCP 接口不回传明文密钥，并在保存/检测时自动回退 D1 原值。

export const SECRET_MASK_ELLIPSIS = '\u2022\u2022\u2022\u2022'; // '••••'
export const SHORT_SECRET_MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'; // '••••••'
export const LEGACY_SECRET_MASK = '***configured***';

export const ADMIN_SECRET_FIELDS = Object.freeze([
  'static_visitor_put_token',
  'cloudflare_token',
  'turnstile_secret_key',
  'tg_bot_token',
  'notification_webhook_url',
  'notification_webhook_headers',
  'cf_dns_token',
  'cf_waf_token',
  'app_password'
]);

/**
 * 判断输入是否为掩码哨兵（兼容历史 '***configured***' 及新首尾脱敏 '••••' 模式）。
 * 命中哨兵时写入接口跳过覆写并保留 D1 原值，检测/测试接口回退 D1 原值。
 */
export function isSecretMaskSentinel(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  return trimmed === LEGACY_SECRET_MASK || trimmed.includes(SECRET_MASK_ELLIPSIS);
}

/**
 * 首尾真脱敏预览：
 * - 空值 / 非字符串 -> ''
 * - len <= 8 -> '••••••'
 * - 9 <= len <= 15 -> `${s.slice(0, 2)}••••${s.slice(-2)}`
 * - len >= 16:
 *   - 若含 http(s)/smtp 等协议前缀（协议部分 <= 8 字符），返回 `${scheme}••••${s.slice(-4)}`
 *   - 否则返回 `${s.slice(0, 4)}••••${s.slice(-4)}`
 */
export function maskSecretPreview(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  if (s === LEGACY_SECRET_MASK) return SHORT_SECRET_MASK;
  if (s.includes(SECRET_MASK_ELLIPSIS)) return s;
  if (s.length <= 8) return SHORT_SECRET_MASK;
  if (s.length <= 15) {
    return `${s.slice(0, 2)}${SECRET_MASK_ELLIPSIS}${s.slice(-2)}`;
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*:\/\/)/i.exec(s);
  if (schemeMatch && schemeMatch[1].length <= 8) {
    return `${schemeMatch[1]}${SECRET_MASK_ELLIPSIS}${s.slice(-4)}`;
  }
  return `${s.slice(0, 4)}${SECRET_MASK_ELLIPSIS}${s.slice(-4)}`;
}

/**
 * 计算密钥的不可逆指纹（Web Crypto SHA-256 前 16 位十六进制），仅用于缓存一致性比对。
 */
export async function computeSecretFingerprint(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const bytes = new TextEncoder().encode(s);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}
