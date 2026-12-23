import assert from 'node:assert/strict'
import test from 'node:test'
import { createTableScrollSync, DEFAULT_HIDDEN_COLUMNS, resolveTableLayout } from '../src/frontend/utils/tableColumns.js'

const SERVERS_WITH_OPT = [
  {
    id: 's1',
    disk: { read_bps: 1024, write_bps: 512, read_iops: 5, write_iops: 2, await_ms: 1, util: 3 },
    gpu_info: '[{"id":"0","name":"L4","info":20}]',
    ping_node_1: 12,
    loss_node_1: 0,
    ping_node_2: false,
    loss_node_2: false
  },
  {
    id: 's2',
    gpu_info: '',
    ping_node_1: false,
    loss_node_1: false
  }
]

const SERVERS_WITHOUT_OPT = [
  { id: 's3', ping_node_1: false, loss_node_1: false }
]

test('旧简洁、单行和独立系统列偏好不影响完整多行表', () => {
  const options = { allServers: SERVERS_WITH_OPT, sysConfig: { show_tf: true, show_three_net_details: true } }
  const guest = resolveTableLayout(options)
  const legacy = resolveTableLayout({ ...options, detailMode: false, rowDensity: 'single', pinnedKeys: ['os', 'name'] })
  assert.deepEqual(legacy, guest)
  const keys = guest.columns.map(c => c.key)
  assert.deepEqual(keys.slice(0, 9), ['name', 'cpu', 'memory', 'disk', 'traffic', 'rate', 'latency_ct', 'latency_cu', 'latency_cm'])
  for (const key of ['os', 'load', 'ramDetail', 'diskDetail', 'diskIo', 'netTotal', 'coresArch', 'billing', 'uptime']) {
    assert.equal(keys.includes(key), false)
  }
  assert.equal(guest.columns[0].isSticky, true)
  assert.equal(guest.columns.some(c => c.isStickyRight), false)
  const authed = resolveTableLayout({ ...options, isLoggedIn: true })
  assert.equal(authed.columns.at(-1).isStickyRight, true)
  assert.equal(authed.columns.at(-1).stickyRight, 0)
})

test('可选 GPU 和自定义探针按数据出现，三网列不重复', () => {
  const keys = allServers => resolveTableLayout({ allServers, sysConfig: { show_three_net_details: true } }).columns.map(c => c.key)
  const present = keys(SERVERS_WITH_OPT)
  for (const key of ['gpu','probe_node_1']) {
    assert.ok(present.includes(key))
    assert.ok(!keys(SERVERS_WITHOUT_OPT).includes(key))
  }
  for (const key of ['probe_ct','probe_cu','probe_cm','probe_node_2']) assert.ok(!present.includes(key))
  assert.ok(present.includes('probe_bd'))
})

test('旧锁列偏好不再改变首列与右侧动作冻结规则', () => {
  const desktopDefault = resolveTableLayout({
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    containerWidth: 1328
  })
  assert.equal(desktopDefault.narrowGuardActive, false)
  assert.deepEqual(desktopDefault.columns.filter(c => c.isSticky).map(c => c.key), ['name'])

  // 4th carrier (probe_bd) is grouped directly adjacent to latency_cm for side-by-side comparison
  const dKeys = desktopDefault.columns.map(c => c.key)
  assert.equal(dKeys.indexOf('probe_bd'), dKeys.indexOf('latency_cm') + 1)

  // Guest mode without real IPs narrows ipStack column from 168px to 84px
  assert.equal(desktopDefault.columns.find(c => c.key === 'ipStack').effectiveWidthPx, 84)
  assert.equal(desktopDefault.columns.find(c => c.key === 'cpu').effectiveWidthPx, 130)
  assert.equal(desktopDefault.columns.find(c => c.key === 'memory').effectiveWidthPx, 144)

  const heavyPins = ['name', 'cpu', 'memory', 'disk', 'traffic', 'gpu']
  const wide = resolveTableLayout({
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: heavyPins,
    containerWidth: 1840
  })
  assert.equal(wide.narrowGuardActive, false)
  const stickyCols = wide.columns.filter(c => c.isSticky)
  assert.deepEqual(stickyCols.map(c => c.key), ['name'])
  // Check exact cumulative offsets
  let expectedLeft = 0
  for (const col of stickyCols) {
    assert.equal(col.stickyLeft, expectedLeft)
    expectedLeft += col.effectiveWidthPx
  }
  assert.equal(stickyCols[stickyCols.length - 1].isLastSticky, true)

  const narrow = resolveTableLayout({
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: ['os', 'name', 'cpu', 'memory', 'disk', 'traffic'],
    containerWidth: 1000
  })
  assert.equal(narrow.narrowGuardActive, false)
  const narrowSticky = narrow.columns.filter(c => c.isSticky).map(c => c.key)
  assert.deepEqual(narrowSticky, ['name'])
})

