import assert from 'node:assert/strict'
import test from 'node:test'
import { sortServers, sortVisible, DEFAULT_SORT_DIR } from '../src/frontend/utils/nodeSort.js'
import { GB } from '../src/frontend/utils/trafficForecast.js'

const NOW = new Date(2026, 4, 15, 12, 0, 0).getTime()

const FIXTURES = [
  {
    id: 'a',
    name: 'US-02',
    sort_order: 2,
    created_timestamp: 1_700_000_000_000,
    cpu: 45,
    load_avg: '1.80 1.20 0.90',
    ram_used: 4096,
    ram_total: 8192, // 50%
    disk_used: 80000,
    disk_total: 100000, // 80%
    traffic_limit: '1000',
    net_rx_monthly: 200 * GB, // 20%, rem 800G
    net_tx_monthly: 0,
    last_updated: NOW - 10_000
  },
  {
    id: 'b',
    name: 'HK-01',
    sort_order: 0,
    created_timestamp: 1_720_000_000_000,
    cpu: 85,
    load_avg: '0.40 0.50 0.50',
    ram_used: 7168,
    ram_total: 8192, // 87.5%
    disk_used: 20000,
    disk_total: 100000, // 20%
    traffic_limit: '500',
    net_rx_monthly: 400 * GB, // 80%, rem 100G
    net_tx_monthly: 0,
    last_updated: NOW - 10_000
  },
  {
    id: 'c',
    name: 'JP-Unlim',
    sort_order: 1,
    created_timestamp: 1_710_000_000_000,
    cpu: 15,
    load_avg: '3.20 2.00 1.50',
    ram_used: 1024,
    ram_total: 8192, // 12.5%
    disk_used: 50000,
    disk_total: 100000, // 50%
    traffic_limit: '', // unlimited!
    net_rx_monthly: 900 * GB,
    net_tx_monthly: 0,
    last_updated: NOW - 10_000
  },
  {
    id: 'd',
    name: 'Offline-01',
    sort_order: 3,
    created_timestamp: 1_730_000_000_000,
    cpu: 99,
    load_avg: '9.99 5.00 2.00',
    ram_used: 8000,
    ram_total: 8192,
    disk_used: 95000,
    disk_total: 100000,
    traffic_limit: '100',
    net_rx_monthly: 95 * GB,
    net_tx_monthly: 0,
    last_updated: NOW - 10 * 60 * 1000 // offline (>5m)
  }
]

const isOnline = (s, now) => (now - s.last_updated) < 300_000

test('all 9 sort dimensions work with offlineLast=true', () => {
  const ids = (sortKey, sortDir) =>
    sortServers(FIXTURES, { sortKey, sortDir, offlineLast: true, isOnlineFn: isOnline, now: NOW }).map(s => s.id)

  assert.deepEqual(ids('default', 1), ['b', 'c', 'a', 'd'])
  assert.deepEqual(ids('joinTime', -1), ['b', 'c', 'a', 'd'])
  assert.deepEqual(ids('joinTime', 1), ['a', 'c', 'b', 'd'])
  assert.deepEqual(ids('name', 1), ['b', 'c', 'a', 'd']) // HK-01, JP-Unlim, US-02, Offline-01
  assert.deepEqual(ids('cpu', -1), ['b', 'a', 'c', 'd'])
  assert.deepEqual(ids('memory', -1), ['b', 'a', 'c', 'd'])
  assert.deepEqual(ids('disk', -1), ['a', 'c', 'b', 'd'])
  assert.deepEqual(ids('load', -1), ['c', 'a', 'b', 'd'])

  // Unlimited node 'c' ALWAYS stays at the end of online partition for trafficUsed & trafficRemaining (both asc & desc)
  assert.deepEqual(ids('trafficUsed', -1), ['b', 'a', 'c', 'd'])
  assert.deepEqual(ids('trafficUsed', 1), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids('trafficRemaining', -1), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids('trafficRemaining', 1), ['b', 'a', 'c', 'd'])
})

test('offlineLast=false allows offline nodes to participate directly in metric order', () => {
  const sorted = sortServers(FIXTURES, {
    sortKey: 'cpu',
    sortDir: -1,
    offlineLast: false,
    isOnlineFn: isOnline,
    now: NOW
  }).map(s => s.id)

  assert.deepEqual(sorted, ['d', 'b', 'a', 'c'])
})

