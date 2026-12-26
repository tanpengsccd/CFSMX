import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ref } from 'vue'
import {
  acquireBodyScrollLock,
  closeAllOverlayLayers,
  getBodyScrollLockCount,
  getOverlayStackDepth,
  overlayModalDepth,
  registerRouteOverlayCleanup,
  resetBodyScrollLockForTest
} from '../src/frontend/composables/useStackedModalLayer.js'
import { dismissAdminToast, showAdminToast, useAdminSession } from '../src/frontend/composables/useAdminSession.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const FRONTEND_DIR = path.join(REPO_ROOT, 'src/frontend')
const TEST_DIR = path.join(REPO_ROOT, 'test')

function walkFiles(dir, exts) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, exts))
    else if (exts.some(ext => entry.name.endsWith(ext))) out.push(full)
  }
  return out.sort()
}

function relFromRoot(absPath) {
  return path.relative(REPO_ROOT, absPath).replaceAll('\\', '/')
}

function stripHtmlComments(tpl) {
  return tpl.replace(/<!--[\s\S]*?-->/g, '')
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractTemplate(vueSource) {
  const start = vueSource.indexOf('<template')
  if (start < 0) return ''
  const openEnd = vueSource.indexOf('>', start)
  const end = vueSource.lastIndexOf('</template>')
  if (openEnd < 0 || end < 0 || end <= openEnd) return ''
  return vueSource.slice(openEnd + 1, end)
}

function extractScopedStyles(vueSource) {
  const blocks = []
  for (const m of vueSource.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi)) {
    if (/\bscoped\b/i.test(m[1])) blocks.push(m[2])
  }
  return blocks
}

const ALL_VUE_FILES = walkFiles(FRONTEND_DIR, ['.vue'])
const ALL_FRONTEND_CODE = walkFiles(FRONTEND_DIR, ['.vue', '.js'])

/* ============================================================================
 * 门禁 0: Design System 单一真源（.stitch/DESIGN.md · Verdant Core v1.3.0）
 * ============================================================================ */

