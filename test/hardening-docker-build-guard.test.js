import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import worker from '../src/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function createDockerContextEvaluator() {
  const lines = fs
    .readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))

  function globToRegExp(pattern) {
    const clean = pattern.replace(/\/+$/, '')
    const escaped = clean
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '__GLOBSTAR_SLASH__')
      .replace(/\*\*/g, '__GLOBSTAR__')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/__GLOBSTAR_SLASH__/g, '(?:.+/)?')
      .replace(/__GLOBSTAR__/g, '.*')
    return new RegExp(`^${escaped}$`)
  }

  function isExcludedPath(relPath) {
    const normalized = relPath.replace(/^\/+|\/+$/g, '')
    let excluded = false
    for (const line of lines) {
      const neg = line.startsWith('!')
      const pat = (neg ? line.slice(1) : line).replace(/^\/+/, '')
      const cleanPat = pat.replace(/\/+$/, '')
      const re = globToRegExp(pat)
      const prefixMatch = !/[*?]/.test(cleanPat) && normalized.startsWith(`${cleanPat}/`)
      if (re.test(normalized) || prefixMatch) {
        excluded = !neg
      }
    }
    return excluded
  }

  return function isIncludedInDockerContext(relPath) {
    const parts = relPath.split('/').filter(Boolean)
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (isExcludedPath(dir)) return false
    }
    return !isExcludedPath(relPath)
  }
}

test('Docker BuildKit .dockerignore 放行全部构建期 scripts/* 与入口依赖，且严格排除敏感与测试目录', () => {
  const isIncluded = createDockerContextEvaluator()

  // 1. 静态核查核心构建入口
  const requiredFiles = [
    'package.json',
    'package-lock.json',
    'index.html',
    'vite.config.js',
    'scripts/build.js',
    'scripts/local-icons.js',
    'scripts/visitor-manifest.js',
    'scripts/stage-agent-wrappers.js',
    'docker/build-worker.mjs',
    'docker/server.mjs',
    'src/index.js'
  ]
  for (const rel of requiredFiles) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), true, `missing required build file: ${rel}`)
    assert.equal(isIncluded(rel), true, `${rel} is required for Docker build but excluded by .dockerignore`)
  }

  // 2. 动态追踪 vite.config.js / scripts/build.js / docker/build-worker.mjs / docker/server.mjs 引用的全部本地脚本
  const buildEntryFiles = [
    'vite.config.js',
    'scripts/build.js',
    'docker/build-worker.mjs',
    'docker/server.mjs'
  ]
  for (const rel of buildEntryFiles) {
    const abs = path.join(REPO_ROOT, rel)
    const dir = path.dirname(abs)
    const code = fs.readFileSync(abs, 'utf8')
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)) {
      const resolved = path.relative(REPO_ROOT, path.resolve(dir, m[1])).replaceAll('\\', '/')
      if (fs.existsSync(path.join(REPO_ROOT, resolved))) {
        assert.equal(
          isIncluded(resolved),
          true,
          `${rel} imports ${resolved} which is excluded by .dockerignore`
        )
      }
      const dMts = resolved.replace(/\.mjs$/, '.d.mts')
      if (dMts !== resolved && fs.existsSync(path.join(REPO_ROOT, dMts))) {
        assert.equal(isIncluded(dMts), true, `declaration ${dMts} excluded by .dockerignore`)
      }
    }
  }

  // 3. 敏感信息、本地卷、测试与构建产物必须保持排除
  for (const excluded of ['.git', '.env', '.env.local', 'data', 'dist', 'docker/dist', 'node_modules', 'test', 'docs']) {
    assert.equal(isIncluded(excluded), false, `${excluded} must remain excluded by .dockerignore`)
  }
})

test('Cron scheduled() 遵循墙钟截止 AbortSignal 守卫且整点瞬态过期清理走索引零全表 SCAN', async (t) => {
  // 1. 零预算墙钟截止立即跳过所有 DB 查询
  let dbCalls = 0
  const mockDb = {
    prepare() {
      dbCalls++
      throw new Error('should not query DB after cron deadline')
    }
  }
  await worker.scheduled({ cron: '*/1 * * * *' }, { DB: mockDb, CRON_DEADLINE_MS: 0 }, {})
  await worker.scheduled({ cron: '0 * * * *' }, { DB: mockDb, CRON_DEADLINE_MS: 0 }, {})
  assert.equal(dbCalls, 0)

  // 2. 验证整点瞬态过期清理 SQL 在 SQLite EXPLAIN QUERY PLAN 下严格走索引、零全表 SCAN
  const sqlite = new DatabaseSync(':memory:')
  t.after(() => sqlite.close())
  sqlite.exec(`
    CREATE TABLE theme_preview_tickets (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE INDEX theme_preview_expiry ON theme_preview_tickets(expires);
    CREATE TABLE passkey_challenges (
      id TEXT PRIMARY KEY,
      challenge TEXT NOT NULL,
      kind TEXT NOT NULL,
      origin TEXT NOT NULL,
      session_hash TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX idx_passkey_challenges_expires_at ON passkey_challenges(expires_at);
  `)

  const plan1 = sqlite
    .prepare('EXPLAIN QUERY PLAN DELETE FROM theme_preview_tickets WHERE expires <= ?')
    .all(1000)
    .map(r => r.detail)
    .join('\n')
  assert.match(plan1, /USING (?:COVERING )?INDEX theme_preview_expiry/)
  assert.doesNotMatch(plan1, /SCAN theme_preview_tickets/)

  const plan2 = sqlite
    .prepare('EXPLAIN QUERY PLAN DELETE FROM passkey_challenges WHERE id IN (SELECT id FROM passkey_challenges WHERE expires_at < ? LIMIT 200)')
    .all(1000)
    .map(r => r.detail)
    .join('\n')
  assert.match(plan2, /USING (?:COVERING )?INDEX idx_passkey_challenges_expires_at/)
  assert.doesNotMatch(plan2, /SCAN passkey_challenges/)
})
