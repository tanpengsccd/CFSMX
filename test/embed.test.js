import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isAdminEmbedBlocked,
  parseEmbedParams,
  resolvePostMessageTargetOrigin
} from '../src/frontend/utils/embed.js'

test('parseEmbedParams reads embed and theme from route query, search, or hash query', () => {
  assert.deepEqual(parseEmbedParams({ embed: '1', theme: 'dark' }, null), {
    embed: true,
    theme: 'dark'
  })
  assert.deepEqual(
    parseEmbedParams({}, { search: '', hash: '#/server/abc?embed=1&theme=light' }),
    { embed: true, theme: 'light' }
  )
  assert.deepEqual(
    parseEmbedParams({}, { search: '?embed=true&theme=invalid', hash: '#/server/abc' }),
    { embed: true, theme: '' }
  )
  assert.deepEqual(
    parseEmbedParams({}, { search: '', hash: '#/server/abc' }),
    { embed: false, theme: '' }
  )
})

test('isAdminEmbedBlocked stops /#/admin hash-route bypass unless explicitly allowlisted', () => {
  // Non-embedded or non-admin routes are unaffected
  assert.equal(isAdminEmbedBlocked({ embedded: false, isAdminRoute: true, adminEmbedOrigins: [] }), false)
  assert.equal(isAdminEmbedBlocked({ embedded: true, isAdminRoute: false, adminEmbedOrigins: [] }), false)

  // Embedded /#/admin with empty admin allowlist is always blocked
  assert.equal(
    isAdminEmbedBlocked({
      embedded: true,
      isAdminRoute: true,
      adminEmbedOrigins: [],
      parentOrigin: 'https://panel.example.com'
    }),
    true
  )

  // Embedded /#/admin with mismatched parent or hidden referrer is blocked
  assert.equal(
    isAdminEmbedBlocked({
      embedded: true,
      isAdminRoute: true,
      adminEmbedOrigins: ['https://ops.example.com'],
      parentOrigin: 'https://panel.example.com'
    }),
    true
  )
  assert.equal(
    isAdminEmbedBlocked({
      embedded: true,
      isAdminRoute: true,
      adminEmbedOrigins: ['https://ops.example.com'],
      parentOrigin: ''
    }),
    true
  )

  // Matching parent origin in admin allowlist is permitted
  assert.equal(
    isAdminEmbedBlocked({
      embedded: true,
      isAdminRoute: true,
      adminEmbedOrigins: ['https://ops.example.com'],
      parentOrigin: 'https://ops.example.com'
    }),
    false
  )
})

test('resolvePostMessageTargetOrigin strictly uses allowlisted origin', () => {
  assert.equal(
    resolvePostMessageTargetOrigin({
      allowedOrigins: ['https://panel.example.com', 'https://ops.example.com'],
      parentOrigin: 'https://panel.example.com'
    }),
    'https://panel.example.com'
  )
  assert.equal(
    resolvePostMessageTargetOrigin({
      allowedOrigins: ['https://panel.example.com'],
      parentOrigin: ''
    }),
    'https://panel.example.com'
  )
  assert.equal(
    resolvePostMessageTargetOrigin({
      allowedOrigins: ['https://panel.example.com'],
      parentOrigin: 'https://evil.example.com'
    }),
    'https://panel.example.com'
  )
  assert.equal(
    resolvePostMessageTargetOrigin({
      allowedOrigins: [],
      parentOrigin: 'https://evil.example.com'
    }),
    ''
  )
})
