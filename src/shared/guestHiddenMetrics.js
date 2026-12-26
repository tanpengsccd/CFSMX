/**
 * Single Source of Truth for CFSMX Guest Hidden Metrics (Item 133).
 * Shared across Worker HTTP handlers, Durable Object WS broadcasts,
 * R2 static snapshots, settings validation, and Vue frontend components.
 */

export const GUEST_HIDDEN_METRIC_KEYS = Object.freeze([
  'cpuSpec',
  'traffic',
  'rate',
  'cpuLoad',
  'memory',
  'disk',
  'gpu',
  'probes',
  'location',
  'connections',
  'price',
  'expiry',
  'tags',
  'system'
]);

const KEY_SET = new Set(GUEST_HIDDEN_METRIC_KEYS);
const KEY_INDEX = new Map(GUEST_HIDDEN_METRIC_KEYS.map((key, idx) => [key, idx]));

export const PROBE_CHANNEL_KEYS = Object.freeze([
  'ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'
]);

export const GUEST_HIDDEN_METRIC_ITEMS = Object.freeze([
  {
    key: 'cpuSpec',
    labelZh: 'CPU 核心数 / 型号',
    labelEn: 'CPU Cores / Model',
    descZh: '隐藏核数、架构与型号，保留占用率与负载',
    descEn: 'Hide core count, architecture & model; keep CPU % and load'
  },
  {
    key: 'traffic',
    labelZh: '流量与配额',
    labelEn: 'Traffic & Quota',
    descZh: '隐藏开机累计、月流量、配额、预测与总流量 KPI',
    descEn: 'Hide cumulative & monthly traffic, quota, forecast and total traffic KPI'
  },
  {
    key: 'rate',
    labelZh: '实时带宽',
    labelEn: 'Live Bandwidth',
    descZh: '隐藏实时上传/下载速率、网络速率图与带宽 KPI',
    descEn: 'Hide live up/down speed, network chart and bandwidth KPI'
  },
  {
    key: 'cpuLoad',
    labelZh: 'CPU 占用与负载',
    labelEn: 'CPU Usage & Load',
    descZh: '隐藏 CPU 占用率、平均负载与 CPU 历史曲线',
    descEn: 'Hide CPU usage %, load averages and CPU history chart'
  },
  {
    key: 'memory',
    labelZh: '内存与 Swap',
    labelEn: 'Memory & Swap',
    descZh: '隐藏内存/Swap 容量、占用率与内存历史曲线',
    descEn: 'Hide RAM/Swap usage, capacity and memory history chart'
  },
  {
    key: 'disk',
    labelZh: '磁盘与 I/O',
    labelEn: 'Disk & I/O',
    descZh: '隐藏磁盘容量、占用率、读写速率与磁盘 I/O 图',
    descEn: 'Hide disk usage, capacity, read/write throughput and Disk I/O chart'
  },
  {
    key: 'gpu',
    labelZh: 'GPU 显卡',
    labelEn: 'GPU',
    descZh: '隐藏显卡型号、数量、占用率与 GPU 曲线',
    descEn: 'Hide GPU models, count, utilization and GPU chart'
  },
  {
    key: 'probes',
    labelZh: '三网与线路延迟',
    labelEn: 'Latency Probes',
    descZh: '隐藏全部探测延迟、丢包、快看与长期延迟归档',
    descEn: 'Hide all probe latency, packet loss, quick view and long-term archives'
  },
  {
    key: 'location',
    labelZh: '地区与国旗',
    labelEn: 'Location & Flags',
    descZh: '隐藏国旗、地区筛选、世界地图、覆盖地区与 IP 栈',
    descEn: 'Hide flags, region filters, world map, region count and IP stack'
  },
  {
    key: 'connections',
    labelZh: 'TCP/UDP 连接与进程',
    labelEn: 'Connections & Processes',
    descZh: '隐藏 TCP/UDP 连接数与进程数',
    descEn: 'Hide TCP/UDP socket counts and process count'
  },
  {
    key: 'price',
    labelZh: '续费价格',
    labelEn: 'Billing Price',
    descZh: '隐藏价格、币种、计费周期与自动续费信息',
    descEn: 'Hide price, currency, billing cycle and auto-renewal info'
  },
  {
    key: 'expiry',
    labelZh: '到期时间',
    labelEn: 'Expiration Date',
    descZh: '隐藏到期日期、剩余天数与「即将到期」筛选',
    descEn: 'Hide expiry date, countdown and expiring-soon filter'
  },
  {
    key: 'tags',
    labelZh: '节点标签',
    labelEn: 'Tags',
    descZh: '隐藏节点标签列、卡片标签胶囊与标签搜索匹配',
    descEn: 'Hide tag column, tag pills and tag search matching'
  },
  {
    key: 'system',
    labelZh: '系统与运行时长',
    labelEn: 'OS & Uptime',
    descZh: '隐藏系统、内核、探针版本与开机运行时长',
    descEn: 'Hide OS, kernel, agent version and uptime'
  }
]);

