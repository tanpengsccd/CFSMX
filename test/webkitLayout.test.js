import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import viteConfig from '../vite.config.js'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const css = read('src/frontend/styles/main.css')
const component = name => read('src/frontend/components/' + name + '.vue')
const dashboard = read('src/frontend/views/Dashboard.vue')

test('sticky surfaces keep both backdrop declarations in prefix-first order', () => {
  assert.match(css, /body\s*\{[^}]*overflow-x:\s*clip;/)
  for (const [selector, value] of [
    ['.emerald-surface', 'blur(10px)'],
    ['.emerald-header-blur', 'blur(12px)'],
    ['.perf-no-blur .emerald-header-blur', 'none !important']
  ]) {
    const block = css.split(selector + ' {')[1]?.split('}')[0]
    const declarations = block?.split(';').map(item => item.trim()).filter(item => item.includes('backdrop-filter'))
    assert.deepEqual(declarations, [`-webkit-backdrop-filter: ${value}`, `backdrop-filter: ${value}`], selector)
  }
  assert.match(css, /\.perf-no-blur \.emerald-header-blur\s*\{[^}]*background-color: var\(--card\)/)
})

test('select controls use the shared chevron and WebKit appearance reset', () => {
  assert.match(css, /\.cf-select\s*\{[^}]*-webkit-appearance: none;\s*appearance: none;[^}]*padding-right: 24px;[^}]*background-image:/)
  for (const source of [dashboard, component('NodeList'), component('admin/EditServerModal'), component('admin/BatchEditModal')]) {
    const selects = source.match(/<select\b[^>]*>/g)
    assert.ok(selects?.length)
    for (const tag of selects) assert.match(tag, /class="[^"]*\bcf-select\b/)
  }
})

test('phone sizing stays separate from coarse tablet layout and compact touch targets', () => {
  const phone = css.split('@media (width < 768px) {')[1]?.split('\n}')[0]
  assert.match(phone, /\.cf-dashboard \{ padding: 8px 12px;/)
  assert.match(component('AppHeader'), /px-3 [^"]*md:px-4/)
  assert.match(component('AppFooter'), /px-3 [^"]*md:px-4/)
  assert.match(phone, /textarea, select\s*\{[^}]*font-size: 16px;/)
  assert.match(phone, /:not\(\.cf-status, \.cf-window, \.cf-chip-btn\)[^{]*\{[^}]*min-block-size: 44px;/)
  assert.match(css, /:is\(button, a\):is\(\.cf-status, \.cf-window, \.cf-chip-btn\)::after\s*\{[^}]*height: 44px;/)
  assert.match(css, /\.cf-chips::-webkit-scrollbar\s*\{\s*display: none;/)
  assert.match(component('NodeExpansion'), /class="cf-window /)
})

test('icon-only controls center their local SVG without shrinking', () => {
  assert.match(component('PerformancePopover'), /inline-flex[^"]*items-center justify-center[^"]*"[^>]*>\s*<ControlIcon name="close"/)
  assert.match(dashboard, /shrink-0 items-center justify-center[^>]*@click="toggleSortDir"\s*>\s*<ControlIcon/)
  assert.match(component('AppHeader'), /<ControlIcon :name="themeMode"/)
  assert.match(component('AppHeader'), /<ControlIcon name="settings"/)
})

test('iOS viewport cover and dynamic height retain legacy viewport fallbacks', () => {
  assert.match(read('index.html'), /<meta name="viewport"[^>]*viewport-fit=cover/)
  assert.match(css, /min-height: 100vh;\s*min-height: 100dvh;/)
  for (const source of [read('src/frontend/App.vue'), component('AppHeader'), component('ui/ModalDialog'),
    component('admin/EditServerModal'), component('admin/AdminSettingsView')]) {
    assert.match(source, /(?:h-screen|\[[^\]]*\dvh[^\]]*\]) supports-\[height:100dvh\]:[^ "]*dvh/)
  }
})

test('Vite emits local font files and leaves non-font inlining to its default threshold', () => {
  const { assetsInlineLimit } = viteConfig.build
  for (const file of ['regular.woff', 'tiny.woff2', 'bold.WOFF2']) {
    assert.equal(assetsInlineLimit(file, Buffer.alloc(10)), false)
  }
  for (const file of ['small.svg', 'large.png', 'icon.woff2.svg']) {
    assert.equal(assetsInlineLimit(file, Buffer.alloc(10)), undefined)
  }
})

test('login subtitle and detail specs avoid cross-engine wrap drift', () => {
  const login = component('admin/AdminLoginView')
  assert.doesNotMatch(login, /\btext-balance\b/)
  assert.match(login, /<p class="[^"]*\bmax-w-\[260px\](?:\s|")[^"]*">\{\{\s*t\('adminLoginSubtitle'\)\s*\}\}<\/p>/)
  assert.match(component('ServerDetailContent'), /grid-cols-\[9em_minmax\(0,1fr\)\]/)
})
