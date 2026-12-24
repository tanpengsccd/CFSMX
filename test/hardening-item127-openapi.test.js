import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { apiV1Routes, handleApiV1Request } from '../src/handlers/apiV1.js';
import { buildOpenApiSpec } from '../src/services/openapiSpec.js';
import { initDatabase } from '../src/database/schema.js';
import { saveSiteOptions } from '../src/utils/settings.js';

const { paths } = buildOpenApiSpec();
const operations = Object.entries(paths).flatMap(([path, methods]) =>
  Object.keys(methods).map(method => method.toUpperCase() + ' ' + path));
const json = item => item.content['application/json'].schema;
const path = suffix => paths['/api/v1/' + suffix];

test('OpenAPI 与 REST 分发白名单双向一致，别名独立且文档计数同步', () => {
  const actual = Object.entries(apiV1Routes).flatMap(([route, methods]) =>
    methods.map(method => method + ' /api/v1' + route));
  assert.deepEqual(operations.sort(), actual.sort());
  const ids = Object.values(paths).flatMap(methods => Object.values(methods).map(op => op.operationId));
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(path('openapi.json').get.security, []);
  const guide = readFileSync(new URL('../docs/AI-MCP.md', import.meta.url), 'utf8');
  assert.ok(guide.includes(Object.keys(paths).length + ' 条路径、' + operations.length + ' 个操作'));
  for (const [suffix, a, b] of [
    ['servers/order', 'put', 'post'], ['servers/{id}/ddns', 'put', 'patch'],
    ['servers/{id}', 'patch', 'put'], ['settings', 'patch', 'put']
  ]) {
    assert.deepEqual(path(suffix)[a].requestBody, path(suffix)[b].requestBody);
    assert.deepEqual(path(suffix)[a].responses, path(suffix)[b].responses);
  }
  const inputs = suffix => json(path(suffix).post.requestBody).properties;
  assert.equal(inputs('usage').cloudflare_token.writeOnly, true);
  assert.equal(inputs('cloudflare/token-check').persist.default, false);
  assert.equal(inputs('backup/import').includeCustomCode.default, false);
  for (const [suffix, keys] of Object.entries({
    provision: ['hosts', 'bucket', 'jurisdiction', 'edgeTtlSec'],
    rollback: ['restoreWorkerMode'], 'sync-assets': ['buildHash', 'offset', 'limit', 'force'],
    push: ['offset', 'includeHistory', 'includeArchive']
  })) {
    const operation = path('static-visitor/' + suffix).post;
    const fields = json(operation.requestBody).properties;
    assert.equal(fields.dryRun.default, false);
    for (const key of keys) assert.ok(fields[key]?.type || fields[key]?.oneOf, key);
    const data = json(operation.responses[200]).properties.data;
    assert.ok(data.properties?.zones || data.oneOf?.every(branch => branch.properties.success));
    assert.ok(json(operation.responses[422]).properties.error.properties.code);
    if (data.properties?.zones) assert.deepEqual(json(operation.responses[409]).properties.error.properties.code.enum, ['settings_conflict']);
  }
  assert.equal(inputs('static-visitor/sync-assets').limit.default, 16);
  assert.equal(inputs('static-visitor/push').includeHistory.default, true);
});

test('逐项请求真实 REST 路由，未知方法拦截，静态预检透传管辖区并拒绝非法值', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'], cf: false });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  await initDatabase(DB);
  const key = 'demo_token_placeholder';
  const env = { DB, API_SECRET: key, MCP_API_KEY: key,
    ASSETS: { fetch: async () => Response.json({ buildHash: 'demo', files: [] }) } };
  const call = (method, route, body) => handleApiV1Request(new Request('https://panel.example.com' + route, {
    method, headers: { 'X-API-Key': key }, body
  }), env);
  const account = { id: 'a'.repeat(32) };
  const jurisdictions = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/r2/')) {
      jurisdictions.push(options.headers['cf-r2-jurisdiction']);
      return new Response(null, { status: 404 });
    }
    const name = searchParams.get('name');
    const result = pathname.endsWith('/zones') && name === 'example.com' ? [{ id: 'demo', name, account }]
      : pathname.endsWith('/entrypoint') ? { rules: [] } : [];
    return Response.json({ success: true, result });
  });
  for (const operation of operations) {
    const [method, template] = operation.split(' ');
    const url = template.replace('{id}', 'demo');
    // 写请求使用非法 JSON 拦在业务写入之前，数据库升级仅触及本地空库。
    const result = await call(method, url, method === 'GET' ? undefined : '{');
    assert.notEqual(result.status, 405, operation);
    if (result.status === 404) assert.notEqual((await result.json()).error.code, 'not_found', operation);
    assert.ok(result.status < 500 || url.endsWith('/themes'), operation + ' ' + result.status);
  }
  assert.equal((await call('DELETE', '/api/v1/servers/order')).status, 405);
  assert.equal((await call('GET', '/api/v1/servers/demo/unknown')).status, 404);
  await saveSiteOptions(DB, { is_public: 'true', visitor_host_mode: 'dedicated',
    visitor_only_hosts: 'status.example.com', cloudflare_token: key, cloudflare_account_id: account.id });
  const preview = jurisdiction => call('POST', '/api/v1/static-visitor/provision', JSON.stringify({ dryRun: true, jurisdiction }));
  const valid = await preview('eu');
  assert.equal(valid.status, 200, await valid.clone().text());
  assert.equal((await valid.json()).data.jurisdiction, 'eu');
  const invalid = await preview('invalid');
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, 'invalid_static_r2_jurisdiction');
  // 旧发布记录缺管辖区时也不能借新入参绕过回退。
  await DB.prepare("INSERT INTO settings(key,value) VALUES ('static_visitor_status',?)")
    .bind(JSON.stringify({ publishedHosts: ['status.example.com'] })).run();
  const conflict = await preview('eu');
  assert.equal(conflict.status, 422);
  assert.equal((await conflict.json()).error.code, 'rollback_required');
  assert.deepEqual(jurisdictions, ['eu']);
});
