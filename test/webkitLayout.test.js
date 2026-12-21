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
  assert.doesNotMatch(css, /container\s*:\s*dashboard\s*\/\s*inline-size|@media\s*\(width\s*</)
  assert.doesNotMatch(css, /\.emerald-header-blur\s*\{[^}]*translateZ/)
  assert.match(css, /\.emerald-surface\s*\{[^}]*background-color: var\(--card\);\s*background-color: color-mix/)
  assert.match(css, /\.cf-table-header\s*\{[^}]*background: var\(--muted\);\s*background: color-mix/)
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
  assert.match(css, /\.cf-select\[data-latency-window-select\]\s*\{[^}]*height: 28px;[^}]*font-size: 16px;/)
  assert.match(css, /\.cf-latency-window\s*\{[^}]*min-height: 44px;/)
  for (const source of [dashboard, component('NodeList'), component('admin/EditServerModal'), component('admin/BatchEditModal')]) {
    const selects = source.match(/<select\b[^>]*>/g)
    assert.ok(selects?.length)
    for (const tag of selects) assert.match(tag, /class="[^"]*\bcf-select\b/)
  }
})

test('phone sizing stays separate from coarse tablet layout and compact touch targets', () => {
  const phone = css.split('@media (max-width: 767.98px) {')[1]?.split('\n}')[0]
  assert.match(phone, /\.cf-dashboard, \.cf-header-inner \{ --cf-gutter: 12px;/)
  assert.match(phone, /\.cf-dashboard \{ padding-block: 8px;/)
  assert.match(component('AppHeader'), /px-3 [^"]*md:px-4/)
  assert.match(component('AppFooter'), /px-3 [^"]*md:px-4/)
  assert.match(phone, /textarea, select\s*\{[^}]*font-size: 16px;/)
  const exempt = phone.match(/:not\(\.cf-status, [^{]*\{\s*min-inline-size: 44px;\s*min-block-size: 44px;/)?.[0]
  for (const key of ['.cf-window', '.cf-chip-btn', '[role="switch"]', '[data-host]', '.cf-expand', '[data-latency-window-select]']) {
    assert.ok(exempt?.includes(key), key)
  }
  assert.match(css, /\[role="switch"\]::after\s*\{[^}]*inset: -14px -8px;/)
  assert.match(component('NodeList'), /role="switch"[^>]*h-4 w-7/)
  assert.match(css, /\[data-col="name"\]\s*\{[^}]*min-width: 0;[^}]*overflow: hidden;/)
  assert.match(css, /:is\(button, a\):is\(\.cf-status, \.cf-window, \.cf-chip-btn\)::after\s*\{[^}]*height: 44px;/)
  assert.match(css, /\.cf-chips::-webkit-scrollbar\s*\{\s*display: none;/)
  assert.match(component('NodeExpansion'), /class="cf-window /)
})

test('安全区、短屏吸顶与 WebKit 横滑遮罩不依赖尺寸容器', () => {
  assert.match(css, /\.cf-dashboard, \.cf-header-inner\s*\{[^}]*env\(safe-area-inset-left[^}]*env\(safe-area-inset-right/)
  assert.match(css, /@media \(max-height: 480px\)[\s\S]*?\.cf-filterbar \{ position: static;/)
  assert.match(dashboard, /getComputedStyle\(bar\)\.position === 'sticky' \? bar\.getBoundingClientRect\(\)\.height : 0/)
  assert.match(css, /-webkit-mask-image: ([^;]+);\s*mask-image: \1;/)
  assert.match(css, /\[data-table-header\]\s*\{[^}]*scrollbar-width: none;/)
  assert.match(css, /\[data-table-header\]::-webkit-scrollbar\s*\{\s*display: none;/)
  assert.match(component('NodeList'), /maxWidth: containerWidth \? containerWidth \+ 'px' : '100%'/)
})

test('触控不触发悬浮提示，键盘仍可使用焦点提示', () => {
  const tip = component('ui/HoverTooltip')
  assert.match(tip, /inline-flex min-w-0 max-w-full/)
  assert.match(tip, /pointerType === 'touch'/)
  assert.match(tip, /matchMedia\('\(hover: none\)'\)/)
  assert.match(tip, /@pointerenter="onEnter"/)
  assert.match(tip, /@focusin="onEnter"/)
  assert.doesNotMatch(tip, /@mouseenter/)
})

test('卡片标题与延迟柱使用显式宽度，流量进度条由外层分配剩余宽度', () => {
  const card = component('NodeCard')
  const probe = component('CarrierSparklineCell')
  const metrics = component('NodeMetrics')
  assert.match(card, /data-host class="block w-full min-w-0/)
  assert.match(card, /shrink-0 text-right"[^>]*>\s*<span class="cf-status whitespace-nowrap"/)
  assert.match(css, /\.cf-card\s*\{[^}]*-webkit-tap-highlight-color: transparent;/)
  assert.match(css, /\.cf-probes\s*\{[^}]*repeat\(3, minmax\(0, 1fr\)\)/)
  assert.match(probe, /cf-probe block w-full min-w-0/)
  assert.match(probe, /auto-cols-fr grid-flow-col[^>]*h-2'[\s\S]*min-h-\[2px\]/)
  assert.match(probe, /whitespace-nowrap[^>]*>\s*<span>\{\{ livePing \}\}/)
  assert.doesNotMatch(metrics, /<ProgressBar[^>]*flex-1/)
  assert.match(metrics, /m\.tags\.length" class="[^"]*basis-24/)
  assert.match(metrics, /whitespace-nowrap[^>]*>\s*<span>\{\{ r\.label \}\}/)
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
    component('admin/EditServerModal'), component('admin/AdminSettingsView'), component('PerformancePopover'),
    component('admin/AdminSidebar')]) {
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
