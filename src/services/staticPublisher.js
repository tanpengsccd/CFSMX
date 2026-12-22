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
export async function upstreamError(res, r2) {
  const errors = r2 ? await res.json().catch(() => null) : null;
  if (r2 && r2Disabled(errors?.errors)) fail('r2_not_enabled', r2Message);
  if ([401, 403].includes(res.status)) fail(r2 ? 'token_missing_r2_permission' : 'put_unauthorized');
  if (res.status === 429) fail('rate_limited');
  if (res.status === 404 && r2) fail('bucket_not_found');
  fail('upstream_error');
}
export function createStaticPublisher(settings, fetcher = fetch) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  validateStaticPatch({}, sys);
  const r2 = sys.static_visitor_provider === 'r2';
  const base = r2
    ? 'https://api.cloudflare.com/client/v4' + bucketPath(sys) + '/objects'
    : sys.static_visitor_put_base_url.replace(/\/+$/, '');
  if (!base) fail('invalid_put_url');
  async function request(method, key, body, contentType) {
    if (key.split('/').some((p) => !p || p === '.' || p === '..')) fail('invalid_key');
    const path = key.split('/').map(encodeURIComponent).join('/');
    const headers = r2 ? r2Headers(sys) : { 'X-CFSMX-Key': key };
    if (!r2) {
      const name = sys.static_visitor_put_auth_header,
        token = sys.static_visitor_put_token;
      if (token)
        headers[name] = /^authorization$/i.test(name) && !token.includes(' ') ? 'Bearer ' + token : token;
    }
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
    if (!res.ok) await upstreamError(res, r2);
    if (method === 'GET') return res.json().catch(() => fail('invalid_object'));
    await res.body?.cancel();
  }
  return {
    getObject: (key) => request('GET', key),
    putObject: (key, body, type = 'application/json') => request('PUT', key, body, type),
  };
}
