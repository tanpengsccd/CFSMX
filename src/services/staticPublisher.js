import {
  STATIC_VISITOR_DEFAULTS,
  validateStaticPatch,
  fail,
  r2Disabled,
  r2Message,
} from '../shared/staticVisitor.js';
import { isSecretMaskSentinel } from '../shared/secretMask.js';
export function bucketPath(sys) {
  if (
    !/^[a-f0-9]{32}$/i.test(sys.cloudflare_account_id) ||
    !sys.cloudflare_token ||
    isSecretMaskSentinel(sys.cloudflare_token)
  )
    fail('missing_credentials');
  return (
    '/accounts/' +
    sys.cloudflare_account_id +
    '/r2/buckets/' +
    encodeURIComponent(sys.static_visitor_r2_bucket)
  );
}
export function r2Headers(sys) {
  const j = sys.static_visitor_r2_jurisdiction;
  return {
    Authorization: 'Bearer ' + sys.cloudflare_token,
    ...(['eu', 'us'].includes(j) ? { 'cf-r2-jurisdiction': j } : {}),
  };
}
export async function upstreamError(res) {
  const errors = await res.json().catch(() => null);
  if (r2Disabled(errors?.errors)) fail('r2_not_enabled', r2Message);
  const first = errors?.errors?.[0];
  const code = [401, 403].includes(res.status) ? 'token_missing_r2_permission'
    : res.status === 429 ? 'rate_limited' : res.status === 404 ? 'bucket_not_found' : 'upstream_error';
  // 只返回已知类别，避免上游回显凭据、账户或域名。
  const category = /conflict|already (exists|in use|bound)/i.test(first?.message) || res.status === 409
    ? 'domain_conflict' : code;
  throw Object.assign(new Error(code), { code, details: {
    status: res.status, cfCode: Number.isSafeInteger(first?.code) ? first.code : null, category,
  } });
}
export function createStaticPublisher(settings, fetcher = fetch) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  validateStaticPatch({}, sys);
  const base = 'https://api.cloudflare.com/client/v4' + bucketPath(sys) + '/objects';
  async function request(method, key, body, contentType) {
    if (key.split('/').some((p) => !p || p === '.' || p === '..')) fail('invalid_key');
    const path = key.split('/').map(encodeURIComponent).join('/');
    const headers = r2Headers(sys);
    if (contentType) headers['Content-Type'] = contentType;
    let res;
    try {
      res = await fetcher(base + '/' + path, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      fail('network_error');
    }
    if (method === 'GET' && res.status === 404) return null;
    if (!res.ok) await upstreamError(res);
    if (method === 'GET') return res.json().catch(() => fail('invalid_object'));
    await res.body?.cancel();
  }
  return {
    getObject: (key) => request('GET', key),
    putObject: (key, body, type = 'application/json') => request('PUT', key, body, type),
  };
}
