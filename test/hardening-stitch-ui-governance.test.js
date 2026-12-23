import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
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
