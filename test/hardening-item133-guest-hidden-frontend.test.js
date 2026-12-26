import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GUEST_HIDDEN_METRIC_KEYS,
  normalizeGuestHiddenMetrics,
  pruneServerForGuest,
  unionGuestHiddenMetrics
} from '../src/shared/guestHiddenMetrics.js';
import { getColumnLabel, resolveTableLayout, TABLE_COLUMNS } from '../src/frontend/utils/tableColumns.js';
import { sortVisible } from '../src/frontend/utils/nodeSort.js';
import { nodeMetrics } from '../src/frontend/utils/metricCatalog.js';

const SAMPLE_SERVER = Object.freeze({
  id: 'n1',
  name: 'Tokyo Edge',
  server_group: 'Prod',
  region: 'JP',
  cpu: 41.2,
  cpu_cores: 4,
  cpu_info: 'AMD EPYC',
  arch: 'x86_64',
  load_avg: '0.50 0.40 0.30',
  ram_used: 2048,
  ram_total: 8192,
  swap_used: 64,
  swap_total: 1024,
  disk_used: 10240,
  disk_total: 40960,
  disk: { read_bps: 1024, write_bps: 512, read_iops: 10, write_iops: 5, await_ms: 1.2, util: 5 },
  gpu_info: JSON.stringify([{ id: '0', name: 'L4', info: 22 }]),
  net_in_speed: 204800,
  net_out_speed: 102400,
  net_rx: 500000000,
  net_tx: 300000000,
  net_rx_monthly: 10000000000,
  net_tx_monthly: 5000000000,
  traffic_limit: '1000',
  traffic_calc_type: 'total',
  reset_day: 1,
  ping_ct: 32,
  loss_ct: 0,
  ping_cu: 40,
  loss_cu: 0,
  ping_cm: 48,
  loss_cm: 0,
  tcp_conn: 90,
  udp_conn: 12,
  processes: 110,
  ip_v4: '1',
  ip_v6: '1',
  ip_v4_address: '198.51.100.10',
  os: 'Debian 12',
  kernel_version: '6.1.0',
  agent_version: '2.8.7',
  boot_time: Math.floor((Date.now() - 3600_000) / 1000),
  price: '9.9',
  currency: '$',
  billing_cycle: 'monthly',
  expire_date: '2027-06-01',
  tags: '["GIA","Prod"]',
  last_updated: Date.now() - 5000
});

test('multi-site union enforces intersection of allowed metrics and pruneServerForGuest is pure/immutable', () => {
  const union = unionGuestHiddenMetrics([['cpuSpec', 'price'], ['traffic', 'price']]);
  assert.deepEqual(union, ['cpuSpec', 'traffic', 'price']);

  const adminSnapshot = { ...SAMPLE_SERVER };
  const pruned = pruneServerForGuest(adminSnapshot, ['cpuSpec', 'traffic', 'price']);
  // Admin source object is completely untouched
  assert.equal(adminSnapshot.cpu_cores, 4);
  assert.equal(adminSnapshot.net_rx_monthly, 10000000000);
  assert.equal(adminSnapshot.price, '9.9');
  assert.equal(adminSnapshot.ip_v4_address, '198.51.100.10');
  // Pruned guest copy removes hidden fields and real IP
  assert.equal(Object.hasOwn(pruned, 'cpu_cores'), false);
  assert.equal(Object.hasOwn(pruned, 'net_rx_monthly'), false);
  assert.equal(Object.hasOwn(pruned, 'price'), false);
  assert.equal(Object.hasOwn(pruned, 'ip_v4_address'), false);
  assert.equal(pruned.cpu, 41.2);
});