test('QA 门禁 0: .stitch/DESIGN.md 为唯一设计真源且对齐 Verdant Core v1.3.0 与前端主题 Token', () => {
  const stitchDesign = path.join(REPO_ROOT, '.stitch/DESIGN.md')
  const legacyRootDesign = path.join(REPO_ROOT, 'DESIGN.md')
  assert.equal(fs.existsSync(stitchDesign), true, '缺少 .stitch/DESIGN.md')
  assert.equal(fs.existsSync(legacyRootDesign), false, '仓根旧 DESIGN.md 必须删除防双份漂移')

  const doc = fs.readFileSync(stitchDesign, 'utf8')
  assert.match(doc, /version:\s*1\.3\.0/)
  assert.match(doc, /Verdant Core/)
  assert.match(doc, /assets\/4131425679880826882/)
  assert.match(doc, /primary:\s*['"]#047857['"]/)
  assert.match(doc, /on-primary:\s*['"]#ffffff['"]/)
  assert.match(doc, /primary-dark:\s*['"]#10b981['"]/)
  assert.match(doc, /on-primary-dark:\s*['"]#04241a['"]/)

  const css = fs.readFileSync(path.join(FRONTEND_DIR, 'styles/main.css'), 'utf8')
  assert.match(css, /--primary:\s*#047857;/)
  assert.match(css, /--primary-foreground:\s*#ffffff;/)
  assert.match(css, /--background:\s*#fbfcfd;/)
  assert.match(css, /--border-control:\s*#828fa1;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--background:\s*#090c12;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--card:\s*#121720;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--popover:\s*#161c27;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--primary:\s*#10b981;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--primary-foreground:\s*#04241a;/)
  assert.match(css, /\.dark\s*\{[\s\S]*?--border-control:\s*#5c6c84;/)

  const agentsDoc = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8')
  assert.match(agentsDoc, /\.stitch\/DESIGN\.md/)
  assert.doesNotMatch(agentsDoc, /\[DESIGN\.md\]\(DESIGN\.md\)/)
})

/* ============================================================================
 * 门禁 1: 全仓 100% 零原生 <select> / <details> / <progress>（废除文件白名单）
 * ============================================================================ */

test('QA 门禁 1: 全仓 100% Vue 文件零原生 <select>、<details> 与 <progress>', () => {
  assert.ok(ALL_VUE_FILES.length >= 40, `expected >= 40 .vue files, got ${ALL_VUE_FILES.length}`)
  const selectHits = []
  const detailsHits = []
  const progressHits = []

  for (const abs of ALL_VUE_FILES) {
    const tpl = stripHtmlComments(extractTemplate(fs.readFileSync(abs, 'utf8')))
    if (/<select[\s>]/i.test(tpl)) selectHits.push(relFromRoot(abs))
    if (/<details[\s>]/i.test(tpl)) detailsHits.push(relFromRoot(abs))
    if (/<progress[\s>]/i.test(tpl)) progressHits.push(relFromRoot(abs))
  }

  assert.deepEqual(selectHits, [], `发现原生 <select>: ${selectHits.join(', ')}`)
  assert.deepEqual(detailsHits, [], `发现原生 <details>: ${detailsHits.join(', ')}`)
  assert.deepEqual(progressHits, [], `发现原生 <progress>: ${progressHits.join(', ')}`)
})

/* ============================================================================
 * 门禁 2: 全仓大容器折叠覆盖率与 CollapsibleSection 基线
 * ============================================================================ */

test('QA 门禁 2: CollapsibleSection 具备 0fr<->1fr、inert、展开态 overflow:visible，且管理端零裸大容器盲区', () => {
  const cs = fs.readFileSync(path.join(FRONTEND_DIR, 'components/admin/CollapsibleSection.vue'), 'utf8')
  assert.match(cs, /data-section-toggle/)
  assert.match(cs, /:aria-expanded="expanded"/)
  assert.match(cs, /:aria-controls="'body-' \+ id"/)
  assert.match(cs, /:inert="!expanded"/)
  assert.match(cs, /overflow-visible/)
  assert.match(cs, /data-overflow/)
  assert.match(cs, /storageKey/)
  assert.match(cs, /@reveal-setting="setOpen\(true\)"/)
  assert.match(cs, /name="summary"/)

  const css = fs.readFileSync(path.join(FRONTEND_DIR, 'styles/main.css'), 'utf8')
  assert.match(css, /\.cf-collapse-grid\s*\{[\s\S]*?grid-template-rows:\s*0fr;/)
  assert.match(css, /\.cf-collapse-grid\[data-open="true"\]\s*\{[\s\S]*?grid-template-rows:\s*1fr;/)
  assert.match(css, /\.cf-collapse-grid\[data-open="true"\]\[data-overflow="visible"\]\s*>\s*\.cf-collapse-inner\s*\{\s*overflow:\s*visible;\s*\}/)

  // 管理端视图全部大区必须通过 CollapsibleSection 或 IntegrationSwitch 折叠
  const adminViews = walkFiles(path.join(FRONTEND_DIR, 'components/admin'), ['.vue'])
  let totalCollapsible = 0
  const uncollapsibleSections = []
  for (const abs of adminViews) {
    const rel = relFromRoot(abs)
    const src = fs.readFileSync(abs, 'utf8')
    const tpl = stripHtmlComments(extractTemplate(src))
    totalCollapsible += (tpl.match(/<CollapsibleSection\b/g) || []).length
    if (rel.endsWith('CollapsibleSection.vue') || rel.endsWith('IntegrationSwitch.vue') || rel.endsWith('ServerDetailAdminPanel.vue')) continue
    if (/<section\b[^>]*class="[^"]*\brounded-xl\b/.test(tpl)) {
      uncollapsibleSections.push(rel)
    }
  }
  assert.ok(totalCollapsible >= 50, `expected >= 50 CollapsibleSection usages, got ${totalCollapsible}`)
  assert.deepEqual(uncollapsibleSections, [], `发现未折叠管理端大区块: ${uncollapsibleSections.join(', ')}`)
})

/* ============================================================================
 * 门禁 3: 全仓零 <style scoped> :global(...) 泄漏
 * ============================================================================ */

test('QA 门禁 3: 全仓 100% Vue SFC 的 <style scoped> 严格零 :global(...) 泄漏', () => {
  const violations = []
  for (const abs of ALL_VUE_FILES) {
    const src = fs.readFileSync(abs, 'utf8')
    for (const css of extractScopedStyles(src)) {
      if (/:global\s*\(/.test(stripCssComments(css))) {
        violations.push(relFromRoot(abs))
      }
    }
  }
  assert.deepEqual(violations, [], `以下 SFC 在 <style scoped> 中包含 :global(): ${violations.join(', ')}`)
})

/* ============================================================================
 * 门禁 4: 全仓 100% 零裸 Unicode UI 图标（含 NodeList.vue 与所有 JS/Vue）
 * ============================================================================ */

test('QA 门禁 4: 全仓 100% 前端源码严格零裸 Unicode UI 符号图标', () => {
  const rawUnicodeUiPattern = /[✓✔✕✗○●›↗ℹ⬡⚠▴▾▸▼▶⌃⌄🔒◉◡⧉⋯▤▣◷¤]/
  const violations = []
  for (const abs of ALL_FRONTEND_CODE) {
    const lines = fs.readFileSync(abs, 'utf8').split('\n')
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('<!--')) return
      if (rawUnicodeUiPattern.test(trimmed)) {
        violations.push(`${relFromRoot(abs)}:${idx + 1}: ${trimmed.slice(0, 100)}`)
      }
    })
  }
  assert.deepEqual(violations, [], `发现裸 Unicode UI 图标:\n${violations.join('\n')}`)
})

/* ============================================================================
 * 门禁 5: 辅助字号 >= 12px（全仓 HTML 工具类与主样式表）
 * ============================================================================ */

test('QA 门禁 5: 全仓业务辅助字号 >= 12px（禁 text-[9..11.5px] 与主样式 < 12px）', () => {
  const sub12Class = /\btext-\[(?:9|10|11)(?:\.\d+)?px\]/
  const violations = []
  for (const abs of ALL_FRONTEND_CODE) {
    const lines = fs.readFileSync(abs, 'utf8').split('\n')
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('<!--')) return
      if (sub12Class.test(trimmed)) {
        violations.push(`${relFromRoot(abs)}:${idx + 1}: ${trimmed.slice(0, 100)}`)
      }
    })
  }
  assert.deepEqual(violations, [], `发现 < 12px 字号类:\n${violations.join('\n')}`)

  const mainCss = fs.readFileSync(path.join(FRONTEND_DIR, 'styles/main.css'), 'utf8')
  const cssSub12 = [...stripCssComments(mainCss).matchAll(/font-size:\s*(9|10|11)(?:\.\d+)?px/g)]
  assert.equal(cssSub12.length, 0, `main.css 存在 < 12px 字号声明: ${cssSub12.map(m => m[0]).join(', ')}`)
})

/* ============================================================================
 * 门禁 6: Tier 1 确认弹窗边界（禁 window.confirm、增量开通必传 undoable: false、禁测试绕过 onConfirm）
 * ============================================================================ */

test('QA 门禁 6: 严禁原生 window.confirm，非破坏性增量开通显式 undoable: false，且测试严禁绕过弹窗直调 onConfirm()', () => {
  const windowConfirmHits = []
  for (const abs of ALL_FRONTEND_CODE) {
    const src = fs.readFileSync(abs, 'utf8')
    if (/\bwindow\.confirm\s*\(/.test(src)) windowConfirmHits.push(relFromRoot(abs))
  }
  assert.deepEqual(windowConfirmHits, [], `发现原生 window.confirm: ${windowConfirmHits.join(', ')}`)

  // 校验 DangerConfirmModal 支持 undoable: false 立即执行提示
  const modalSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'components/admin/DangerConfirmModal.vue'), 'utf8')
  assert.match(modalSrc, /undoable/)
  assert.match(modalSrc, /data-confirm-immediate="true"/)
  assert.match(modalSrc, /confirmImmediateNotice/)

  // 校验所有非破坏性增量开通/同步确认显式传入 undoable: false
  const additiveFiles = [
    'src/frontend/components/admin/EdgeProtection.vue',
    'src/frontend/components/admin/CloudflareAction.vue',
    'src/frontend/components/admin/RulesSummaryPanel.vue',
    'src/frontend/views/Dashboard.vue'
  ]
  for (const rel of additiveFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    assert.match(src, /undoable\s*:\s*false/, `${rel} 的非破坏性增量开通确认必须显式传 undoable: false`)
  }

  // 扫描全仓 test/ 禁止绕过确认弹窗直调 onConfirm()
  const bypassHits = []
  for (const abs of walkFiles(TEST_DIR, ['.js', '.mjs', '.ts'])) {
    if (path.basename(abs) === 'hardening-qa-systemic-gates.test.js') continue
    const src = fs.readFileSync(abs, 'utf8')
    if (/\.onConfirm\s*\(/.test(src)) bypassHits.push(relFromRoot(abs))
  }
  assert.deepEqual(bypassHits, [], `测试禁止绕过确认弹窗直接调用 onConfirm(): ${bypassHits.join(', ')}`)
})

/* ============================================================================
 * 门禁 7: 五大核心原语静态基线 + 行为单测（SegmentedControl / SelectMenu / LIFO 浮层栈 / BottomStack）
 * ============================================================================ */

test('QA 门禁 7A: SegmentedControl 去 self-start、36px/32px 基线，SelectMenu 确定长度防掉行与 IME 防抖搜索', () => {
  const segSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'components/admin/SegmentedControl.vue'), 'utf8')
  assert.doesNotMatch(segSrc, /\bself-start\b/)
  assert.match(segSrc, /min-h-9/)
  assert.match(segSrc, /h-\[30px\]/)
  assert.match(segSrc, /h-\[26px\]/)
  assert.match(segSrc, /min-height:\s*44px/)

  const smSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'components/ui/SelectMenu.vue'), 'utf8')
  assert.doesNotMatch(smSrc, /min\(\$\{[^}]+\}px,\s*100%\)/)
  assert.match(smSrc, /calc\(100vw/)
  assert.match(smSrc, /flatOptions\.value\.length\s*>\s*6/)
  assert.match(smSrc, /data-select-search/)
  assert.match(smSrc, /compositionstart/)
  assert.match(smSrc, /compositionend/)
  assert.match(smSrc, /Teleport to="body"/)

  const routerSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'router/index.js'), 'utf8')
  assert.match(routerSrc, /closeAllOverlayLayers/)
  assert.match(routerSrc, /router\.afterEach/)
  assert.match(routerSrc, /popstate/)

  const stackSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'components/ui/BottomStack.vue'), 'utf8')
  assert.match(stackSrc, /data-bottom-stack/)
  assert.match(stackSrc, /env\(safe-area-inset-bottom\)/)
  assert.match(stackSrc, /data-modal-open/)
  assert.match(stackSrc, /data-same-modal/)
})

test('QA 门禁 7B: 统一浮层栈支持跨路由清理与滚动锁归零，BottomStack/Toast 支持 sameModal 紧凑自动消退', () => {
  const mockDoc = { body: { style: { overflow: 'auto' } } }
  resetBodyScrollLockForTest(mockDoc)

  try {
    let modalClosed = false
    const unregister = registerRouteOverlayCleanup(() => { modalClosed = true })
    acquireBodyScrollLock(mockDoc)
    assert.equal(getBodyScrollLockCount(), 1)
    assert.equal(mockDoc.body.style.overflow, 'hidden')

    // 模拟跨路由/后退触发全局浮层清理
    closeAllOverlayLayers(mockDoc)
    assert.equal(modalClosed, true)
    assert.equal(getBodyScrollLockCount(), 0)
    assert.equal(getOverlayStackDepth(), 0)
    assert.equal(overlayModalDepth.value, 0)
    assert.equal(mockDoc.body.style.overflow, 'auto')
    unregister()

    // 验证 sameModal Toast 紧凑模式
    const { toastState } = useAdminSession()
    showAdminToast('已保存', 'success', { sameModal: true, durationMs: 5000 })
    assert.equal(toastState.value.message, '已保存')
    assert.equal(toastState.value.sameModal, true)
    dismissAdminToast()
    assert.equal(toastState.value.message, '')
    assert.equal(toastState.value.sameModal, false)
  } finally {
    resetBodyScrollLockForTest(mockDoc)
    dismissAdminToast()
  }
})
