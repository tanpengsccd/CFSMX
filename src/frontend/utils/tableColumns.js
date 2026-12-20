import { hasValidDiskIo, parseGpuInfo } from './format.js'
import { normalizeProbeValue, PROBE_DEFS, resolveProbeLabel } from './latencyTriState.js'

export const BASE_ANCHOR_COLUMNS = Object.freeze(['os', 'name'])

export const DEFAULT_PINNED_COLUMNS = Object.freeze([
  'os',
  'name'
])

/**
 * Complete canonical column definitions for NodeList (Compact & Detail modes).
 * - `group: 'anchor'`   -> Always leftmost & pinned on desktop
 * - `group: 'compact'`  -> Shown in both Compact & Detail modes
 * - `group: 'extended'` -> Shown in Detail mode; missing values render pure blank space
 * - `group: 'action'`   -> Logged-in edit button (pinned to the right edge)
 * - `singleOnly: true`  -> Shown in Detail Single-Line mode; absorbed into primary column's 2nd line in Multi-Line mode
 * - `optionalCheck`     -> Only displayed as a column when at least 1 node in the site has this data
 */
export const TABLE_COLUMNS = Object.freeze([
  {
    key: 'batchSelect',
    group: 'anchor',
    labelKey: 'colBatch',
    widthPx: 44,
    pinnable: false,
    hideable: false,
    resizable: false,
    requiresBatchMode: true,
    purposeZh: '批量勾选节点或拖动左侧手柄调整展示顺序。',
    purposeEn: 'Select nodes for batch actions or drag handle to reorder.'
  },
  {
    key: 'os',
    group: 'anchor',
    labelKey: 'colOs',
    widthPx: 44,
    pinnable: false,
    hideable: false,
    purposeZh: '服务器操作系统发行版图标（行背景浅绿表示在线，浅红表示离线）。',
    purposeEn: 'Server operating system icon (light green row = online, light red row = offline).'
  },
  {
    key: 'name',
    group: 'anchor',
    labelKey: 'colNode',
    widthPx: 172,
    multiWidthPx: 172,
    sortable: true,
    sortKey: 'name',
    pinnable: false,
    hideable: false,
    purposeZh: '节点名称与所在地区旗帜；悬停查看地区与 IP（如可用），点击整行打开节点详情弹窗。',
    purposeEn: 'Node name and region flag; hover for region & IP (if available), click row for detail modal.'
  },
  {
    key: 'cpu',
    group: 'compact',
    labelKey: 'colCpu',
    widthPx: 84,
    multiWidthPx: 118,
    sortable: true,
    sortKey: 'cpu',
    pinnable: true,
    hideable: false,
    purposeZh: '处理器当前占用百分比；多行详情模式下同步展示 1/5/15 分钟系统负载。',
    purposeEn: 'Current CPU utilization %; multi-line detail mode also shows 1/5/15m load avg.'
  },
  {
    key: 'memory',
    group: 'compact',
    labelKey: 'colMemory',
    widthPx: 88,
    multiWidthPx: 148,
    sortable: true,
    sortKey: 'memory',
    pinnable: true,
    hideable: false,
    purposeZh: '物理内存 (RAM) 与 Swap 占用：配置 Swap 时在进度条下方显示 2px 副条；多行模式第 2 行同步展示 RAM 与 Swap 精确用量。',
    purposeEn: 'Physical RAM & Swap usage: shows a 2px Swap mini bar underneath when Swap exists; multi-line mode displays RAM & Swap details.'
  },
  {
    key: 'disk',
    group: 'compact',
    labelKey: 'colDisk',
    widthPx: 80,
    multiWidthPx: 98,
    sortable: true,
    sortKey: 'disk',
    pinnable: true,
    hideable: false,
    purposeZh: '主存储分区硬盘占用比例；多行详情模式下同步展示已用/总容量。',
    purposeEn: 'Disk space usage %; multi-line detail mode also shows used/total storage.'
  },
  {
    key: 'traffic',
    group: 'compact',
    labelKey: 'colTraffic',
    widthPx: 284,
    multiWidthPx: 284,
    minWidthPx: 220,
    sortable: true,
    sortKey: 'trafficUsed',
    pinnable: true,
    hideable: false,
    requiresTrafficConfig: true,
    purposeZh: '本计费周期流量占比、剩余配额、每月重置日及按日均消耗预估的可用时长；悬停查看完整周期分析。',
    purposeEn: 'Cycle traffic usage %, remaining quota, reset day, and burn-rate usable forecast.'
  },
  {
    key: 'rate',
    group: 'compact',
    labelKey: 'colRate',
    widthPx: 142,
    multiWidthPx: 148,
    minWidthPx: 120,
    pinnable: true,
    hideable: true,
    purposeZh: '网卡当前即时上行 (↑) 与下行 (↓) 传输速率；多行详情模式下同步展示开机累计流量。',
    purposeEn: 'Live interface upload (↑) and download (↓) speed; multi-line mode also shows cumulative boot traffic.'
  },
  // 3-net independent carrier columns (CT / CU / CM) with unified timeframe selector (now / 30m / 1h / 2h)
  ...PROBE_DEFS.slice(0, 3).map(def => ({
    key: `latency_${def.key}`,
    carrierKey: def.key,
    probeDef: def,
    group: 'compact',
    labelKey: null,
    widthPx: 106,
    multiWidthPx: 108,
    minWidthPx: 88,
    pinnable: true,
    hideable: true,
    requiresLatencyConfig: true,
    purposeZh: '该运营商独立探测延迟趋势小图与所选时间段（实时 / 30m / 1h / 2h）统计均值；即时超时优先，点击弹出三网延迟/丢包详情图。',
    purposeEn: 'Per-carrier latency sparkline and timeframe average (Now / 30m / 1h / 2h); live timeout takes priority, click to open latency modal.'
  })),

  // 4th carrier (BGP/Broadnet) grouped directly adjacent to CT/CU/CM in Detail mode for side-by-side latency comparison
  {
    key: `probe_${PROBE_DEFS[3].key}`,
    probeKey: PROBE_DEFS[3].key,
    probeDef: PROBE_DEFS[3],
    group: 'extended',
    labelKey: null,
    widthPx: 102,
    pinnable: true,
    hideable: true,
    purposeZh: '该节点到对应线路（BGP）的实时往返延迟 (RTT) 与丢包率；未配置留空，即时超时优先显示“超时”。',
    purposeEn: 'Measured RTT latency and packet loss to BGP; blank if disabled, live timeout takes priority.'
  },

  // Optional custom probe nodes 1..4 grouped alongside the 4 carrier latency columns
  ...PROBE_DEFS.slice(4).map(def => ({
    key: `probe_${def.key}`,
    probeKey: def.key,
    probeDef: def,
    group: 'extended',
    labelKey: null,
    widthPx: 102,
    pinnable: true,
    hideable: true,
    optionalCheck: servers => servers.some(
      s => s._metrics ? s._metrics.probes.some(p => p.key === def.key)
        : normalizeProbeValue(s?.[def.pingField]).state !== 'disabled' || normalizeProbeValue(s?.[def.lossField]).state !== 'disabled'
    ),
    purposeZh: '该节点到自定义探测目标的实时延迟与丢包率；未配置时该格纯留白占位。',
    purposeEn: 'Latency & packet loss to this custom probe target; blank when unconfigured.'
  })),

  // ==================== EXTENDED DETAIL COLUMNS ====================
  {
    key: 'load',
    group: 'extended',
    labelKey: 'colLoad',
    widthPx: 124,
    sortable: true,
    sortKey: 'load',
    pinnable: true,
    hideable: true,
    singleOnly: true,
    purposeZh: '1 / 5 / 15 分钟系统平均负载，反映等待 CPU 或磁盘 I/O 的进程队列长度；通常低于核心数代表充裕。',
    purposeEn: '1 / 5 / 15m load averages reflecting runnable & I/O-waiting queue depth.'
  },
  {
    key: 'coresArch',
    group: 'extended',
    labelKey: 'colCoresArch',
    widthPx: 112,
    pinnable: true,
    hideable: true,
    purposeZh: '处理器逻辑核心数与指令集架构（如 x86_64 / aarch64），悬停查看完整 CPU 型号。',
    purposeEn: 'Logical CPU core count and architecture (x86_64/arm64); hover for CPU model.'
  },
  {
    key: 'ramDetail',
    group: 'extended',
    labelKey: 'colRamDetail',
    widthPx: 134,
    pinnable: true,
    hideable: true,
    singleOnly: true,
    purposeZh: '物理内存与 Swap 的精确已用/总容量，便于直观评估内存余量。',
    purposeEn: 'Exact physical RAM and Swap used vs total capacity.'
  },
  {
    key: 'diskDetail',
    group: 'extended',
    labelKey: 'colDiskDetail',
    widthPx: 112,
    pinnable: true,
    hideable: true,
    singleOnly: true,
    purposeZh: '硬盘已用空间与总容量，用于核对大盘机器的实际剩余存储空间。',
    purposeEn: 'Exact disk space used vs total storage.'
  },
  {
    key: 'diskIo',
    group: 'extended',
    labelKey: 'colDiskIo',
    widthPx: 162,
    pinnable: true,
    hideable: true,
    optionalCheck: servers => servers.some(s => hasValidDiskIo(s?.disk)),
    purposeZh: '实时磁盘读写速率、IOPS、await 响应延迟与繁忙度 (util%)；无磁盘 I/O 数据时留空占位。',
    purposeEn: 'Live disk read/write throughput, IOPS, await latency, and utilization %.'
  },
  {
    key: 'gpu',
    group: 'extended',
    labelKey: 'colGpu',
    widthPx: 132,
    pinnable: true,
    hideable: true,
    optionalCheck: servers => servers.some(s => parseGpuInfo(s?.gpu_info).length > 0),
    purposeZh: '节点搭载的独立显卡型号及实时核心占用率；无 GPU 时留空占位。',
    purposeEn: 'GPU device model and compute utilization %; blank if no GPU.'
  },
  {
    key: 'trafficDetail',
    group: 'extended',
    labelKey: 'colTrafficDetail',
    widthPx: 156,
    pinnable: true,
    hideable: true,
    singleOnly: true,
    requiresTrafficConfig: true,
    purposeZh: '本计费周期月度上行 (↑) 与下行 (↓) 拆分流量，用于判断入站或出站哪侧消耗更高。',
    purposeEn: 'Monthly cycle upload (↑) and download (↓) traffic breakdown.'
  },
  {
    key: 'trafficDaily',
    group: 'extended',
    labelKey: 'colTrafficDaily',
    widthPx: 134,
    pinnable: true,
    hideable: true,
    singleOnly: true,
    requiresTrafficConfig: true,
    purposeZh: '本周期日均流量消耗速率（重置首日按至少 1 天平滑防抖）与距下次重置天数。',
    purposeEn: 'Smoothed cycle daily average burn rate and days remaining until reset.'
  },
  {
    key: 'netTotal',
    group: 'extended',
    labelKey: 'colNetTotal',
    widthPx: 148,
    pinnable: true,
    hideable: true,
    singleOnly: true,
    purposeZh: '自上次开机以来网卡累计传输的总上行与总下行流量（区别于按重置日清零的月度统计）。',
    purposeEn: 'Cumulative upload/download bytes since last boot.'
  },
  {
    key: 'connections',
    group: 'extended',
    labelKey: 'colConnections',
    widthPx: 112,
    pinnable: true,
    hideable: true,
    purposeZh: '当前活跃的 TCP 与 UDP 套接字连接数；异常激增通常反映高并发或异常连接。',
    purposeEn: 'Active TCP and UDP socket connection counts.'
  },
  {
    key: 'processes',
    group: 'extended',
    labelKey: 'colProcesses',
    widthPx: 76,
    pinnable: true,
    hideable: true,
    purposeZh: '操作系统当前驻留的进程总数，持续异常攀升可能存在僵尸进程或进程泄漏。',
    purposeEn: 'Total running OS process count.'
  },
  {
    key: 'ipStack',
    group: 'extended',
    labelKey: 'colIpAddress',
    widthPx: 168,
    pinnable: true,
    hideable: true,
    purposeZh: '节点公网 IPv4 / IPv6 地址（后端返回真实 IP 时直接显示并支持点击复制；公开脱敏模式下显示 v4/v6 可达性）。',
    purposeEn: 'Public IPv4 / IPv6 address (displays & copies real IP when returned by backend, falls back to v4/v6 reachability).'
  },
  {
    key: 'uptime',
    group: 'extended',
    labelKey: 'colUptime',
    widthPx: 92,
    pinnable: true,
    hideable: true,
    purposeZh: '服务器自上次启动以来持续稳定运行的时长，便于发现意外重启。',
    purposeEn: 'Continuous uptime since last system boot.'
  },
  {
    key: 'joinTime',
    group: 'extended',
    labelKey: 'colJoinTime',
    widthPx: 98,
    sortable: true,
    sortKey: 'joinTime',
    pinnable: true,
    hideable: true,
    purposeZh: '该节点首次加入监控平台的创建日期，也是“按加入时间”排序的依据。',
    purposeEn: 'Date when the node was first added to CFSMX.'
  },
  {
    key: 'osKernel',
    group: 'extended',
    labelKey: 'colOsKernel',
    widthPx: 164,
    pinnable: true,
    hideable: true,
    purposeZh: '完整操作系统版本、Linux/系统内核版本与探针 Agent 版本，便于运维排查兼容性。',
    purposeEn: 'Full OS distribution, kernel build, and monitoring agent version.'
  },
  {
    key: 'billing',
    group: 'extended',
    labelKey: 'colBilling',
    widthPx: 142,
    pinnable: true,
    hideable: true,
    requiresBillingConfig: true,
    purposeZh: '实例费用、计费周期与距到期剩余天数；未设置费用和到期日时留空占位。',
    purposeEn: 'Instance pricing, billing cycle, and remaining days until expiration.'
  },

  {
    key: 'tags',
    group: 'extended',
    labelKey: 'colTags',
    widthPx: 156,
    pinnable: true,
    hideable: true,
    purposeZh: '管理员为节点标注的自定义业务/线路标签；未设置标签时留空占位。',
    purposeEn: 'Custom node tags configured by the administrator.'
  },
  {
    key: 'ddns',
    group: 'compact',
    labelKey: 'colDdns',
    widthPx: 218,
    multiWidthPx: 218,
    minWidthPx: 170,
    pinnable: true,
    hideable: true,
    requiresAdminMode: true,
    purposeZh: '单节点独立 Cloudflare DDNS 开关、绑定域名、IP 漂移状态及一键立即同步。',
    purposeEn: 'Per-node independent Cloudflare DDNS toggle, bound FQDN, IP drift status, and 1-click sync.'
  },
  {
    key: 'actions',
    group: 'action',
    labelKey: 'colActions',
    widthPx: 62,
    pinnable: false,
    hideable: false,
    stickyRight: true,
    requiresLogin: true,
    purposeZh: '已登录管理员快捷编辑节点（固定在右侧；桌面端页内弹窗，窄屏新标签打开）。',
    purposeEn: 'Logged-in edit shortcut (pinned right; opens modal on desktop, new tab on narrow screens).'
  }
])

