import assert from 'node:assert/strict'
import test from 'node:test'
import en from '../src/frontend/locales/en.js'
import zh from '../src/frontend/locales/zh.js'
import { adminLogin, loginErrorKey } from '../src/frontend/utils/adminApi.js'
import { exchangeTurnstileToken, loadSiteConfigsOnce, resetConfigCache } from '../src/frontend/utils/api.js'
import { getStandaloneUrl } from '../src/frontend/utils/embed.js'
import { http, registerTurnstileChallengeHandler } from '../src/frontend/utils/http.js'
import {
  clearStoredTurnstile,
  getStoredTurnstileToken,
  getStoredTurnstileVerified,
  loadTurnstileScript,
  setStoredTurnstileToken,
  setStoredTurnstileVerified
} from '../src/frontend/utils/turnstile.js'

const origin = 'https://monitor.example.com'
const second = 'https://embed.example.com'
const config = { turnstile_enabled: true, verified: false }

function replaceGlobal(t, name, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else delete globalThis[name]
  })
}

function setup(t, bases, handler) {
  const calls = []
  replaceGlobal(t, 'window', { value: { __APP_API_BASES__: bases } })
  replaceGlobal(t, 'fetch', { value: async (url, { headers, method }) => {
    calls.push({ url, headers, method })
    return handler(calls.length, headers)
  } })
  t.after(() => {
    resetConfigCache()
    registerTurnstileChallengeHandler(null)
  })
  return calls
}

function storage() {
  const values = new Map()
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
}

test('login keeps 401/403 JSON, resets JWT without redirect or visitor challenge, and tolerates HTML', async t => {
  const local = storage()
  replaceGlobal(t, 'localStorage', { value: local })
  local.setItem('jwt_token', 'old')
  let challenges = 0
  registerTurnstileChallengeHandler(() => challenges++)
  const responses = [
    Response.json({ error: 'invalidCredentials', code: 401, message: 'invalid' }, { status: 401 }),
    Response.json({ error: 'verificationFailed', code: 'expired' }, { status: 403 }),
    new Response('<html>', { status: 401 }),
    new Response(null, { status: 403 })
  ]
  setup(t, [origin], () => responses.shift())
  const first = await adminLogin({})
  assert.equal(first.error, 'invalidCredentials')
  assert.equal(first.message, 'invalid')
  assert.equal(first.status, 401)
  assert.equal(first.code, 401)
  assert.equal(local.getItem('jwt_token'), null)
  const failed = await adminLogin({})
  assert.equal(failed.error, 'verificationFailed')
  assert.equal(failed.code, 'expired')
  assert.equal(failed.status, 403)
  assert.equal(failed.message, null)
  assert.equal(failed.needsTurnstile, true)
  assert.equal((await adminLogin({})).error, 'Unauthorized')
  assert.equal((await adminLogin({})).error, 'Forbidden')
  assert.equal(challenges, 0)
})

test('password and Passkey errors select bilingual login messages', () => {
  for (const [error, chinese, english] of [
    ['invalidCredentials', '用户名或密码错误', 'Invalid username or password'],
    ['missingCredentials', '请输入用户名和密码', 'Please enter username and password'],
    ['verificationFailed', '人机验证未通过或已过期，请重新完成验证', 'Turnstile verification failed or expired. Please verify again.']
  ]) {
    for (const passkey of [false, true]) {
      const key = loginErrorKey({ error, status: 401 }, passkey)
      assert.equal(zh[key], chinese)
      assert.equal(en[key], english)
      assert.equal(loginErrorKey({ code: error }, passkey), key)
    }
  }
  assert.equal(loginErrorKey({ status: 401, error: 'Unauthorized' }), 'invalidCredentials')
  assert.equal(loginErrorKey({ status: 401 }, true), 'adminPasskeyFailed')
  assert.equal(loginErrorKey({ status: 401, error: 'accessDenied' }), 'adminLoginFailed')
  assert.equal(loginErrorKey({ status: 403 }), 'verificationFailed')
  assert.equal(loginErrorKey({ needsTurnstile: true }, true), 'verificationFailed')
})

