import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ADMIN_ENTRY_URL,
  alignAdminHashPosition,
  isAdminPath,
  normalizeAdminEntryUrl,
  resolveAdminEntryUrl
} from '../src/frontend/utils/adminEntryUrl.js'

// 复刻 vue-router createCurrentLocation 的 hash 分支（vue-router.mjs:16-26、283-288），
// 用来断言归一化后的地址确实被 hash history 解析成后台路由 —— 这正是本次修复依赖的机制。
// 返回值是 vue-router 拿到的原始 location 字符串（含 query），随后才由它拆成 path/query。
const resolveHashLocation = (href) => {
  const url = new URL(`https://monitor.example${href}`)
  const base = `${url.pathname}${url.search}#`
  const hashPos = base.indexOf('#')
  assert.ok(hashPos > -1)
  const slicePos = url.hash.includes(base.slice(hashPos)) ? base.slice(hashPos).length : 1
  let pathFromHash = url.hash.slice(slicePos)
  if (pathFromHash[0] !== '/') pathFromHash = `/${pathFromHash}`
  return pathFromHash
}

const currentUrl = ({ pathname, search = '', hash = '' }) => `${pathname}${search}${hash}`

test('直接写入后台 hash 后退再取消可向前恢复，常规历史和访客页不改位置', () => {
  const saved = []
  const history = {
    location: '/admin?tab=settings', state: { position: 3 },
    replace(url) { saved.push([url, this.state.position]) }
  }
  alignAdminHashPosition(history, { state: null })
  assert.equal(history.state.position - 3, 1)
  alignAdminHashPosition(history, { state: { position: 4 } })
  history.location = '/server/1'
  alignAdminHashPosition(history, { state: null })
  assert.deepEqual(saved, [['/admin?tab=settings', 4]])
})

test('后台入口归一化只在 /admin 前缀生效', () => {
  assert.equal(isAdminPath('/admin'), true)
  assert.equal(isAdminPath('/admin/'), true)
  assert.equal(isAdminPath('/admin/api'), true)
  assert.equal(isAdminPath('/'), false)
  assert.equal(isAdminPath('/administrator'), false)
  assert.equal(isAdminPath('/repo/'), false)

  assert.equal(resolveAdminEntryUrl({ pathname: '/' }), null)
  assert.equal(resolveAdminEntryUrl({ pathname: '/', search: '?foo=1' }), null)
  assert.equal(resolveAdminEntryUrl({ pathname: '/', hash: '#/' }), null)
  assert.equal(resolveAdminEntryUrl({ pathname: '/', hash: '#/server/1?apiIndex=1' }), null)
  // Pages/子路径部署：后台走 /#/admin，不经过 /admin 入口
  assert.equal(resolveAdminEntryUrl({ pathname: '/repo/', hash: '#/admin' }), null)
})

test('/admin 与带查询参数的回跳都归一化为标准后台地址', () => {
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin/' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?foo=1' }), '/admin#/admin?foo=1')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?state=abc&redirect_url=%2Fadmin' }), '/admin#/admin?state=abc&redirect_url=%2Fadmin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?apiIndex=1' }), '/admin#/admin?apiIndex=1')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/' }), '/admin#/admin')
})

test('/admin 刷新保留可用的详情路由，未知路由回后台', () => {
  for (const hash of ['#/server/1', '#/server/1?apiIndex=1']) {
    assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash }), null)
  }
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/server' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/serverx/1' }), '/admin#/admin')
})

test('旧式 #admin 入口（第三方主题约定）被兼容并收敛到 #/admin', () => {
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#admin' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#admin?apiIndex=1' }), '/admin#/admin?apiIndex=1')
  // hash 与 search 同时存在时，search 补进 hash，不丢参数；hash 内已有 query 则不重复拼接
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?apiIndex=1', hash: '#admin' }), '/admin#/admin?apiIndex=1')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?apiIndex=1', hash: '#/admin?apiIndex=2' }), '/admin#/admin?apiIndex=2')
})

test('前缀相似的非后台 hash 不被误当成后台后缀（否则会拼出不存在的路由而白屏）', () => {
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/administrator' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#adminx' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/admin/' }), '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?apiIndex=1', hash: '#/administrator' }), '/admin#/admin?apiIndex=1')
})

test('已是标准形式时幂等，不再改写地址栏', () => {
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/admin' }), null)
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/admin?apiIndex=1' }), null)
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin', hash: '#/admin?foo=1' }), null)
})

test('归一化结果一律解析为 /admin 路由，且不再残留裸 query', () => {
  const cases = [
    { pathname: '/admin' },
    { pathname: '/admin', search: '?foo=1' },
    { pathname: '/admin', search: '?apiIndex=1', hash: '#admin' },
    { pathname: '/admin', hash: '#admin' },
    { pathname: '/admin', hash: '#admin?apiIndex=1' },
    { pathname: '/admin', hash: '#/admin?apiIndex=1' }
  ]

  for (const loc of cases) {
    const target = resolveAdminEntryUrl(loc) ?? currentUrl(loc)
    const hashIndex = target.indexOf('#')
    assert.ok(hashIndex > -1, `后台入口必须带 hash: ${target}`)
    const queryIndex = target.indexOf('?')
    // 归一化后地址栏不再有裸 query：hash history 会把 pathname+search 吞进 base，
    // 留在 search 里的 ?foo=1 之后清不掉
    if (queryIndex > -1) assert.ok(queryIndex > hashIndex, `query 必须在 hash 内: ${target}`)
    assert.match(resolveHashLocation(target), /^\/admin(\?|$)/, target)
  }
})

test('normalizeAdminEntryUrl 只在需要改写时 replaceState，且保留 null state', () => {
  const run = (loc) => {
    const calls = []
    globalThis.window = {
      location: { pathname: loc.pathname, search: loc.search || '', hash: loc.hash || '' },
      history: { replaceState: (state, _title, url) => calls.push({ state, url }) }
    }
    try {
      normalizeAdminEntryUrl()
    } finally {
      delete globalThis.window
    }
    return calls
  }

  assert.deepEqual(run({ pathname: '/admin', search: '?foo=1' }), [{ state: null, url: '/admin#/admin?foo=1' }])
  assert.deepEqual(run({ pathname: '/admin', hash: '#admin' }), [{ state: null, url: '/admin#/admin' }])
  assert.deepEqual(run({ pathname: '/admin', hash: '#/admin' }), [])
  assert.deepEqual(run({ pathname: '/admin', hash: '#/server/1' }), [])
  assert.deepEqual(run({ pathname: '/', hash: '#/' }), [])
})

test('非浏览器环境调用 normalizeAdminEntryUrl 不抛错', () => {
  assert.equal(ADMIN_ENTRY_URL, '/admin#/admin')
  assert.equal(resolveAdminEntryUrl({ pathname: '/admin' }), ADMIN_ENTRY_URL)
  assert.doesNotThrow(() => normalizeAdminEntryUrl())
})

test('旧安全入口保留账号索引并定位到合并后的防护区块', () => {
  for (const [hash, focus] of [['#security', 'sec_report'], ['#security#auto_discovery', 'auto_discovery'], ['#/admin#security#sec_report', 'sec_report']]) {
    assert.equal(resolveAdminEntryUrl({ pathname: '/admin', search: '?apiIndex=2', hash }),
      `${ADMIN_ENTRY_URL}?apiIndex=2&tab=settings&section=cloudflare&focus=${focus}`)
    assert.equal(resolveAdminEntryUrl({ pathname: '/', hash }), null)
  }
})
