import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_PINNED_COLUMNS, resolveTableLayout } from '../src/frontend/utils/tableColumns.js'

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

test('Compact mode renders core columns without status column and freezes actions on right when logged in', () => {
  const guest = resolveTableLayout({
    detailMode: false,
    isLoggedIn: false,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true }
  })
  const guestKeys = guest.columns.map(c => c.key)
  assert.deepEqual(guestKeys, ['os', 'name', 'cpu', 'memory', 'disk', 'traffic', 'rate', 'latency_ct', 'latency_cu', 'latency_cm'])
  assert.equal(guest.columns.some(c => c.isSticky), false)
  assert.equal(guest.columns.some(c => c.isStickyRight), false)

  const authed = resolveTableLayout({
    detailMode: false,
    isLoggedIn: true,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true }
  })
  const authedKeys = authed.columns.map(c => c.key)
  assert.deepEqual(authedKeys, ['os', 'name', 'cpu', 'memory', 'disk', 'traffic', 'rate', 'latency_ct', 'latency_cu', 'latency_cm', 'actions'])
  const actionsCol = authed.columns.find(c => c.key === 'actions')
  assert.equal(actionsCol.isStickyRight, true)
  assert.equal(actionsCol.stickyRight, 0)
})

test('Detail single-line vs multi-line absorbs singleOnly columns and detects optional hardware/probe columns', () => {
  const singleWithOpt = resolveTableLayout({
    detailMode: true,
    rowDensity: 'single',
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    containerWidth: 1440
  })
  const singleKeys = singleWithOpt.columns.map(c => c.key)
  assert.ok(singleKeys.includes('load'))
  assert.ok(singleKeys.includes('ramDetail'))
  assert.ok(singleKeys.includes('diskIo'))
  assert.ok(singleKeys.includes('gpu'))
  assert.ok(singleKeys.includes('probe_node_1'))
  assert.equal(singleKeys.includes('probe_node_2'), false)

  // When NO server has optional diskIo / gpu / node_1, those columns stay hidden
  const singleWithoutOpt = resolveTableLayout({
    detailMode: true,
    rowDensity: 'single',
    allServers: SERVERS_WITHOUT_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    containerWidth: 1440
  })
  const noOptKeys = singleWithoutOpt.columns.map(c => c.key)
  assert.equal(noOptKeys.includes('diskIo'), false)
  assert.equal(noOptKeys.includes('gpu'), false)
  assert.equal(noOptKeys.includes('probe_node_1'), false)

  // Multi-line mode absorbs load, ramDetail, diskDetail, trafficDetail, trafficDaily, netTotal; Swap is merged into memory; CT/CU/CM are deduplicated
  const multi = resolveTableLayout({
    detailMode: true,
    rowDensity: 'multi',
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    containerWidth: 1440
  })
  const multiKeys = multi.columns.map(c => c.key)
  assert.equal(multiKeys.includes('load'), false)
  assert.equal(multiKeys.includes('ramDetail'), false)
  assert.equal(multiKeys.includes('netTotal'), false)
  assert.equal(multiKeys.includes('swap'), false)
  assert.equal(multiKeys.includes('probe_ct'), false)
  assert.equal(multiKeys.includes('probe_cu'), false)
  assert.equal(multiKeys.includes('probe_cm'), false)
  assert.ok(multiKeys.includes('latency_ct'))
  assert.ok(multiKeys.includes('latency_cu'))
  assert.ok(multiKeys.includes('latency_cm'))
  assert.ok(multiKeys.includes('probe_bd'))
  assert.ok(multiKeys.includes('diskIo'))
  assert.ok(multiKeys.includes('gpu'))
})