export const DEFAULT_MIN_COL_WIDTH = 64
export const DEFAULT_MAX_COL_WIDTH = 520

export function isColumnResizable(col) {
  if (!col) return false
  if (col.resizable === false) return false
  return !['batchSelect', 'os', 'actions'].includes(col.key)
}

export function getColumnWidthBounds(col) {
  const min = Number(col?.minWidthPx) > 0
    ? Number(col.minWidthPx)
    : (col?.key === 'name' ? 110 : col?.key === 'traffic' ? 150 : DEFAULT_MIN_COL_WIDTH)
  const max = Number(col?.maxWidthPx) > 0 ? Number(col.maxWidthPx) : DEFAULT_MAX_COL_WIDTH
  return { min, max }
}

export function clampColumnWidth(col, rawWidth) {
  const n = Math.round(Number(rawWidth))
  if (!Number.isFinite(n) || n <= 0) return null
  const { min, max } = getColumnWidthBounds(col)
  return Math.max(min, Math.min(max, n))
}

export function getColumnLabel(col, sysConfig = {}, translateFn = k => k) {
  if (col.key === 'billing' && sysConfig.show_price === false) return translateFn('expire')
  if (col.key === 'billing' && sysConfig.show_expire === false) return translateFn('price')
  if (col.probeDef) {
    return resolveProbeLabel(col.probeDef, sysConfig)
  }
  return translateFn(col.labelKey || col.key)
}