test('blocked storage supports one exchange, subsequent authenticated reads and bounded stale recovery', async t => {
  for (const name of ['sessionStorage', 'localStorage']) {
    replaceGlobal(t, name, { get() { throw new DOMException('blocked', 'SecurityError') } })
  }
  const base = origin + '/blocked'
  const calls = setup(t, [base], n => {
    if (n === 3) return Response.json({ turnstile_verified: 'issued' })
    if (n === 5 || n === 6) return Response.json({ error: 'verificationFailed' }, { status: 403 })
    return Response.json(config)
  })
  let challenges = 0
  registerTurnstileChallengeHandler(() => challenges++)
  await Promise.all([loadSiteConfigsOnce(), loadSiteConfigsOnce()])
  setStoredTurnstileToken('once', base)
  await http.getByIndex('/api/servers')
  assert.equal(calls[1].headers['X-Turnstile-Token'], undefined)
  const first = exchangeTurnstileToken(0, 'once')
  const duplicate = exchangeTurnstileToken(0, 'once')
  assert.equal(first, duplicate)
  assert.equal(await first, true)
  assert.equal(await exchangeTurnstileToken(0, 'once'), false)
  assert.equal(calls[2].method, 'GET')
  assert.equal(calls[2].url, base + '/api/config')
  assert.equal(calls[2].headers['X-Turnstile-Token'], 'once')
  assert.equal(getStoredTurnstileToken(base), '')
  assert.equal(getStoredTurnstileVerified(base), 'issued')
  await http.getByIndex('/api/servers')
  assert.equal(calls[3].headers['X-Turnstile-Verified'], 'issued')
  resetConfigCache()
  const [result] = await loadSiteConfigsOnce()
  assert.equal(result.status, 403)
  assert.equal(calls[4].headers['X-Turnstile-Verified'], 'issued')
  assert.equal(calls[5].headers['X-Turnstile-Verified'], undefined)
  assert.equal(calls.filter(c => c.headers['X-Turnstile-Token']).length, 1)
  assert.equal(calls.length, 6)
  assert.equal(challenges, 0)
  assert.equal(getStoredTurnstileVerified(base), '')
})

test('legacy verified ticket on admin bootstrap is migrated, rejected and removed before one clean retry', async t => {
  const local = storage()
  const session = storage()
  replaceGlobal(t, 'localStorage', { value: local })
  replaceGlobal(t, 'sessionStorage', { value: session })
  local.setItem('turnstile_verified', 'expired')
  local.setItem('turnstile_token', 'abandoned')
  const base = origin + '/legacy'
  const calls = setup(t, [base], n => n === 1 ? new Response(null, { status: 403 }) : Response.json(config))
  const [result] = await loadSiteConfigsOnce()
  assert.equal(result.status, 200)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].headers['X-Turnstile-Verified'], 'expired')
  assert.equal(calls[0].headers['X-Turnstile-Token'], undefined)
  assert.equal(calls[1].headers['X-Turnstile-Verified'], undefined)
  assert.equal(local.values.size, 0)
  assert.equal(session.values.size, 0)
})

test('scoped memory and both stores isolate origins and proxy paths, including failed exchanges', async t => {
  const stores = [storage(), storage()]
  replaceGlobal(t, 'localStorage', { value: stores[0] })
  replaceGlobal(t, 'sessionStorage', { value: stores[1] })
  stores[0].setItem('turnstile_verified', 'unknown-owner')
  const bases = [origin + '/one', origin + '/two', second]
  const calls = setup(t, bases, n => {
    if (n === 4) return Response.json({ turnstile_verified: 'two' })
    if (n === 5) return new Response(null, { status: 403 })
    return Response.json(config)
  })
  await loadSiteConfigsOnce()
  assert.ok(calls.every(c => !c.headers['X-Turnstile-Verified']))
  setStoredTurnstileVerified('one', 'https://MONITOR.example.com:443/one/')
  setStoredTurnstileToken('pending', bases[1])
  setStoredTurnstileToken('other', second)
  assert.equal(await exchangeTurnstileToken(2, 'pending'), false)
  assert.equal(await exchangeTurnstileToken(1, 'pending'), true)
  assert.equal(calls[3].url, bases[1] + '/api/config')
  assert.equal(getStoredTurnstileToken(second), 'other')
  assert.equal(await exchangeTurnstileToken(2, 'other'), false)
  assert.equal(getStoredTurnstileToken(second), '')
  await http.getAll('/api/servers')
  assert.deepEqual(calls.slice(5).map(c => c.headers['X-Turnstile-Verified']), ['one', 'two', undefined])
  for (const store of stores) {
    assert.deepEqual([...store.values.values()].sort(), ['one', 'two'])
  }
  clearStoredTurnstile(bases[1])
  assert.equal(getStoredTurnstileVerified(bases[0]), 'one')
  assert.equal(getStoredTurnstileVerified(bases[1]), '')
})