test('Hidden columns hide extended columns without allowing anchor removal', () => {
  const layout = resolveTableLayout({
    allServers: SERVERS_WITH_OPT,
    hiddenKeys: ['name', 'ipStack', 'tags'],
    containerWidth: 1440
  })
  const keys = layout.columns.map(c => c.key)
  assert.ok(keys.includes('name'))
  assert.equal(keys.includes('ipStack'), false)
  assert.equal(keys.includes('tags'), false)
})

test('Custom columnWidths clamp to bounds, update stickyLeft offsets, and respect non-resizable icon columns', () => {
  const layout = resolveTableLayout({
    isLoggedIn: true,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: ['os', 'name', 'cpu', 'memory'],
    columnWidths: {
      os: 300,     // 忽略历史列宽
      name: 260,   // resized wider
      cpu: 20,     // 低于新下限
      traffic: 999 // above max (520px) -> clamped to 520px
    },
    containerWidth: 1920
  })

  const byKey = new Map(layout.columns.map(c => [c.key, c]))
  assert.equal(byKey.has('os'), false)
  assert.equal(byKey.get('name').effectiveWidthPx, 260)
  assert.equal(byKey.get('name').hasCustomWidth, true)
  assert.equal(byKey.get('cpu').effectiveWidthPx, 118)
  assert.equal(byKey.get('traffic').effectiveWidthPx, 520)
  assert.equal(byKey.get('actions').isStickyRight, true)
  assert.equal(byKey.get('actions').stickyRight, 0)

  // Verify downstream sticky offsets shifted cleanly
  assert.equal(byKey.get('name').stickyLeft, 0)
  assert.equal(byKey.get('cpu').stickyLeft, null)
  assert.equal(byKey.get('memory').stickyLeft, null)
})

test('Gen-2 adminMode adds per-node DDNS column + wider actions, and batchMode conditionally adds batchSelect', () => {
  const adminDefault = resolveTableLayout({
    isLoggedIn: true,
    adminMode: true,
    batchMode: false,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true }
  })
  const defaultKeys = adminDefault.columns.map(c => c.key)
  assert.equal(defaultKeys.includes('batchSelect'), false)
  assert.ok(defaultKeys.includes('ddns'))
  assert.equal(adminDefault.columns.find(c => c.key === 'actions').effectiveWidthPx, 104)

  const adminBatch = resolveTableLayout({
    isLoggedIn: true,
    adminMode: true,
    batchMode: true,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true }
  })
  const batchKeys = adminBatch.columns.map(c => c.key)
  assert.equal(batchKeys[0], 'batchSelect')
  assert.equal(adminBatch.columns[0].resizable, false)
  assert.ok(batchKeys.includes('ddns'))
})

test('窄屏管理员优先收窄操作区，保留可读名称、滚动空间和完整 DDNS 控件', () => {
  for (const containerWidth of [302, 342, 349, 357, 364, 372, 375, 390, 704]) {
    const layout = resolveTableLayout({ containerWidth, adminMode: true, columnWidths: { name: 400 } })
    const name = layout.columns[0]
    const actions = layout.columns.at(-1)
    const middle = containerWidth - layout.pinnedWidthPx - layout.rightStickyWidthPx
    assert.ok(layout.compactActions)
    assert.equal(actions.effectiveWidthPx, 48)
    assert.ok(name.effectiveWidthPx >= 148)
    assert.ok(middle >= 160)
    assert.ok(layout.columns.find(c => c.key === 'ddns').effectiveWidthPx <= middle)
    if (containerWidth >= 308) assert.ok(name.isSticky)
    if (containerWidth >= 356) assert.ok(actions.isStickyRight)
  }
  const tablet = resolveTableLayout({ containerWidth: 1024, adminMode: true, coarsePointer: true })
  assert.equal(tablet.rightStickyWidthPx, 48)
  assert.equal(tablet.columns[0].effectiveWidthPx, 224)
})