test('tableColumns enforces guest filtering before availableColumns, rate smart half-retention, and GPU width >= 120px', () => {
  const gpuCol = TABLE_COLUMNS.find(c => c.key === 'gpu');
  assert.ok(gpuCol.minWidthPx >= 120);
  assert.ok(gpuCol.widthPx >= 140);

  const baseSys = { show_tf: true, show_three_net_details: true };
  const rateCol = TABLE_COLUMNS.find(c => c.key === 'rate');
  const t = k => ({ colRate: '速率', colRateLiveOnly: '实时速率', colRateCumOnly: '开机累计' }[k] || k);

  // 1) Only traffic hidden -> traffic col removed, rate col retained as '实时速率'
  const onlyTraffic = resolveTableLayout({
    allServers: [SAMPLE_SERVER],
    sysConfig: { ...baseSys, guest_hidden_metrics: ['traffic'], _guestView: true },
    guestView: true,
    guestHiddenMetrics: ['traffic'],
    hiddenKeys: []
  });
  assert.equal(onlyTraffic.availableColumns.some(c => c.key === 'traffic'), false);
  assert.equal(onlyTraffic.availableColumns.some(c => c.key === 'rate'), true);
  assert.equal(getColumnLabel(rateCol, { guest_hidden_metrics: ['traffic'], _guestView: true }, t), '实时速率');

  // 2) Only rate hidden -> traffic col kept, rate col retained as '开机累计'
  const onlyRate = resolveTableLayout({
    allServers: [SAMPLE_SERVER],
    sysConfig: { ...baseSys, guest_hidden_metrics: ['rate'], _guestView: true },
    guestView: true,
    guestHiddenMetrics: ['rate'],
    hiddenKeys: []
  });
  assert.equal(onlyRate.availableColumns.some(c => c.key === 'traffic'), true);
  assert.equal(onlyRate.availableColumns.some(c => c.key === 'rate'), true);
  assert.equal(getColumnLabel(rateCol, { guest_hidden_metrics: ['rate'], _guestView: true }, t), '开机累计');

  // 3) Both traffic & rate hidden -> both removed from availableColumns (user cannot re-enable via column manager)
  const bothHidden = resolveTableLayout({
    allServers: [SAMPLE_SERVER],
    sysConfig: { ...baseSys, guest_hidden_metrics: ['traffic', 'rate'], _guestView: true },
    guestView: true,
    guestHiddenMetrics: ['traffic', 'rate'],
    hiddenKeys: []
  });
  assert.equal(bothHidden.availableColumns.some(c => c.key === 'traffic'), false);
  assert.equal(bothHidden.availableColumns.some(c => c.key === 'rate'), false);

  // 4) All 14/14 hidden for guest -> degrades gracefully to name anchor only (under default hidden cols)
  const allHiddenGuest = resolveTableLayout({
    allServers: [SAMPLE_SERVER],
    sysConfig: { ...baseSys, guest_hidden_metrics: [...GUEST_HIDDEN_METRIC_KEYS], _guestView: true },
    guestView: true,
    guestHiddenMetrics: [...GUEST_HIDDEN_METRIC_KEYS]
  });
  assert.deepEqual(allHiddenGuest.columns.map(c => c.key), ['name']);

  // 5) Admin mode with all 14/14 hidden -> admin still sees full columns + normal rate label
  const allHiddenAdmin = resolveTableLayout({
    allServers: [SAMPLE_SERVER],
    sysConfig: { ...baseSys, guest_hidden_metrics: [...GUEST_HIDDEN_METRIC_KEYS], _guestView: false },
    isLoggedIn: true,
    adminMode: true,
    guestView: false,
    guestHiddenMetrics: [...GUEST_HIDDEN_METRIC_KEYS],
    hiddenKeys: []
  });
  assert.ok(allHiddenAdmin.columns.some(c => c.key === 'cpu'));
  assert.ok(allHiddenAdmin.columns.some(c => c.key === 'traffic'));
  assert.ok(allHiddenAdmin.columns.some(c => c.key === 'rate'));
  assert.equal(getColumnLabel(rateCol, { guest_hidden_metrics: ['traffic'], _guestView: false }, t), '速率');
});