test('quota and removal failures cannot resurrect stale memory tickets or turn permission errors into challenges', async t => {
  const base = second + '/quota'
  const denied = () => { throw new DOMException('full', 'QuotaExceededError') }
  for (const name of ['sessionStorage', 'localStorage']) {
    replaceGlobal(t, name, { value: { getItem: () => 'old', setItem: denied, removeItem: denied } })
  }
  setup(t, [base], () => Response.json({ error: 'accessDenied' }, { status: 403 }))
  let challenges = 0
  registerTurnstileChallengeHandler(() => challenges++)
  setStoredTurnstileVerified('new', base)
  const res = await http.getByIndex('/api/servers')
  assert.equal(res.needsTurnstile, false)
  assert.equal(challenges, 0)
  assert.equal(getStoredTurnstileVerified(base), 'new')
  clearStoredTurnstile(base)
  assert.equal(getStoredTurnstileVerified(base), '')
})

test('standalone links discard search, hash, credentials and reject unsafe schemes', () => {
  const location = new URL(second + '/app/?embed=1&key=value#/admin?private=value')
  assert.equal(getStandaloneUrl(location), second + '/app/')
  assert.equal(getStandaloneUrl(location, true), second + '/app/#/admin')
  const withCreds = new URL('https://user:demo_token_placeholder@embed.example.com/app/?token=1#/admin?k=v')
  assert.equal(getStandaloneUrl(withCreds), 'https://embed.example.com/app/')
  assert.equal(getStandaloneUrl({ href: 'javascript:alert(1)', origin: 'null', pathname: '' }), '')
  assert.equal(getStandaloneUrl({ href: 'data:text/html,<h1>x</h1>', origin: 'null', pathname: '' }), '')
  assert.equal(getStandaloneUrl({ href: 'about:srcdoc', origin: 'null', pathname: 'srcdoc' }), '')
  assert.equal(getStandaloneUrl(null), '')
})

test('stale verified ticket is cleared when /api/config returns 200 with verified: false', async t => {
  const local = storage()
  const session = storage()
  replaceGlobal(t, 'localStorage', { value: local })
  replaceGlobal(t, 'sessionStorage', { value: session })
  const base = origin + '/stale200'
  setStoredTurnstileVerified('stale-ticket', base)
  const calls = setup(t, [base], () => Response.json({ turnstile_enabled: true, verified: false }))
  const [result] = await loadSiteConfigsOnce()
  assert.equal(result.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers['X-Turnstile-Verified'], 'stale-ticket')
  assert.equal(getStoredTurnstileVerified(base), '')
  assert.equal(local.values.size, 0)
  assert.equal(session.values.size, 0)
})

test('failed script load can be retried', async t => {
  replaceGlobal(t, 'window', { value: {} })
  let attempt = 0
  replaceGlobal(t, 'document', { value: {
    createElement: () => ({ remove() {} }),
    head: { appendChild(script) {
      if (++attempt === 1) script.onerror()
      else {
        window.turnstile = {}
        script.onload()
      }
    } }
  } })
  await assert.rejects(loadTurnstileScript())
  assert.equal(await loadTurnstileScript(), window.turnstile)
  assert.equal(attempt, 2)
})

test('a late visitor 403 cannot revoke a newer ticket or challenge a different site', async t => {
  const bases = [origin + '/current', second + '/current']
  const challenged = []
  registerTurnstileChallengeHandler(index => challenged.push(index))
  setup(t, bases, () => Response.json({ error: 'verificationFailed' }, { status: 403 }))
  setStoredTurnstileVerified('first', bases[0])
  setStoredTurnstileVerified('previous', bases[1])
  const late = http.getByIndex('/api/servers', 1)
  setStoredTurnstileVerified('current', bases[1])
  await late
  assert.deepEqual(challenged, [])
  assert.equal(getStoredTurnstileVerified(bases[1]), 'current')
  await http.getByIndex('/api/servers', 1)
  assert.deepEqual(challenged, [1])
  assert.equal(getStoredTurnstileVerified(bases[1]), '')
  assert.equal(getStoredTurnstileVerified(bases[0]), 'first')
})

test('a config 403 without a verified header never retries or re-enters the visitor gate', async t => {
  const calls = setup(t, [second + '/private'], () => Response.json({ error: 'accessDenied' }, { status: 403 }))
  let challenges = 0
  registerTurnstileChallengeHandler(() => challenges++)
  const [result] = await loadSiteConfigsOnce()
  assert.equal(result.error, 'accessDenied')
  assert.equal(calls.length, 1)
  assert.equal(challenges, 0)
})