const order = (rows, sortKey, sortDir, options = {}) =>
  sortServers(rows, { sortKey, sortDir, now: NOW, ...options }).map(row => row.id)

test('带宽按实时双向总速率排序，零值有效，缺失与离线分层置底', () => {
  const rows = [
    { id: 'missing', net_in_speed: null, net_out_speed: 'bad' },
    { id: 'up', net_out_speed: 30 },
    { id: 'both', net_in_speed: '20', net_out_speed: 20 },
    { id: 'zero', net_in_speed: 0, net_rx: 9000 },
    { id: 'offline', net_in_speed: 999, is_online: false }
  ].map(row => ({ is_online: true, ...row }))
  assert.deepEqual(order(rows, 'bandwidth'), ['both', 'up', 'zero', 'missing', 'offline'])
  assert.deepEqual(order(rows, 'bandwidth', 1), ['zero', 'up', 'both', 'missing', 'offline'])
})

test('单列与综合延迟区分超时、禁用和有效均值', () => {
  for (const key of ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
    const sort = ['ct', 'cu', 'cm'].includes(key) ? 'latency_' + key : 'probe_' + key
    const rows = [false, null, 80, 20].map((value, id) => ({ id, ['ping_' + key]: value }))
    assert.equal(DEFAULT_SORT_DIR[sort], 1)
    for (const dimension of [sort, 'latency']) {
      assert.deepEqual(order(rows, dimension, 1), [3, 2, 1, 0])
      assert.deepEqual(order(rows, dimension, -1), [1, 2, 3, 0])
    }
  }
  const rows = [{ id: 1, ping_ct: 10, ping_cu: 80, ping_cm: null }, { id: 2, ping_ct: 40 }]
  assert.deepEqual(order(rows, 'latency'), [2, 1])
  assert.deepEqual(order(rows, 'latency', 1, { probeKeys: ['ct'] }), [1, 2])
})

test('丢包保留零值和显式超时丢包率，无数据始终置底', () => {
  const rows = [
    { id: 0, ping_ct: 30, loss_ct: 101 },
    { id: 1, ping_ct: 10, loss_ct: 0 },
    { id: 2, ping_ct: null },
    { id: 3, ping_ct: 'timeout', loss_ct: 35 },
    { id: 4, ping_ct: 50, loss_ct: 0, ping_bd: 60, loss_bd: 60 }
  ]
  assert.deepEqual(order(rows, 'packetLoss'), [2, 3, 4, 1, 0])
  assert.deepEqual(order(rows, 'packetLoss', 1), [1, 4, 3, 2, 0])
})

test('静态快照按窗口计算线路均值，忽略过期样本', () => {
  const points = values => values.map((ct, i) => ({ ts: NOW - [1, 42, 90, 130][i] * 60000, ct }))
  const snapshot = JSON.parse(JSON.stringify({ servers: [
    { id: 1, ping_ct: 90, loss_ct: 70, net_out_speed: 100, ping: points([10, 90, 5, 900]), loss: points([0, 90, 0, 100]) },
    { id: 2, ping_ct: 40, loss_ct: 40, net_in_speed: 1, ping: points([40]), loss: points([40]) },
    { id: 3, ping: points([null]), loss: [] },
    { id: 4, ping: [], loss: [] }
  ] }))
  assert.deepEqual(order(snapshot.servers, 'bandwidth'), [1, 2, 3, 4])
  for (const latencyWindow of ['30m', '1h', '2h']) {
    for (const key of ['latency', 'latency_ct', 'packetLoss']) {
      assert.deepEqual(order(snapshot.servers, key, 1, { latencyWindow }),
        latencyWindow === '1h' ? [2, 1, 3, 4] : [1, 2, 3, 4])
    }
  }
})

test('关闭延迟显示同时隐藏综合排序和单探针排序', () => {
  const config = { show_three_net_details: false }
  for (const key of ['latency', 'packetLoss', 'latency_ct', 'probe_node_4']) {
    assert.equal(sortVisible(key, config), false)
  }
  assert.equal(sortVisible('bandwidth', config), true)
})
