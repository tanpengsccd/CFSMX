import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.join(rootDir, 'src/frontend')

function walkFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) results.push(...walkFiles(full))
    else results.push(full)
  }
  return results
}

const ALLOWED_VISITOR_API_PATHS = new Set([
  '/api/config',
  '/api/servers',
  '/api/server',
  '/api/history/all',
  '/api/history/archive',
  '/api/ws',
  '/api/theme_options'
])

const ALLOWED_ADMIN_ONLY_API_PATHS = new Set([
  '/api/upload',
  '/api/v1/settings',
  '/api/v1/maintenance/upgrade-db',
  '/api/v1/maintenance/clear-history',
  '/api/v1/servers', // Copyable endpoint for API clients in the admin console
  '/api/v1/openapi.json'
])

function isAdminModulePath(relPath) {
  const norm = relPath.replace(/\\/g, '/')
  return norm === 'src/frontend/utils/adminApi.js' ||
    norm === 'src/frontend/views/AdminConsole.vue' ||
    norm.startsWith('src/frontend/components/admin/')
}

test('Gen-2 compliance: visitor modules stay strictly clean of admin APIs & no setInterval polling anywhere', () => {
  const files = walkFiles(srcDir)
  const foundApiPaths = new Set()
  const forbiddenMatches = []

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    const rel = path.relative(rootDir, file)
    const isAdminFile = isAdminModulePath(rel)

    // Collect every /api/... path literal (strip trailing punctuation from prose comments)
    const apiMatches = (content.match(/\/api\/[a-zA-Z0-9_./-]+/g) || []).map(m => m.replace(/\.+$/, ''))
    for (const m of apiMatches) {
      // 游客域隔离说明列出 404 路径，不发起请求。
      if (m === '/api/v1' && /^src\/frontend\/components\/admin\/locales\/(zh|en)\.js$/.test(rel)) continue
      foundApiPaths.add(m)
      const ok = ALLOWED_VISITOR_API_PATHS.has(m) || (isAdminFile && ALLOWED_ADMIN_ONLY_API_PATHS.has(m))
      assert.ok(ok, `Disallowed API path "${m}" found in ${rel}`)
    }

    // Never allow setInterval polling anywhere in src/frontend/
    if (content.includes('setInterval(')) {
      forbiddenMatches.push(`${rel}: contains "setInterval("`)
    }

    // Visitor modules must never embed admin endpoints or actions directly
    if (!isAdminFile) {
      for (const bad of ['/admin/api', '/updateDatabase', '/clearHistory', 'save_settings']) {
        if (content.includes(bad)) {
          forbiddenMatches.push(`${rel}: visitor file contains "${bad}"`)
        }
      }
    }
  }

  assert.deepEqual(forbiddenMatches, [], `Forbidden patterns found:\n${forbiddenMatches.join('\n')}`)
  for (const required of ALLOWED_VISITOR_API_PATHS) {
    assert.ok(foundApiPaths.has(required), `Missing required visitor endpoint ${required}`)
  }
})

test('访客模块不静态引入后台界面、词典或 API，仅在管理模式挂载导航', () => {
  for (const file of walkFiles(srcDir)) {
    if (isAdminModulePath(path.relative(rootDir, file)) || !/\.(js|vue)$/.test(file)) continue
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source, /^\s*(?:import|export)\s+(?:[^'"();]*?\s+from\s+)?['"][^'"]*\/(?:admin\/|adminApi\.js|AdminConsole\.vue)/m, file)
  }
  for (const [file, name] of [
    ['App.vue', 'AdminSidebar'],
    ['App.vue', 'SettingsCommandPalette'],
    ['components/AppHeader.vue', 'AdminBreadcrumb']
  ]) {
    const source = fs.readFileSync(path.join(srcDir, file), 'utf8')
    assert.match(source, new RegExp('const ' + name + ' = defineAsyncComponent\\(\\(\\) => import\\('))
    assert.match(source, new RegExp('<' + name + '\\s+v-if="showAdminChrome"'))
  }
})

test('Gen-2 compliance: footer attribution, visibilitychange, built-in entry and Pages workflow', () => {
  const footer = fs.readFileSync(path.join(srcDir, 'components/AppFooter.vue'), 'utf8')
  assert.ok(footer.includes('https://github.com/tanpengsccd/CFSMX'))
  assert.ok(footer.includes('Powered by'))
  assert.ok(footer.includes('CFSMX'))

  const visibility = fs.readFileSync(path.join(srcDir, 'composables/useVisibilityLifecycle.js'), 'utf8')
  assert.ok(visibility.includes('visibilitychange'))

  const build = fs.readFileSync(path.join(rootDir, 'scripts/build.js'), 'utf8')
  assert.ok(build.includes('dashboard.html'))
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8')
  assert.match(html, /name="cfsmx-theme-gen" content="2"/)
  const workflow = fs.readFileSync(path.join(rootDir, '.github/workflows/deploy-github-page.yml'), 'utf8')
  assert.ok(workflow.includes('build:github-page'))
  assert.ok(workflow.includes('dist'))
  assert.equal(workflow.includes('--force'), false)
  assert.equal(workflow.includes('push -f'), false)
})