const ITEM_MAP = new Map(GUEST_HIDDEN_METRIC_ITEMS.map(item => [item.key, item]));

export function getGuestMetricLabel(key, lang = 'zh') {
  const item = ITEM_MAP.get(key);
  if (!item) return String(key || '');
  return String(lang || '').startsWith('zh') ? item.labelZh : item.labelEn;
}

export function getGuestMetricDesc(key, lang = 'zh') {
  const item = ITEM_MAP.get(key);
  if (!item) return '';
  return String(lang || '').startsWith('zh') ? item.descZh : item.descEn;
}

// Per-key exact field lists for server/sample/history objects
const PROBE_ITEM_FIELDS = [];
for (const ch of PROBE_CHANNEL_KEYS) {
  PROBE_ITEM_FIELDS.push(`ping_${ch}`, `loss_${ch}`, `timeout_${ch}`);
}

const KEY_FIELDS = Object.freeze({
  cpuSpec: Object.freeze(['cpu_cores', 'cpu_info', 'arch']),
  traffic: Object.freeze([
    'net_rx',
    'net_tx',
    'net_rx_monthly',
    'net_tx_monthly',
    'traffic_limit',
    'traffic_calc_type',
    'reset_day'
  ]),
  rate: Object.freeze(['net_in_speed', 'net_out_speed']),
  cpuLoad: Object.freeze(['cpu', 'load', 'load_avg']),
  memory: Object.freeze(['ram_used', 'ram_total', 'swap_used', 'swap_total']),
  disk: Object.freeze([
    'disk_used',
    'disk_total',
    'disk',
    'disk_read_bps',
    'disk_write_bps',
    'disk_read_iops',
    'disk_write_iops',
    'disk_await_ms',
    'disk_util'
  ]),
  gpu: Object.freeze(['gpu_info']),
  probes: Object.freeze([...PROBE_ITEM_FIELDS, 'ping', 'loss']),
  location: Object.freeze(['region', 'ip_v4', 'ip_v6']),
  connections: Object.freeze(['tcp_conn', 'udp_conn', 'processes']),
  price: Object.freeze(['price', 'currency', 'billing_cycle', 'auto_renewal']),
  expiry: Object.freeze(['expire_date']),
  tags: Object.freeze(['tags']),
  system: Object.freeze(['os', 'kernel_version', 'agent_version', 'boot_time', 'uptime'])
});

// Fields that MUST ALWAYS be stripped from guest payloads regardless of policy
const ALWAYS_STRIPPED_GUEST_FIELDS = Object.freeze([
  'ip_v4_address',
  'ip_v6_address',
  'bandwidth',
  'note',
  'auto_update'
]);

const NESTED_METRIC_CONTAINERS = Object.freeze(['data', 'payload', 'metrics']);

/**
 * Strict validator for API writes (admin save / v1 PATCH / import).
 * Accepts a string[] or a JSON array string. Rejects unknown keys or bad shapes.
 */
