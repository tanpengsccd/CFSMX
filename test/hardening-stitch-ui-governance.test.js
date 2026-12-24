import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { localIcons } from '../scripts/local-icons.js'
import { topologyOffset } from '../src/frontend/components/admin/settingFocus.js'
import { buildCloudflareTokenTemplateUrl } from '../src/frontend/utils/adminApi.js'
import { allPermissions, consoleGroups, routePlan } from '../src/frontend/components/admin/cloudflare.js'

const admin = new URL('../src/frontend/components/admin/', import.meta.url)
const read = path => readFileSync(new URL(path, admin), 'utf8')

test('管理端原生控件仅在共享原语内部使用', () => {
  for (const file of readdirSync(admin, { recursive: true }).filter(path => path.endsWith('.vue'))) {
    const code = read(file)
    if (file !== 'StitchCheckbox.vue') assert.doesNotMatch(code, /<input\b[^>]*\btype\s*=\s*["']checkbox["']/i, file)
    if (file !== 'SegmentedControl.vue') assert.doesNotMatch(code, /<input\b[^>]*\btype\s*=\s*["']radio["']/i, file)
    if (file !== 'Switch.vue') assert.doesNotMatch(code, /<button\b[^>]*role=["']switch["']/i, file)
    assert.doesNotMatch(code, /<details\b|<FieldHelpTip(?![^>]*\bblock\b)/i, file)
  }
})

const frontend = new URL('../src/frontend/', import.meta.url)
const sources = readdirSync(frontend, { recursive: true })
  .map(path => path.replaceAll('\\', '/'))
  .filter(path => /\.(vue|js)$/.test(path) && path !== 'components/NodeList.vue')
  .map(path => [path, readFileSync(new URL(path, frontend), 'utf8')])

test('全站折叠和状态图标使用 SVG，禁用原生进度条和折叠控件', () => {
  for (const [file, code] of sources) {
    if (!file.endsWith('.vue')) continue
    assert.doesNotMatch(code, /[⌃⌄▴▾▸▼▶▲🔒⚠⇄]|↓\s*JSON|<(?:progress|details)\b/iu, file)
  }
  for (const file of ['../NodeCard.vue', '../OverviewStats.vue', '../NodeExpansion.vue', 'TokenWizard.vue', 'CloudflareArchitectureDiagram.vue']) {
    const code = read(file)
    assert.match(code, /<button\b[^>]*:aria-expanded=[^>]*>(?:(?!<\/button>)[\s\S])*?<Icon\b(?=[^>]*icon="tabler:chevron-down")(?=[^>]*class="[^"]*\bcf-chevron\b)/, file)
  }
  const panel = read('StaticVisitorPanel.vue')
  assert.match(panel, /role="progressbar"[^>]*:aria-valuenow=[^>]*:aria-valuemax=/)
  assert.doesNotMatch(panel, /min-height:\s*2\.75rem/)
})

test('外链箭头与状态符号统一为 Tabler 图标，分区字阶不倒挂', () => {
  for (const [file, code] of sources) {
    if (!file.endsWith('.vue') || file === 'components/admin/CloudflareArchitectureDiagram.vue') continue
    assert.doesNotMatch(code, /↗/, file)
  }
  for (const file of ['DependencyChips.vue', 'TokenWizard.vue', 'CloudflareAction.vue']) assert.doesNotMatch(read(file), /[✓○✗]/u, file)
  const section = read('CollapsibleSection.vue')
  assert.match(section, /<span class="block text-sm font-semibold leading-5">\{\{ title \}\}/)
  assert.match(section, /v-if="subtitle" class="[^"]*\btext-xs\b/)
  assert.match(section, /v-if="badge" class="[^"]*\btext-xs\b/)
  assert.doesNotMatch(read('AdminSettingsView.vue'), /\n\.routing h2\s*\{/)
  const ids = [...read('SecurityCenter.vue').matchAll(/id="(sec_report|report_guide)"[^>]*icon="(tabler:[a-z-]+)"|icon="(tabler:[a-z-]+)"[^>]*id="(sec_report|report_guide)"/g)]
  const icons = ids.map(m => m[2] || m[3])
  assert.equal(new Set(icons).size, icons.length)
})

test('拓扑吸顶预留 8px，浅深双主题增强表面和投影', () => {
  const diagram = read('CloudflareArchitectureDiagram.vue')
  assert.equal(topologyOffset({ getBoundingClientRect: () => ({ height: 56 }) }), 64)
  assert.match(diagram, /topologyOffset\(header\)/)
  assert.match(diagram, /:data-stuck="stuck"/)
  assert.match(diagram, /:class="stuck\s*\?[^"]*bg-card\/95[^"]*shadow-\[0_14px_32px[^"]*,0_4px_12px/)
  assert.match(diagram, /dark:bg-popover\/95[^"]*dark:shadow-\[0_18px_38px[^"]*,0_4px_14px[^"]*dark:ring-white\/10/)
  assert.match(diagram, /:aria-pressed="live"[^>]*>\s*<Icon[^>]*icon="tabler:arrows-exchange"/)
  assert.doesNotMatch(diagram, /(?:^|\n)svg\s*\{/)
  const page = read('AdminSettingsView.vue')
  assert.match(page, /settings-save[^"]*shadow-\[0_-10px[^"]*dark:shadow-\[0_-12px/)
  assert.match(page, /<div v-else :class="contentWidth"/)
})

test('访客和管理端的每个 Tabler 图标均由各自的离线包提供', () => {
  const plugin = localIcons()
  const bundles = new Map()
  for (const [file, code] of sources) {
    assert.doesNotMatch(code, /api\.(?:iconify|simplesvg|unisvg)\.|@iconify\/vue\/dist\//i, file)
    const names = [...code.matchAll(/tabler:([a-z0-9-]+)/g)]
    if (!names.length) continue
    const id = plugin.resolveId('@iconify/vue', new URL(file, frontend).pathname)
    if (!bundles.has(id)) {
      const bundle = plugin.load.call({ addWatchFile() {}, error(message) { assert.fail(message) } }, id)
      assert.match(bundle, /from '@iconify\/vue\/offline'/)
      const collection = JSON.parse(bundle.match(/addCollection\((.*)\)/)[1])
      assert.equal(collection.prefix, 'tabler')
      bundles.set(id, collection.icons)
    }
    for (const [, name] of names) assert.ok(bundles.get(id)[name]?.body, file + ' · ' + name)
  }
  assert.equal(bundles.size, 2)
})

test('权限明细采用同一套状态卡，缺权可继续规划', () => {
  const page = read('AdminSettingsView.vue')
  assert.match(page, /v-for="card in healthCards"[\s\S]*:data-capability="card.key"/)
  assert.match(page, /Object.keys\(allPermissions\).map/)
  assert.doesNotMatch(page, /<p\b[^>]*v-for[^>]*>[^<]*allPermissions|allPermissions\[k\] }} ·/)
  for (const dir of ['locales/', '../../locales/']) {
    for (const file of readdirSync(new URL(dir, admin)).filter(path => path.endsWith('.js'))) {
      assert.doesNotMatch(page + read(dir + file), /对应功能已锁定|先验证 Token 解锁|Affected features are locked|token to unlock/i)
    }
  }
})

test('向导默认用户级模板与控制台摘要 12 项一致，Access 推荐两项', () => {
  const expected = ['zone:read','dns:edit','zone_waf:edit','workers_routes:edit','cache_settings:edit',
    'zone_transform_rules:edit','account_analytics:read','challenge_widgets:edit','workers_r2:edit',
    'workers_scripts:edit','access:edit','access_acct:read']
  const url = new URL(buildCloudflareTokenTemplateUrl())
  const keys = JSON.parse(url.searchParams.get('permissionGroupKeys')).map(({ key, type }) => key + ':' + type)
  assert.deepEqual(keys.sort(), expected.sort())
  assert.deepEqual(Object.keys(consoleGroups).sort(), Object.keys(allPermissions).sort())
  assert.match(read('TokenWizard.vue'), /minimal.value \? props.requiredKeys : undefined/)
  const plan = routePlan({ cf_access_enabled: true })
  assert.ok(plan.required.includes('access') && plan.required.includes('accessOrg'))
})

test('体检统一统计非绿项，组织说明与线路文字分层', () => {
  const page = read('AdminSettingsView.vue')
  assert.match(page, /auto-rows-fr[\s\S]*?data-capability[\s\S]*?<\/div>\s*<\/div>\s*<p v-if="healthCards.some/)
  assert.match(page, /healthCards.length - granted, details: pendingSummary/)
  assert.match(page, /if \(!card.ready\) counts.set\(card.status/)
  const svg = read('CloudflareArchitectureDiagram.vue')
  assert.match(svg, /marker-end=[\s\S]*class="native-label"[\s\S]*class="wire"/)
})

test('节点详情折叠区使用 Vue 的 useId', () => {
  assert.match(read('ServerDetailAdminPanel.vue'), /import \{[^}]*\buseId\b[^}]*\} from 'vue'/)
})

test('文本流中的 Tabler 图标不得因 svg{display:block} 掉行', () => {
  const flexy = /(^|[\s:'"])(flex|inline-flex|grid|inline-grid)(?=[\s'"]|$)/
  const shared = /(^|[\s'"])(action|unlock|side-item)(?=[\s'"]|$)/
  const offenders = []
  for (const [file, code] of sources) {
    const start = code.indexOf('<template')
    if (!file.endsWith('.vue') || start < 0) continue
    const tpl = code.slice(start, code.lastIndexOf('</template>'))
    const stack = []
    let last = 0
    for (const m of tpl.matchAll(/<(\/?)([A-Za-z][\w.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
      const text = tpl.slice(last, m.index).trim()
      if (text && stack.length) stack.at(-1).text = true
      last = m.index + m[0].length
      const [, closing, tag, attrs, selfClosing] = m
      if (closing) {
        const el = stack.pop()
        if (el?.tag === tag && el.text && el.icons.length && ['a', 'button', 'span'].includes(tag) && !flexy.test(el.attrs) && !shared.test(el.attrs)) {
          offenders.push(file + ':' + tag + ' ' + el.attrs.trim().slice(0, 60))
        }
        continue
      }
      if (tag === 'Icon') {
        if (stack.length && !/(^|[\s'"])inline(-flex)?(?=[\s'"]|$)/.test(attrs)) stack.at(-1).icons.push(attrs)
        continue
      }
      if (!selfClosing && !/^(input|br|img|hr)$/.test(tag)) stack.push({ tag, attrs, icons: [], text: false })
    }
  }
  assert.deepEqual(offenders, [])
})
