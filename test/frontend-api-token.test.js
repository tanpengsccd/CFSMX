import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { compileScript, parse } from 'vue/compiler-sfc'
import { computed, nextTick, ref } from 'vue'
import { resolveAdminEntryUrl } from '../src/frontend/utils/adminEntryUrl.js'
import { parseTokenPrefill, buildTokenUrls, copyTextToClipboard, buildConsumedTokenQuery } from '../src/frontend/utils/adminApi.js'

test('只有显式创建 Token 的深链才填入授权范围', () => {
  const query = { tab: 'api_tokens', action: 'create_token', scope: 'full', name: '示例' }
  for (const action of [undefined, 'api_token_create', ['create_token']]) {
    assert.equal(parseTokenPrefill({ ...query, action }), null)
  }
  const url = resolveAdminEntryUrl({ pathname: '/admin', search: '?' + new URLSearchParams(query) })
  const restored = Object.fromEntries(new URLSearchParams(url.split('?')[1]))
  assert.deepEqual(parseTokenPrefill(restored), { name: '示例', scope: 'full' })
  assert.deepEqual(buildConsumedTokenQuery(restored, 1), { tab: 'apiMcp', apiIndex: '1' })
})

test('panel URLs exclude admin path and query, clipboard writes exact values', async t => {
  const root = 'https://panel.example.com'
  const urls = buildTokenUrls(new URL(root + '/admin#/admin?tab=api_tokens').origin)
  assert.deepEqual(urls, { root, rest: root + '/api/v1/servers', mcp: root + '/mcp', openapi: root + '/api/v1/openapi.json' })
  const copied = []
  const clipboard = { writeText: async text => copied.push(text) }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } })
  globalThis.window = { location: new URL(root) }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.navigator
    if (previous) Object.defineProperty(globalThis, 'navigator', previous)
  })
  const values = [...Object.values(urls), 'demo_token_placeholder']
  for (const value of values) assert.equal(await copyTextToClipboard(value), true)
  assert.deepEqual(copied, values)
  clipboard.writeText = async () => { throw new Error('denied') }
  let removed = false
  globalThis.document = {
    createElement: () => ({ style: {}, setAttribute() {}, select() {} }),
    body: { appendChild() {}, removeChild() { removed = true } },
    execCommand: () => false
  }
  assert.equal(await copyTextToClipboard(root), false)
  assert.equal(removed, true)
})

test('完整权限提示、密码聚焦和签发验密', async t => {
  const source = fs.readFileSync(new URL('../src/frontend/components/admin/AdminApiMcpView.vue', import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  assert.match(source, /v-if="newScope === 'full'"[^>]*amber.*fullScopeWarning/)
  assert.match(source, /ref="passwordInput" id="api-token-password"/)
  assert.match(source, /:locked="!newName.trim\(\) \|\| !issuePassword"/)
  const compiled = compileScript(descriptor, { id: 'api-token-test' }).content
  const setup = new Function('deps', `
    const { computed, ref, nextTick, buildTokenUrls, adminPost } = deps
    const useSettingFocus = () => {}, CollapsibleSection = {}, Icon = {}, LockedControlGuard = {}, SegmentedControl = {}
    const onMounted = () => {}, watch = () => {}, t = key => key, showAdminToast = () => {}
    const getApiBaseByIndex = () => 'https://panel.example.com', copyTextToClipboard = () => {}
    ${compiled.replace(/^import .* from .*$/gm, '').replace('export default', 'return')}
  `)
  const calls = []
  const component = setup({ computed, ref, nextTick, buildTokenUrls, adminPost: async data => {
    calls.push(data)
    return { data: { success: true } }
  } })
  let emitted = 0
  const props = { prefill: { name: 'uTools CFSMX', scope: 'full' }, apiIndex: 0 }
  const state = component.setup(props, { expose() {}, emit: () => emitted++ })
  assert.equal(state.addresses.value.find(([label]) => label === 'OpenAPI 3.1')?.[1],
    'https://panel.example.com/api/v1/openapi.json')
  let focused = 0
  state.nameInput.value = {}
  state.passwordInput.value = { focus() { focused++ }, scrollIntoView() { focused++ } }
  await state.applyPrefill()
  assert.equal(focused, 2)
  assert.equal(emitted, 1)
  await state.issueToken()
  assert.equal(calls.length, 0)
  state.issuePassword.value = 'demo_token_placeholder'
  await state.issueToken()
  assert.deepEqual(calls[0], { action: 'api_token_create', name: 'uTools CFSMX', scope: 'full',
    expires_in_days: 90, password: 'demo_token_placeholder' })
  assert.equal(state.issuePassword.value, '')
})