export function validateGuestHiddenMetrics(input) {
  let raw = input;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { valid: true, value: [], serialized: '[]' };
    }
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return { valid: false, error: 'invalidGuestHiddenMetrics' };
    }
  }
  if (!Array.isArray(raw)) {
    return { valid: false, error: 'invalidGuestHiddenMetrics' };
  }
  if (raw.length > 64) {
    return { valid: false, error: 'invalidGuestHiddenMetrics' };
  }
  const seen = new Set();
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { valid: false, error: 'invalidGuestHiddenMetrics' };
    }
    const key = entry.trim();
    if (!KEY_SET.has(key)) {
      return { valid: false, error: 'invalidGuestHiddenMetrics', invalidKey: key };
    }
    seen.add(key);
  }
  const value = GUEST_HIDDEN_METRIC_KEYS.filter(k => seen.has(k));
  return { valid: true, value, serialized: JSON.stringify(value) };
}

/**
 * Lenient normalizer for reads and runtime projection.
 * Always returns a canonical deduplicated string[] ordered by GUEST_HIDDEN_METRIC_KEYS.
 */
export function normalizeGuestHiddenMetrics(input) {
  if (input === null || input === undefined || input === '') return [];
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0) {
    return decodeGuestHiddenMask(input);
  }
  let raw = input;
  if (raw instanceof Set) {
    raw = Array.from(raw);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    if (trimmed.startsWith('[')) {
      try {
        raw = JSON.parse(trimmed);
      } catch {
        return [];
      }
    } else if (/^\d+$/.test(trimmed)) {
      return decodeGuestHiddenMask(Number(trimmed));
    } else {
      raw = trimmed.split(',').map(s => s.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const key = entry.trim();
    if (KEY_SET.has(key)) seen.add(key);
  }
  return GUEST_HIDDEN_METRIC_KEYS.filter(k => seen.has(k));
}

export function serializeGuestHiddenMetrics(input) {
  return JSON.stringify(normalizeGuestHiddenMetrics(input));
}

export function encodeGuestHiddenMask(input) {
  const keys = normalizeGuestHiddenMetrics(input);
  let mask = 0;
  for (const k of keys) {
    const idx = KEY_INDEX.get(k);
    if (idx !== undefined) mask |= (1 << idx);
  }
  return mask;
}

export function decodeGuestHiddenMask(mask) {
  const n = Number(mask);
  if (!Number.isInteger(n) || n <= 0) return [];
  const out = [];
  for (let i = 0; i < GUEST_HIDDEN_METRIC_KEYS.length; i++) {
    if ((n & (1 << i)) !== 0) out.push(GUEST_HIDDEN_METRIC_KEYS[i]);
  }
  return out;
}

export function unionGuestHiddenMetrics(lists) {
  const combined = new Set();
  for (const list of lists || []) {
    for (const key of normalizeGuestHiddenMetrics(list)) {
      combined.add(key);
    }
  }
  return GUEST_HIDDEN_METRIC_KEYS.filter(k => combined.has(k));
}

export function toHiddenSet(hiddenMetrics) {
  if (hiddenMetrics instanceof Set) return hiddenMetrics;
  return new Set(normalizeGuestHiddenMetrics(hiddenMetrics));
}

export function isGuestMetricHidden(hiddenMetrics, key) {
  if (!key) return false;
  if (hiddenMetrics instanceof Set) return hiddenMetrics.has(key);
  if (Array.isArray(hiddenMetrics)) return hiddenMetrics.includes(key);
  if (hiddenMetrics && typeof hiddenMetrics === 'object') {
    const arr = hiddenMetrics.guest_hidden_metrics;
    return Array.isArray(arr) ? arr.includes(key) : normalizeGuestHiddenMetrics(arr).includes(key);
  }
  return normalizeGuestHiddenMetrics(hiddenMetrics).includes(key);
}

function collectStrippedFields(hiddenSet) {
  const fields = new Set(ALWAYS_STRIPPED_GUEST_FIELDS);
  for (const key of hiddenSet) {
    const list = KEY_FIELDS[key];
    if (!list) continue;
    for (const f of list) fields.add(f);
  }
  return fields;
}

function stripObjectFields(obj, strippedFields, depth = 0) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const copy = {};
  for (const [k, v] of Object.entries(obj)) {
    if (strippedFields.has(k)) continue;
    if (depth < 3 && NESTED_METRIC_CONTAINERS.includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      copy[k] = stripObjectFields(v, strippedFields, depth + 1);
    } else {
      copy[k] = v;
    }
  }
  return copy;
}

