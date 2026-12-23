import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { getD1DailyUsage } from '../src/handlers/admin.js';
import { snapshot } from '../src/frontend/utils/staticMode.js';

test('全仓源码禁止依赖 Workers 新版重定向兼容标志', () => {
  for (const file of readdirSync('src', { recursive: true })) {
    if (!/\.(?:[cm]?[jt]sx?|vue)$/.test(file)) continue;
    const source = readFileSync('src/' + file, 'utf8');
    assert.doesNotMatch(source, /\bredirect\b['"`]?\s*[:=]\s*['"`]error['"`]/, file);
  }
});

function workersFetch(t, respond) {
  return t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.redirect === 'error') throw new TypeError('Invalid redirect value');
    assert.equal(init.redirect, 'manual');
    return respond(url);
  });
}

test('旧版 Workers 下管理端、REST、MCP 实查均返回真实指标', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
  t.after(() => mf.dispose());
  const env = { DB: await mf.getD1Database('DB'), API_SECRET: crypto.randomUUID(), MCP_API_KEY: crypto.randomUUID() };
  await initDatabase(env.DB);
  const sys = { cloudflare_token: 'demo_token_placeholder', cloudflare_account_id: 'a'.repeat(32) };
  await saveSiteOptions(env.DB, sys);
  const token = await generateToken(env, await loadSiteSettings(env.DB));
  const call = async (path, body) => {
    const res = await worker.fetch(new Request('https://panel.example.com' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: path === '/admin/api' ? { Authorization: 'Bearer ' + token } : { 'X-API-Key': env.MCP_API_KEY }
    }), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    return res.json();
  };
  const request = workersFetch(t, () => Response.json({ data: { viewer: {
    accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 123 } }] }]
  } } }));
  assert.equal((await call('/admin/api', { action: 'd1_usage' })).usage.today.workersRequests, 123);
  assert.equal((await call('/api/v1/usage')).data.usage.today.workersRequests, 123);
  const { result } = await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'cfsmx_get_cloudflare_usage', arguments: {} } });
  assert.equal(JSON.parse(result.content[0].text).usage.today.workersRequests, 123);
  assert.equal(request.mock.callCount(), 3);
});

test('实查拒绝所有 3xx，不读取跳转正文或发起拆分重试', async t => {
  let status;
  const request = workersFetch(t, () => Response.json({ errors: [{ message: 'redirect' }] },
    { status, headers: { Location: 'https://example.com/' } }));
  for (status of [300, 301, 302, 303, 307, 308, 399]) {
    const result = await getD1DailyUsage('demo_token_placeholder', 'demo');
    assert.equal(result.issues[0].code, 'redirect');
    assert.equal(result.today.workersRequests, null);
  }
  assert.equal(request.mock.callCount(), 7);
});

test('静态快照拒绝 302 和浏览器不透明重定向', async t => {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (location) Object.defineProperty(globalThis, 'location', location);
    else delete globalThis.location;
  });
  globalThis.location = { origin: 'https://example.com' };
  const responses = [new Response(null, { status: 302 }), { type: 'opaqueredirect', status: 0 }];
  workersFetch(t, () => responses.shift());
  for (let i = 0; i < 2; i++) assert.equal((await snapshot('servers')).error, 'unexpected_redirect');
});