export function getColumnPurpose(col, lang = 'zh') {
  return String(lang || '').startsWith('zh') ? col.purposeZh : col.purposeEn
}

/**
 * Computes ordered columns, sticky left offsets, and responsive narrow-screen freeze protection.
 *
 * Rules:
 * 1. In Compact mode: only `anchor`, `compact`, and logged-in `action` columns are shown (no horizontal sprawl).
 * 2. In Detail mode:
 *    - `singleOnly` columns are included when `rowDensity === 'single'`, absorbed into compact columns when `'multi'`.
 *    - `optionalCheck` columns (diskIo, gpu, node_1..4) appear only when >=1 server in `allServers` has data.
 *    - User-hidden columns (`hiddenKeys`) are excluded (anchors & non-hideable core columns stay visible).
 *    - Pinned columns (`pinnedKeys`, always including anchors) are moved to the LEFT in canonical order.
 * 3. Both frozen edges share a 60% budget and leave at least 160px scrollable.
 */
export function resolveTableLayout({
  detailMode = false,
  rowDensity = 'single',
  allServers = [],
  sysConfig = {},
  isLoggedIn = false,
  adminMode = false,
  batchMode = false,
  pinnedKeys = DEFAULT_PINNED_COLUMNS,
  hiddenKeys = [],
  columnWidths = {},
  containerWidth = 1440
} = {}) {
  const showTraffic = sysConfig?.show_tf !== false
  const showLatency = sysConfig?.show_three_net_details === true
  const showBilling = sysConfig?.show_price !== false || sysConfig?.show_expire !== false
  const pinnedSet = new Set([...BASE_ANCHOR_COLUMNS, ...(Array.isArray(pinnedKeys) ? pinnedKeys : [])])
  const hiddenSet = new Set(Array.isArray(hiddenKeys) ? hiddenKeys : [])
  const isMulti = detailMode && rowDensity === 'multi'

  // Eligible columns (used both for rendering and for ColumnManager popover list)
  const availableColumns = TABLE_COLUMNS.filter((col) => {
    if (col.requiresBatchMode && !(adminMode && batchMode)) return false
    if (col.requiresAdminMode && !adminMode) return false
    if (col.requiresLogin && !isLoggedIn && !adminMode) return false
    if (col.requiresTrafficConfig && !showTraffic) return false
    if ((col.requiresLatencyConfig || col.probeKey) && !showLatency) return false
    if (col.requiresBillingConfig && !showBilling) return false
    if (!detailMode && col.group === 'extended') return false
    if (isMulti && col.singleOnly) return false
    if (col.optionalCheck && !col.optionalCheck(allServers)) return false
    return true
  })

  // Apply user visibility filter (only in Detail mode for hideable columns)
  const visibleColumns = availableColumns.filter((col) => {
    if (!detailMode) return true
    if (col.hideable && hiddenSet.has(col.key)) return false
    return true
  })

  // Partition into pinned (left) and scrollable (right) when in Detail mode
  let ordered
  if (detailMode) {
    const pinnedCols = visibleColumns.filter(col => col.group === 'anchor' || (col.pinnable && pinnedSet.has(col.key)))
    const scrollCols = visibleColumns.filter(col => !(col.group === 'anchor' || (col.pinnable && pinnedSet.has(col.key))))
    ordered = [...pinnedCols, ...scrollCols]
  } else {
    ordered = visibleColumns
  }

  const customWidths = columnWidths && typeof columnWidths === 'object' ? columnWidths : {}
  const hasAnyRealIp = Array.isArray(allServers) && allServers.some(s =>
    Boolean(
      s?.ip_v4_address ||
      s?.ip_v6_address ||
      (typeof s?.ip_v4 === 'string' && s.ip_v4.includes('.')) ||
      (typeof s?.ip_v6 === 'string' && s.ip_v6.includes(':'))
    )
  )
  const resolvedWidth = (col) => {
    if (col.key === 'actions' && adminMode) return 104
    if (isColumnResizable(col) && Object.prototype.hasOwnProperty.call(customWidths, col.key)) {
      const clamped = clampColumnWidth(col, customWidths[col.key])
      if (clamped !== null) return clamped
    }
    if (col.key === 'ipStack' && !hasAnyRealIp && !isLoggedIn) {
      return 84
    }
    return isMulti && col.multiWidthPx ? col.multiWidthPx : col.widthPx
  }

  // Effective widths are local to this layout. Never mutate saved preferences.
  const width = Number.isFinite(containerWidth) ? containerWidth : 1440
  const budget = Math.max(0, Math.floor(Math.min(width * 0.6, width - 160)))
  const widths = new Map(ordered.map(col => [col.key, resolvedWidth(col)]))
  let rightStickyWidth = widths.get('actions') || 0
  let left = detailMode ? ordered.filter(c => c.group === 'anchor' || (c.pinnable && pinnedSet.has(c.key))) : []
  const excess = () => left.reduce((n, c) => n + widths.get(c.key), rightStickyWidth) - budget
  const narrowGuardActive = excess() > 0
  if (excess() > 0) left = left.filter(c => c.group === 'anchor')
  if (excess() > 0 && left.length) widths.set('name', Math.max(96, widths.get('name') - excess()))
  if (excess() > 0 && rightStickyWidth > 44) {
    rightStickyWidth = 44
    widths.set('actions', 44)
  }
  if (excess() > 0) {
    left = []
    // Once unpinned, the name is scrollable and can use its original width.
    const name = ordered.find(c => c.key === 'name')
    if (name) widths.set('name', resolvedWidth(name))
  }
  if (excess() > 0) rightStickyWidth = 0
  const effectiveStickyKeys = new Set(left.map(c => c.key))

  let leftOffset = 0
  let lastStickyKey = null
  const finalColumns = ordered.map((col) => {
    const widthPx = widths.get(col.key)
    const isPinnedPref = col.group === 'anchor' || (col.pinnable && pinnedSet.has(col.key))
    const isSticky = effectiveStickyKeys.has(col.key)
    const isStickyRight = Boolean(col.stickyRight && rightStickyWidth)
    const stickyLeft = isSticky ? leftOffset : null
    const stickyRightOffset = isStickyRight ? 0 : null
    if (isSticky) {
      leftOffset += widthPx
      lastStickyKey = col.key
    }
    return {
      ...col,
      effectiveWidthPx: widthPx,
      hasCustomWidth: isColumnResizable(col) && Object.prototype.hasOwnProperty.call(customWidths, col.key),
      resizable: isColumnResizable(col),
      isPinnedPref,
      isSticky,
      stickyLeft,
      isLastSticky: false,
      isStickyRight,
      stickyRight: stickyRightOffset
    }
  })

  if (lastStickyKey) {
    const target = finalColumns.find(c => c.key === lastStickyKey)
    if (target) target.isLastSticky = true
  }

  const totalWidthPx = finalColumns.reduce((sum, c) => sum + c.effectiveWidthPx, 0)

  return {
    columns: finalColumns,
    availableColumns: availableColumns.filter(c => c.group !== 'anchor' && c.group !== 'action'),
    totalWidthPx,
    pinnedWidthPx: leftOffset,
    rightStickyWidthPx: rightStickyWidth,
    narrowGuardActive
  }
}
