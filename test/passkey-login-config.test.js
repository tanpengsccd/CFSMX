import test from 'node:test'
import assert from 'node:assert/strict'
import { canPreparePasskey, canUsePasskeys, createPasskeyLoginOptions } from '../src/frontend/utils/passkeyLogin.js'
import { readFileSync } from 'node:fs'

test('迟到的旧站点挑战无法覆盖新站点，切站同步清理登录上下文', async () => {
  let resolve
  const options = createPasskeyLoginOptions(() => new Promise(done => { resolve = done }))
  const pending = options.prepare()
  options.clear()
  resolve({ challengeId: 'old' })
  assert.equal(await pending, null)
  assert.equal(options.take(), null)
  const login = readFileSync(new URL('../src/frontend/components/admin/AdminLoginView.vue', import.meta.url), 'utf8')
  assert.match(login, /getCachedSiteConfigs\(\)\?\.\[selectedApiIndex.value\]/)
  assert.match(login, /watch\(.*selectedApiIndex.value.*resetLogin.*flush: 'sync'/)
  assert.match(login, /options.clear\(\)/)
  assert.match(login, /canPreparePasskey\(config\)/)
})

test('配置异常、缺项或任一 Turnstile 启用时禁止预取挑战', () => {
  for (const data of [null, {}, { turnstile_enabled: false }, { turnstile_enabled: 'unknown', turnstile_login_enabled: false },
    { turnstile_enabled: false, turnstile_login_enabled: true }, { turnstile_enabled: 'true', turnstile_login_enabled: 'false' }]) {
    assert.equal(canPreparePasskey(data), false)
  }
  assert.ok(canPreparePasskey({ turnstile_enabled: false, turnstile_login_enabled: 'false' }))
})

test('Passkey 登录与管理均遵守后端 HTTPS 或 HTTP localhost 同源约束', () => {
  for (const [url, expected] of [
    ['https://panel.example.com', true], ['http://panel.example.com', false],
    ['http://localhost:8787', true], ['http://127.0.0.1:8787', false]
  ]) {
    const location = new URL(url)
    const context = { PublicKeyCredential: class {}, location }
    assert.equal(canUsePasskeys(url, context), expected)
    assert.equal(canUsePasskeys('https://api.example.com', context), false)
    assert.equal(canUsePasskeys(url, { location }), false)
  }
})