test('nodeSort.sortVisible hides sort keys matching hidden guest metrics without affecting admin', () => {
  const guestCfg = {
    show_tf: true,
    show_three_net_details: true,
    guest_hidden_metrics: ['cpuLoad', 'memory', 'disk', 'traffic', 'rate', 'probes'],
    _guestView: true
  };
  for (const key of ['cpu', 'load', 'memory', 'disk', 'trafficUsed', 'trafficRemaining', 'bandwidth', 'latency', 'packetLoss', 'latency_ct']) {
    assert.equal(sortVisible(key, guestCfg, true), false, `guest sort should hide ${key}`);
    assert.equal(sortVisible(key, { ...guestCfg, _guestView: false }, false), true, `admin sort should keep ${key}`);
  }
  assert.equal(sortVisible('default', guestCfg, true), true);
  assert.equal(sortVisible('name', guestCfg, true), true);
});

test('metricCatalog.nodeMetrics produces zero 0B / --C / NaN holes when all 14 metrics are hidden', () => {
  const pruned = pruneServerForGuest(SAMPLE_SERVER, GUEST_HIDDEN_METRIC_KEYS);
  const m = nodeMetrics(
    pruned,
    {
      show_tf: true,
      show_price: true,
      show_expire: true,
      show_three_net_details: true,
      guest_hidden_metrics: [...GUEST_HIDDEN_METRIC_KEYS],
      _guestView: true
    },
    Date.now(),
    'zh'
  );
  assert.equal(m.online, true);
  assert.equal(m.forecast, null);
  assert.equal(m.priceText, '');
  assert.equal(m.expireInfo.configured, false);
  assert.deepEqual(m.tags, []);
  assert.deepEqual(m.probes, []);
  assert.equal(m.up, '—');
  assert.equal(m.down, '—');
  assert.equal(m.resources.every(r => r.hidden === true), true);
  assert.equal(m.severity, 0);
});

test('v4 clean daily state, single-flight save, un-hide confirmation, adaptive divider and card-view column placeholder contracts', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const dashboard = read('../src/frontend/views/Dashboard.vue');
  const nodeList = read('../src/frontend/components/NodeList.vue');
  const overview = read('../src/frontend/components/OverviewStats.vue');
  const colMgr = read('../src/frontend/components/ColumnManagerPopover.vue');
  const detail = read('../src/frontend/components/ServerDetailContent.vue');

  // Clean daily state strictly gated by edit/inlineEditActive
  assert.match(nodeList, /const edit = computed\(\(\) => props\.adminMode && props\.guestEditMode && !props\.guestView\)/);
  assert.match(overview, /const edit = computed\(\(\) => !props\.guestView && props\.guestEditMode\)/);
  assert.match(dashboard, /const inlineEditActive = computed\(\(\) => adminMode\.value && guestEditMode\.value\)/);

  // Neutral trigger button, badge only when count > 0, 3-way exit (button toggle, exit btn, Escape)
  assert.match(dashboard, /data-open-guest-hide/);
  assert.match(dashboard, /v-if="draftHiddenCount > 0"/);
  assert.match(dashboard, /data-exit-inline/);
  assert.match(dashboard, /handleDashboardEscape/);

  // Card view disabled ColumnManager placeholder (0.00px jump) & adaptive divider
  assert.match(dashboard, /:disabled="effectiveViewMode !== 'list'"/);
  assert.match(colMgr, /:aria-disabled="disabled \? 'true' : undefined"/);
  assert.match(dashboard, /data-filter-divider/);

  // Un-hide confirmation modal & single-flight lock
  assert.match(dashboard, /DangerConfirmModal/);
  assert.match(dashboard, /if \(savingGuestHidden\.value \|\| guestDirtyCount\.value === 0/);

  // Zero --C fallback in ServerDetailContent
  assert.doesNotMatch(detail, /CPU \(\{\{ server\.cpu_cores \|\| '--' \}\}C\)/);
});