test('表头和数据区共享网格、原生双向横滑并响应横向滚轮', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../src/frontend/components/NodeList.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /cf-summary|detailMode|rowDensity/)
  assert.match(source, /data-table-header.*:style="gridStyle".*data-table-scroller.*:style="gridStyle"/s)
  assert.equal(source.match(/@scroll.passive="syncScroll"/g).length, 2)
  assert.match(source, /class="overflow-x-auto" data-table-header/)
  const header = { scrollLeft: 0, scrollWidth: 960, clientWidth: 360 }
  const body = { ...header, scrollLeft: 83 }
  const sync = createTableScrollSync({ value: header }, { value: body })
  sync.syncScroll({ currentTarget: body })
  assert.equal(header.scrollLeft, 83)
  sync.scrollHeader({ currentTarget: header, deltaX: 45, preventDefault() {} })
  assert.equal(body.scrollLeft, 128)
  const css = readFileSync(new URL('../src/frontend/styles/main.css', import.meta.url), 'utf8')
  assert.match(css, /\.cf-table-header\s*\{[^}]*position: sticky;[^}]*z-index: 25;/)
  const dashboard = readFileSync(new URL('../src/frontend/views/Dashboard.vue', import.meta.url), 'utf8')
  assert.match(dashboard, /embedMode.value \? 0 : headerHeight.value \+ filterBarHeight.value/)
  assert.match(dashboard, /new ResizeObserver\(measure\)/)
})

test('WebKit 回弹双向钳位，旧滚动事件不打断后续惯性', () => {
  const header = { scrollLeft: 0, scrollWidth: 960, clientWidth: 360 }
  const body = { ...header, scrollLeft: -30, scrollWidth: 962 }
  const { syncScroll, scrollHeader } = createTableScrollSync({ value: header }, { value: body })
  const scroll = currentTarget => syncScroll({ currentTarget })
  scroll(body)
  assert.equal(header.scrollLeft, 0)
  body.scrollLeft = 690
  scroll(body)
  assert.equal(header.scrollLeft, 600)
  body.scrollLeft = 580
  scroll(header)
  assert.equal(body.scrollLeft, 580)
  scroll(body)
  assert.equal(header.scrollLeft, 580)
  header.scrollLeft = -12
  scroll(header)
  assert.equal(body.scrollLeft, 0)
  header.scrollLeft = 680
  scroll(header)
  assert.equal(body.scrollLeft, 600)
  scrollHeader({ currentTarget: header, deltaX: -900, preventDefault() {} })
  assert.deepEqual([header.scrollLeft, body.scrollLeft], [0, 0])
})

test('四个主指标上下分离，表格延迟格保留可访问名称和丢包徽标', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../src/frontend/components/NodeList.vue', import.meta.url), 'utf8')
  assert.equal(source.match(/class="cf-metric-head"/g).length, 4)
  assert.equal(source.match(/:height="6"/g).length, 4)
  assert.match(source, /data-swap-minibar.*:height="2.5"/)
  assert.match(source, /CarrierSparklineCell table/)
  const carrier = readFileSync(new URL('../src/frontend/components/CarrierSparklineCell.vue', import.meta.url), 'utf8')
  assert.match(carrier, /:aria-label="carrierLabel/)
  assert.match(carrier, /v-if="table".*lossTone.*v-else.*carrierLabel/s)
  const procCol = resolveTableLayout({
    hiddenKeys: [],
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true }
  }).columns.find(c => c.key === 'processes')
  assert.ok(procCol && procCol.effectiveWidthPx >= 86)
})

test('默认收起五个扩展列，勾选后可恢复，旧偏好不影响固定列', () => {
  assert.deepEqual(DEFAULT_HIDDEN_COLUMNS, ['connections', 'processes', 'joinTime', 'osKernel', 'tags'])
  const base = { allServers: SERVERS_WITH_OPT, adminMode: true }
  const layout = resolveTableLayout(base)
  const all = resolveTableLayout({ ...base, hiddenKeys: [], pinnedKeys: ['cpu', 'tags'] })
  for (const key of DEFAULT_HIDDEN_COLUMNS) {
    assert.ok(layout.availableColumns.some(col => col.key === key && col.hideable), key)
    assert.ok(!layout.columns.some(col => col.key === key), key)
    assert.ok(all.columns.some(col => col.key === key && !col.isSticky), key)
  }
  assert.deepEqual(all.columns.filter(col => col.isSticky || col.isStickyRight).map(col => col.key), ['name', 'actions'])
  assert.equal(Boolean(all.columns.find(col => col.key === 'joinTime')?.sortable), false)
})

test('速率和八个探针表头映射到独立排序键', () => {
  const { columns } = resolveTableLayout({
    sysConfig: { show_three_net_details: true },
    allServers: [{ ping_node_1: 10, ping_node_2: 20, ping_node_3: 30, ping_node_4: 40 }]
  })
  for (const key of ['rate', 'latency_ct', 'latency_cu', 'latency_cm', 'probe_bd',
    'probe_node_1', 'probe_node_2', 'probe_node_3', 'probe_node_4']) {
    const column = columns.find(col => col.key === key)
    assert.equal(column.sortable, true)
    assert.equal(column.sortKey, key === 'rate' ? 'bandwidth' : key)
  }
})
