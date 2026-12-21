import assert from 'node:assert/strict'
import test from 'node:test'
import { parseQuery } from 'vue-router'
import { resolveNormalizedAdminEntryTarget } from '../src/frontend/utils/adminEntryUrl.js'
import {
  buildAdminRouteQuery, buildConsumedTokenQuery, buildTokenUrls,
  copyTextToClipboard, parseTokenPrefill, resolveAdminTab
} from '../src/frontend/utils/adminApi.js'

test('admin entry and login route sync preserve the token request until the form consumes it', () => {
  const search = '?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSMX&apiIndex=1'
  const target = resolveNormalizedAdminEntryTarget('/admin', search, '')
  assert.equal(target, '/admin#/admin' + search)
  const query = parseQuery(target.slice(target.indexOf('?')))
  const tab = resolveAdminTab(query.tab)
  assert.equal(tab, 'apiMcp')
  const synced = buildAdminRouteQuery(query, { tab, apiIndex: 1 })
  assert.deepEqual(synced, { ...query, tab })
  assert.deepEqual(parseTokenPrefill(synced), { name: 'uTools CFSMX', scope: 'read' })
  const consumed = buildConsumedTokenQuery(synced, 1)
  assert.deepEqual(consumed, { tab, apiIndex: '1' })
  assert.equal(parseTokenPrefill(consumed), null)
})

test('token prefill requires the exact action and defaults ambiguous input to read only', () => {
  const q = { tab: 'api_tokens', action: 'create_token' }
  for (const invalid of [{ tab: 'settings' }, { edit: '1' }, { action: ['create_token'] }, { action: null }]) {
    assert.equal(parseTokenPrefill({ ...q, ...invalid }), null)
  }
  for (const scope of [undefined, 'FULL', 'admin', ['full', 'read']]) {
    assert.deepEqual(parseTokenPrefill({ ...q, name: ['a', 'b'], scope }), { name: 'uTools CFSMX', scope: 'read' })
  }
  assert.deepEqual(parseTokenPrefill({ ...q, name: ' \n<>\u202e ', scope: 'full' }), { name: 'uTools CFSMX', scope: 'full' })
  assert.equal(parseTokenPrefill({ ...q, name: ' <测试>\t' + '🌱'.repeat(80) }).name, '测试' + '🌱'.repeat(62))
})

test('each panel URL copies exactly, including a nonstandard port', async t => {
  const origin = 'https://panel.example.com:8443'
  const urls = buildTokenUrls(origin)
  assert.deepEqual(urls, { root: origin, rest: origin + '/api/v1/servers', mcp: origin + '/mcp', openapi: origin + '/api/v1/openapi.json' })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete globalThis.navigator
  })
  const copied = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { clipboard: { writeText: async value => copied.push(value) } }
  })
  for (const url of Object.values(urls)) assert.equal(await copyTextToClipboard(url), true)
  assert.deepEqual(copied, Object.values(urls))
  assert.equal(await copyTextToClipboard(''), false)
})
