import assert from 'node:assert/strict'
import test from 'node:test'
import { sortServers } from '../src/frontend/utils/nodeSort.js'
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