/**
 * Pure projection for a single server object on guest exit paths.
 * Never mutates the input object.
 */
export function pruneServerForGuest(server, hiddenMetrics) {
  if (!server || typeof server !== 'object' || Array.isArray(server)) return server;
  const hiddenSet = toHiddenSet(hiddenMetrics);
  const stripped = collectStrippedFields(hiddenSet);
  const pruned = stripObjectFields(server, stripped, 0);
  if (Array.isArray(pruned.latestReportUpdates)) {
    pruned.latestReportUpdates = pruneLatestReportUpdatesForGuest(pruned.latestReportUpdates, hiddenSet);
  }
  if (pruned.sysConfig && typeof pruned.sysConfig === 'object') {
    pruned.sysConfig = pruneSysConfigForGuest(pruned.sysConfig, hiddenSet);
  }
  return pruned;
}

/**
 * Pure projection for dashboard aggregate `stats`.
 */
export function pruneDashboardStatsForGuest(stats, hiddenMetrics) {
  if (!stats || typeof stats !== 'object') return stats;
  const hiddenSet = toHiddenSet(hiddenMetrics);
  const copy = { ...stats };
  if (hiddenSet.has('traffic')) {
    delete copy.globalNetRx;
    delete copy.globalNetTx;
  }
  if (hiddenSet.has('rate')) {
    delete copy.globalSpeedIn;
    delete copy.globalSpeedOut;
  }
  return copy;
}

/**
 * Pure projection for `regionStats`.
 */
export function pruneRegionStatsForGuest(regionStats, hiddenMetrics) {
  const hiddenSet = toHiddenSet(hiddenMetrics);
  if (hiddenSet.has('location')) return undefined;
  return regionStats && typeof regionStats === 'object' ? { ...regionStats } : {};
}

/**
 * Pure projection for `sysConfig` on guest exit paths.
 */
export function pruneSysConfigForGuest(sysConfig, hiddenMetrics) {
  const keys = normalizeGuestHiddenMetrics(hiddenMetrics);
  const hiddenSet = new Set(keys);
  const copy = sysConfig && typeof sysConfig === 'object' ? { ...sysConfig } : {};
  if (keys.length) copy.guest_hidden_metrics = keys;
  else delete copy.guest_hidden_metrics;
  if (hiddenSet.has('traffic')) copy.show_tf = false;
  if (hiddenSet.has('price')) copy.show_price = false;
  if (hiddenSet.has('expiry')) copy.show_expire = false;
  if (hiddenSet.has('probes')) copy.show_three_net_details = false;
  return copy;
}

/**
 * Pure projection for a single realtime sample (`{ ts, data }` / `{ payload }` / `{ metrics }`).
 */
export function pruneSampleForGuest(sample, hiddenMetrics) {
  if (!sample || typeof sample !== 'object') return sample;
  const hiddenSet = toHiddenSet(hiddenMetrics);
  const stripped = collectStrippedFields(hiddenSet);
  return stripObjectFields(sample, stripped, 0);
}

/**
 * Pure projection for `latestReportUpdates` / DO WS `batchUpdate` updates array.
 */
export function pruneBroadcastUpdateForGuest(update, hiddenMetrics) {
  if (!update || typeof update !== 'object') return update;
  const hiddenSet = toHiddenSet(hiddenMetrics);
  const stripped = collectStrippedFields(hiddenSet);
  const copy = { ...update };
  if (Array.isArray(update.samples)) {
    copy.samples = update.samples.map(sample => stripObjectFields(sample, stripped, 0));
  }
  if (update.payload && typeof update.payload === 'object' && !Array.isArray(update.payload)) {
    copy.payload = stripObjectFields(update.payload, stripped, 0);
  }
  return copy;
}

