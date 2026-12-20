import test from 'node:test'
import assert from 'node:assert/strict'
import { canPreparePasskey, createPasskeyLoginOptions } from '../src/frontend/utils/passkeyLogin.js'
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