test('Custom pinning orders pinned columns on left with exact stickyLeft offsets and 65% narrow guard', () => {
  // Default pinning on 1328px desktop container (1440px viewport) MUST NOT trigger narrow guard!
  const desktopDefault = resolveTableLayout({
    detailMode: true,
    rowDensity: 'multi',
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: DEFAULT_PINNED_COLUMNS,
    containerWidth: 1328
  })
  assert.equal(desktopDefault.narrowGuardActive, false)
  assert.deepEqual(desktopDefault.columns.filter(c => c.isSticky).map(c => c.key), ['os', 'name'])

  // 4th carrier (probe_bd) is grouped directly adjacent to latency_cm for side-by-side comparison
  const dKeys = desktopDefault.columns.map(c => c.key)
  assert.equal(dKeys.indexOf('probe_bd'), dKeys.indexOf('latency_cm') + 1)

  // Guest mode without real IPs narrows ipStack column from 168px to 84px
  assert.equal(desktopDefault.columns.find(c => c.key === 'ipStack').effectiveWidthPx, 84)
  assert.equal(desktopDefault.columns.find(c => c.key === 'cpu').effectiveWidthPx, 118)
  assert.equal(desktopDefault.columns.find(c => c.key === 'memory').effectiveWidthPx, 148)

  // Wide viewport: explicit custom pinned columns + 'gpu' stay frozen on left
  const heavyPins = ['os', 'name', 'cpu', 'memory', 'disk', 'traffic', 'gpu']
  const wide = resolveTableLayout({
    detailMode: true,
    rowDensity: 'single',
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: heavyPins,
    containerWidth: 1600
  })
  assert.equal(wide.narrowGuardActive, false)
  const stickyCols = wide.columns.filter(c => c.isSticky)
  assert.deepEqual(stickyCols.map(c => c.key), heavyPins)
  // Check exact cumulative offsets
  let expectedLeft = 0
  for (const col of stickyCols) {
    assert.equal(col.stickyLeft, expectedLeft)
    expectedLeft += col.effectiveWidthPx
  }
  assert.equal(stickyCols[stickyCols.length - 1].isLastSticky, true)

  // Narrow viewport (1000px): heavy pinned columns (> 650px = 65%) trigger narrow guard -> freezes only anchors!
  const narrow = resolveTableLayout({
    detailMode: true,
    rowDensity: 'single',
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: ['os', 'name', 'cpu', 'memory', 'disk', 'traffic'],
    containerWidth: 1000
  })
  assert.equal(narrow.narrowGuardActive, true)
  const narrowSticky = narrow.columns.filter(c => c.isSticky).map(c => c.key)
  assert.deepEqual(narrowSticky, ['os', 'name'])
})

test('Hidden columns hide extended columns without allowing anchor removal', () => {
  const layout = resolveTableLayout({
    detailMode: true,
    rowDensity: 'single',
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
    detailMode: true,
    rowDensity: 'single',
    isLoggedIn: true,
    allServers: SERVERS_WITH_OPT,
    sysConfig: { show_tf: true, show_three_net_details: true },
    pinnedKeys: ['os', 'name', 'cpu', 'memory'],
    columnWidths: {
      os: 300,     // non-resizable: must remain 44px!
      name: 260,   // resized wider
      cpu: 20,     // below min (64px) -> clamped to 64px
      traffic: 999 // above max (520px) -> clamped to 520px
    },
    containerWidth: 1920
  })

  const byKey = new Map(layout.columns.map(c => [c.key, c]))
  assert.equal(byKey.get('os').effectiveWidthPx, 44)
  assert.equal(byKey.get('name').effectiveWidthPx, 260)
  assert.equal(byKey.get('name').hasCustomWidth, true)
  assert.equal(byKey.get('cpu').effectiveWidthPx, 64)
  assert.equal(byKey.get('traffic').effectiveWidthPx, 520)
  assert.equal(byKey.get('actions').isStickyRight, true)
  assert.equal(byKey.get('actions').stickyRight, 0)

  // Verify downstream sticky offsets shifted cleanly
  assert.equal(byKey.get('name').stickyLeft, 44)
  assert.equal(byKey.get('cpu').stickyLeft, 44 + 260)
  assert.equal(byKey.get('memory').stickyLeft, 44 + 260 + 64)
})

test('Gen-2 adminMode adds per-node DDNS column + wider actions, and batchMode conditionally adds batchSelect', () => {
  const adminDefault = resolveTableLayout({
    detailMode: false,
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
    detailMode: false,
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
