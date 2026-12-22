export const STATIC_VISITOR_DEFAULTS = Object.freeze({
  static_visitor_enabled: 'false',
  static_visitor_mode: 'worker',
  static_visitor_provider: 'r2',
  static_visitor_r2_bucket: 'cfsmx-static-visitor',
  static_visitor_r2_jurisdiction: '',
  static_visitor_put_base_url: '',
  static_visitor_put_auth_header: 'Authorization',
  static_visitor_put_token: '',
  static_visitor_refresh_sec: '60',
  static_visitor_edge_ttl_sec: '30',
  static_visitor_history_enabled: 'true',
  static_visitor_history_batch_size: '4',
  static_visitor_last_config_hash: '',
});
export const STATIC_VISITOR_FIELDS = Object.freeze(Object.keys(STATIC_VISITOR_DEFAULTS));
export function fail(code, message = code) {
  throw Object.assign(new Error(message), { code });
}
export function validateStaticPatch(patch, sys) {
  delete patch.static_visitor_last_config_hash;
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...sys, ...patch };
  const get = (k) => cfg['static_visitor_' + k];
  for (const field of ['r2_bucket', 'put_base_url', 'put_auth_header', 'put_token']) {
    if (typeof get(field) !== 'string') fail('invalid_static_' + field);
  }
  for (const [key, allowed] of Object.entries({
    enabled: ['true', 'false'],
    mode: ['worker', 'static'],
    provider: ['r2', 'http_put'],
    history_enabled: ['true', 'false'],
    r2_jurisdiction: ['', 'eu', 'us'],
  })) {
    if (!allowed.includes(get(key))) fail('invalid_static_' + key);
  }
  for (const [key, min, max] of [
    ['refresh_sec', 30, 300],
    ['edge_ttl_sec', 10, 300],
    ['history_batch_size', 1, 8],
  ]) {
    const n = get(key);
    if (!/^\d+$/.test(n) || +n < min || +n > max) fail('invalid_static_' + key);
    if ('static_visitor_' + key in patch) patch['static_visitor_' + key] = String(+n);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(get('r2_bucket'))) fail('invalid_bucket');
  const header = get('put_auth_header');
  if (
    !/^[a-zA-Z0-9!#$%&'*+.^_|~-]+$/.test(header) ||
    /^(host|content-.*|connection|transfer-encoding|x-cfsmx-key)$/i.test(header) ||
    /[\r\n\0]/.test(get('put_token'))
  )
    fail('invalid_put_header');
  const base = get('put_base_url');
  if (base || (get('provider') === 'http_put' && get('enabled') === 'true')) {
    let u;
    try {
      u = new URL(base);
    } catch {
      fail('invalid_put_url');
    }
    if (
      !/^https?:\/\//i.test(base) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      /[?#]/.test(base) ||
      /[\r\n]/.test(base)
    )
      fail('invalid_put_url');
    if ('static_visitor_put_base_url' in patch)
      patch.static_visitor_put_base_url = u.href.replace(/\/+$/, '');
  }
  if (get('enabled') === 'true' && (cfg.is_public !== 'true' || get('mode') !== 'static'))
    fail('static_requires_public_mode');
}
export const r2Disabled = (errors) =>
  /10042|enable R2|subscription|onboarding|not enabled/i.test(JSON.stringify(errors));
export const r2Message =
  '当前账号尚未在 Cloudflare 控制台开通 R2，需绑定支付方式激活，10GB/100万写/1000万读免费层内 0 费用';