export function pruneLatestReportUpdatesForGuest(updates, hiddenMetrics) {
  if (!Array.isArray(updates)) return [];
  const hiddenSet = toHiddenSet(hiddenMetrics);
  return updates.map(u => pruneBroadcastUpdateForGuest(u, hiddenSet));
}

/**
 * Pure projection for a single `/api/history/all` or static history shard row.
 */
export function pruneHistoryRowForGuest(row, hiddenMetrics) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const hiddenSet = toHiddenSet(hiddenMetrics);
  const stripped = collectStrippedFields(hiddenSet);
  return stripObjectFields(row, stripped, 0);
}

/**
 * Pure projection for `/api/history/archive` response when `probes` is hidden.
 */
export function pruneLatencyArchiveForGuest(archive, hiddenMetrics) {
  const hiddenSet = toHiddenSet(hiddenMetrics);
  if (!hiddenSet.has('probes')) return archive;
  if (!archive || typeof archive !== 'object') {
    return { points: [], totalDays: 0, sinceDay: null };
  }
  return {
    ...archive,
    totalDays: 0,
    sinceDay: null,
    points: []
  };
}

/**
 * Full dashboard payload projection for guest exits (`/api/servers`, shield snapshots, R2 static snapshots).
 */
export function pruneDashboardForGuest(data, hiddenMetrics) {
  if (!data || typeof data !== 'object') return data;
  const keys = normalizeGuestHiddenMetrics(hiddenMetrics);
  const hiddenSet = new Set(keys);
  const pruned = {
    ...data,
    servers: Array.isArray(data.servers)
      ? data.servers.map(srv => pruneServerForGuest(srv, hiddenSet))
      : [],
    latestReportUpdates: pruneLatestReportUpdatesForGuest(data.latestReportUpdates, hiddenSet),
    stats: pruneDashboardStatsForGuest(data.stats, hiddenSet),
    sysConfig: pruneSysConfigForGuest(data.sysConfig, hiddenSet)
  };
  const nextRegions = pruneRegionStatsForGuest(data.regionStats, hiddenSet);
  if (nextRegions === undefined) {
    delete pruned.regionStats;
  } else {
    pruned.regionStats = nextRegions;
  }
  return pruned;
}

/**
 * Frontend helper: map a table column key to its controlling guest-hidden metric key(s).
 */
export function getColumnGuestMetricKeys(colKey) {
  if (!colKey) return [];
  if (colKey === 'cpu') return ['cpuLoad'];
  if (colKey === 'memory') return ['memory'];
  if (colKey === 'disk') return ['disk'];
  if (colKey === 'traffic') return ['traffic'];
  if (colKey === 'rate') return ['rate', 'traffic'];
  if (colKey === 'gpu') return ['gpu'];
  if (colKey === 'connections' || colKey === 'processes') return ['connections'];
  if (colKey === 'ipStack') return ['location'];
  if (colKey === 'osKernel') return ['system'];
  if (colKey === 'tags') return ['tags'];
  if (colKey.startsWith('latency_') || colKey.startsWith('probe_')) return ['probes'];
  return [];
}

/**
 * Frontend helper: map a sortKey to its controlling guest-hidden metric key (if any).
 */
export function getSortGuestMetricKey(sortKey) {
  if (!sortKey) return null;
  if (sortKey === 'cpu' || sortKey === 'load') return 'cpuLoad';
  if (sortKey === 'memory') return 'memory';
  if (sortKey === 'disk') return 'disk';
  if (sortKey === 'trafficUsed' || sortKey === 'trafficRemaining') return 'traffic';
  if (sortKey === 'bandwidth') return 'rate';
  if (sortKey === 'latency' || sortKey === 'packetLoss' || sortKey.startsWith('latency_') || sortKey.startsWith('probe_')) {
    return 'probes';
  }
  return null;
}
