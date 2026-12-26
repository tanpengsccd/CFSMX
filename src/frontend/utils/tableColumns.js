import { probeSortKey } from './nodeSort.js'
import { parseGpuInfo } from './format.js'
import { normalizeProbeValue, PROBE_DEFS, resolveProbeLabel } from './latencyTriState.js'
import { NARROW_VIEWPORT_BREAKPOINT_PX } from './viewport.js'
import { getColumnGuestMetricKeys, toHiddenSet } from '../../shared/guestHiddenMetrics.js'

export const BASE_ANCHOR_COLUMNS = Object.freeze(['name'])
export const DEFAULT_HIDDEN_COLUMNS = Object.freeze(['connections', 'processes', 'joinTime', 'osKernel', 'tags'])

// 表头与表体共用列顺序、宽度和冻结偏移。
export const TABLE_COLUMNS = Object.freeze([
  {
    key: 'batchSelect',
    group: 'anchor',
    labelKey: 'colBatch',
    widthPx: 44,
    hideable: false,
    resizable: false,
    requiresBatchMode: true,
    purposeZh: '批量勾选节点或拖动左侧手柄调整展示顺序。',
    purposeEn: 'Select nodes for batch actions or drag handle to reorder.'
  },
  {
    key: 'name',
    group: 'anchor',
    labelKey: 'colNode',
    widthPx: 224,
    minWidthPx: 176,
    sortable: true,
    sortKey: 'name',
    hideable: false,
    purposeZh: '节点名称、系统、地区、在线时长及续费信息。悬停查看地区与 IP（如可用），点击整行打开节点详情弹窗。',
    purposeEn: 'Name, OS, region, uptime and billing. Hover for region and IP if available. Click the row for details.'
  },
  {
    key: 'cpu',
    group: 'core',
    labelKey: 'colCpu',
    widthPx: 130,
    minWidthPx: 118,
    sortable: true,
    sortKey: 'cpu',
    hideable: false,
    purposeZh: '当前 CPU 占用和 1、5 分钟负载。悬停查看 15 分钟负载。',
    purposeEn: 'CPU usage and 1/5 min load. Hover for 15 min load.'
  },
  {
    key: 'memory',
    group: 'core',
    labelKey: 'colMemory',
    widthPx: 144,
    minWidthPx: 124,
    sortable: true,
    sortKey: 'memory',
    hideable: false,
    purposeZh: '内存占用和容量。靛蓝副条显示 Swap 使用率。',
    purposeEn: 'RAM usage and capacity. The indigo bar shows Swap usage when available.'
  },
  {
    key: 'disk',
    group: 'core',
    labelKey: 'colDisk',
    widthPx: 144,
    minWidthPx: 124,
    sortable: true,
    sortKey: 'disk',
    hideable: false,
    purposeZh: '主分区使用率、已用和总容量。有读写数据时同步显示速率。',
    purposeEn: 'Disk usage, capacity and read/write speeds when available.'
  },
  {
    key: 'traffic',
    group: 'core',
    labelKey: 'colTraffic',
    widthPx: 210,
    minWidthPx: 182,
    sortable: true,
    sortKey: 'trafficUsed',
    hideable: false,
    requiresTrafficConfig: true,
    purposeZh: '本周期流量占比与收发量。悬停查看剩余配额、重置日和预计可用时长。',
    purposeEn: 'Cycle traffic usage %, remaining quota, reset day, and burn-rate usable forecast.'
  },
  {
    key: 'rate',
    sortable: true, sortKey: 'bandwidth',
    group: 'core',
    labelKey: 'colRate',
    widthPx: 126,
    minWidthPx: 108,
    hideable: true,
    purposeZh: '实时上传（↑）和下载（↓）速率，以及开机以来的累计流量。',
    purposeEn: 'Live upload (↑) and download (↓) speeds with totals since boot.'
  },
  // 3-net independent carrier columns (CT / CU / CM) with unified timeframe selector (now / 30m / 1h / 2h)
  ...PROBE_DEFS.slice(0, 3).map(def => ({
    key: `latency_${def.key}`,
    sortable: true, sortKey: probeSortKey(def.key),
    carrierKey: def.key,
    probeDef: def,
    group: 'core',
    labelKey: null,
    widthPx: 116,
    minWidthPx: 108,
    hideable: true,
    requiresLatencyConfig: true,
    purposeZh: '该运营商独立探测延迟趋势小图与所选时间段（实时 / 30m / 1h / 2h）统计均值；即时超时优先，点击弹出三网延迟/丢包详情图。',
    purposeEn: 'Per-carrier latency sparkline and timeframe average (Now / 30m / 1h / 2h); live timeout takes priority, click to open latency modal.'
  })),

  // 4th carrier (BGP/Broadnet) grouped directly adjacent to CT/CU/CM in Detail mode for side-by-side latency comparison
  {
    key: `probe_${PROBE_DEFS[3].key}`,
    sortable: true, sortKey: probeSortKey(PROBE_DEFS[3].key),
    probeKey: PROBE_DEFS[3].key,
    probeDef: PROBE_DEFS[3],
    group: 'extended',
    labelKey: null,
    widthPx: 112,
    minWidthPx: 100,
    hideable: true,
    purposeZh: '该节点到对应线路（BGP）的实时往返延迟 (RTT) 与丢包率；未配置留空，即时超时优先显示“超时”。',
    purposeEn: 'Measured RTT latency and packet loss to BGP; blank if disabled, live timeout takes priority.'
  },

  // Optional custom probe nodes 1..4 grouped alongside the 4 carrier latency columns
  ...PROBE_DEFS.slice(4).map(def => ({
    key: `probe_${def.key}`,
    sortable: true, sortKey: probeSortKey(def.key),
    probeKey: def.key,
    probeDef: def,
    group: 'extended',
    labelKey: null,
    widthPx: 102,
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
    key: 'gpu',
    group: 'extended',
    labelKey: 'colGpu',
    widthPx: 144,
    minWidthPx: 120,
    hideable: true,
    optionalCheck: servers => servers.some(s => parseGpuInfo(s?.gpu_info).length > 0),
    purposeZh: '节点搭载的独立显卡型号及实时核心占用率；无 GPU 时留空占位。',
    purposeEn: 'GPU device model and compute utilization %; blank if no GPU.'
  },
  {
    key: 'connections',
    group: 'extended',
    labelKey: 'colConnections',
    widthPx: 112,
    hideable: true,
    purposeZh: '当前活跃的 TCP 与 UDP 套接字连接数；异常激增通常反映高并发或异常连接。',
    purposeEn: 'Active TCP and UDP socket connection counts.'
  },
  {
    key: 'processes',
    group: 'extended',
    labelKey: 'colProcesses',
    widthPx: 86,
    hideable: true,
    purposeZh: '操作系统当前驻留的进程总数，持续异常攀升可能存在僵尸进程或进程泄漏。',
    purposeEn: 'Total running OS process count.'
  },
  {
    key: 'ipStack',
    group: 'extended',
    labelKey: 'colIpAddress',
    widthPx: 168,
    hideable: true,
    purposeZh: '节点公网 IPv4 / IPv6 地址（后端返回真实 IP 时直接显示并支持点击复制；公开脱敏模式下显示 v4/v6 可达性）。',
    purposeEn: 'Public IPv4 / IPv6 address (displays & copies real IP when returned by backend, falls back to v4/v6 reachability).'
  },
  {
    key: 'joinTime',
    group: 'extended',
    labelKey: 'colJoinTime',
    widthPx: 98,
    hideable: true,
    purposeZh: '该节点首次加入监控平台的创建日期。',
    purposeEn: 'Date when the node was first added to CFSMX.'
  },
  {
    key: 'osKernel',
    group: 'extended',
    labelKey: 'colOsKernel',
    widthPx: 164,
    hideable: true,
    purposeZh: '完整操作系统版本、Linux/系统内核版本与探针 Agent 版本，便于运维排查兼容性。',
    purposeEn: 'Full OS distribution, kernel build, and monitoring agent version.'
  },

  {
    key: 'tags',
    group: 'extended',
    labelKey: 'colTags',
    widthPx: 156,
    hideable: true,
    purposeZh: '管理员为节点标注的自定义业务/线路标签；未设置标签时留空占位。',
    purposeEn: 'Custom node tags configured by the administrator.'
  },
  {
    key: 'ddns',
    group: 'core',
    labelKey: 'colDdns',
    widthPx: 218,
    minWidthPx: 170,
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
  return !['batchSelect', 'actions'].includes(col.key)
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

export function getColumnLabel(col, sysConfig = {}, translateFn = k => k, options = {}) {
  if (col.probeDef) {
    return resolveProbeLabel(col.probeDef, sysConfig)
  }
  if (col.key === 'rate') {
    const applyGuestMask = options.guestView === true || sysConfig?._guestView === true
    if (applyGuestMask) {
      const hidden = toHiddenSet(options.guestHiddenMetrics ?? sysConfig?.guest_hidden_metrics)
      const hideRate = hidden.has('rate')
      const hideTraffic = hidden.has('traffic')
      if (hideTraffic && !hideRate) return translateFn('colRateLiveOnly')
      if (hideRate && !hideTraffic) return translateFn('colRateCumOnly')
    }
  }
  return translateFn(col.labelKey || col.key)
}

export function getColumnPurpose(col, lang = 'zh') {
  return String(lang || '').startsWith('zh') ? col.purposeZh : col.purposeEn
}

// 两侧冻结列最多占 60%，中间至少保留 160px 滚动空间。
export function resolveTableLayout({
  allServers = [],
  sysConfig = {},
  isLoggedIn = false,
  adminMode = false,
  batchMode = false,
  coarsePointer = false,
  hiddenKeys = DEFAULT_HIDDEN_COLUMNS,
  columnWidths = {},
  containerWidth = 1440,
  guestHiddenMetrics = null,
  guestView = false
} = {}) {
  const applyGuestMask = guestView || (!isLoggedIn && !adminMode)
  const guestHiddenSet = applyGuestMask
    ? toHiddenSet(guestHiddenMetrics ?? sysConfig?.guest_hidden_metrics)
    : new Set()
  const showTraffic = sysConfig?.show_tf !== false && !guestHiddenSet.has('traffic')
  const showLatency = sysConfig?.show_three_net_details === true && !guestHiddenSet.has('probes')
  const hiddenSet = new Set(Array.isArray(hiddenKeys) ? hiddenKeys : [])

  // Eligible columns (used both for rendering and for ColumnManager popover list).
  // Guest-hidden columns are stripped BEFORE availableColumns so local column preferences
  // can never re-enable hidden metrics.
  const availableColumns = TABLE_COLUMNS.filter((col) => {
    if (col.requiresBatchMode && !(adminMode && batchMode)) return false
    if (col.requiresAdminMode && !adminMode) return false
    if (col.requiresLogin && !isLoggedIn && !adminMode) return false
    if (col.requiresTrafficConfig && !showTraffic) return false
    if ((col.requiresLatencyConfig || col.probeKey) && !showLatency) return false
    if (applyGuestMask && guestHiddenSet.size > 0) {
      if (col.key === 'rate') {
        // Smart half-retention: remove rate column ONLY when both rate & traffic are hidden
        if (guestHiddenSet.has('rate') && guestHiddenSet.has('traffic')) return false
      } else {
        const keys = getColumnGuestMetricKeys(col.key)
        if (keys.length > 0 && keys.every(k => guestHiddenSet.has(k))) return false
      }
    }
    if (col.optionalCheck && !col.optionalCheck(allServers)) return false
    return true
  })

  const visibleColumns = availableColumns.filter(col => !col.hideable || !hiddenSet.has(col.key))
  const pinned = col => col.group === 'anchor'
  const ordered = [...visibleColumns.filter(pinned), ...visibleColumns.filter(col => !pinned(col))]

  const customWidths = columnWidths && typeof columnWidths === 'object' ? columnWidths : {}
  const hasAnyRealIp = Array.isArray(allServers) && allServers.some(s =>
    Boolean(
      s?.ip_v4_address ||
      s?.ip_v6_address ||
      (typeof s?.ip_v4 === 'string' && s.ip_v4.includes('.')) ||
      (typeof s?.ip_v6 === 'string' && s.ip_v6.includes(':'))
    )
  )
  const width = Number.isFinite(containerWidth) ? containerWidth : 1440
  const compactActions = coarsePointer || width < NARROW_VIEWPORT_BREAKPOINT_PX || batchMode
  const resolvedWidth = (col) => {
    if (col.key === 'actions' && adminMode) return compactActions ? 48 : 104
    if (isColumnResizable(col) && Object.prototype.hasOwnProperty.call(customWidths, col.key)) {
      const clamped = clampColumnWidth(col, customWidths[col.key])
      if (clamped !== null) return clamped
    }
    if (col.key === 'ipStack' && !hasAnyRealIp && !isLoggedIn) {
      return 84
    }
    return col.widthPx
  }

  // Effective widths are local to this layout. Never mutate saved preferences.
  const minScrollWidth = 160
  const budget = Math.max(0, Math.floor(Math.min(width * 0.6, width - minScrollWidth)))
  const widths = new Map(ordered.map(col => [col.key, resolvedWidth(col)]))
  let rightStickyWidth = widths.get('actions') || 0
  let left = ordered.filter(pinned)
  const frozenWidth = () => left.reduce((n, c) => n + widths.get(c.key), rightStickyWidth)
  const excess = () => frozenWidth() - budget
  const narrowGuardActive = excess() > 0
  // 两侧放不下时先释放右侧冻结，名称列仍可通过展开按钮进入操作区。
  const minNameWidth = 148
  const minAnchors = minNameWidth + (widths.get('batchSelect') || 0)
  if (minAnchors <= budget && minAnchors + rightStickyWidth > budget) rightStickyWidth = 0
  if (excess() > 0 && left.length) widths.set('name', Math.max(minNameWidth, widths.get('name') - excess()))
  // 极窄屏取消冻结后也保持紧凑标题，首屏仍可见 CPU 数值。
  if (excess() > 0) left = []
  if (excess() > 0) rightStickyWidth = 0
  const effectiveStickyKeys = new Set(left.map(c => c.key))
  // 滑至末端时，DDNS 开关和同步按钮同时可见，不被两侧冻结列遮挡。
  if (compactActions && widths.has('ddns') && !effectiveStickyKeys.has('ddns')) {
    const available = Math.max(minScrollWidth, width - frozenWidth())
    widths.set('ddns', Math.min(widths.get('ddns'), available))
  }

  let leftOffset = 0
  let lastStickyKey = null
  const finalColumns = ordered.map((col) => {
    const widthPx = widths.get(col.key)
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
    compactActions,
    narrowGuardActive
  }
}

// 两个原生滚动区同帧对齐。忽略上一次写入的回声，避免反向打断惯性滚动。
export function createTableScrollSync(header, body) {
  const written = new WeakMap()
  const clamp = (el, x) => Math.max(0, Math.min(x, el.scrollWidth - el.clientWidth))
  function syncScroll({ currentTarget: source }) {
    const target = source === header.value ? body.value : header.value
    const echo = written.get(source) === source.scrollLeft
    written.delete(source)
    if (!target || echo) return
    const left = clamp(target, clamp(source, source.scrollLeft))
    if (target.scrollLeft === left) return
    target.scrollLeft = left
    written.set(target, target.scrollLeft)
  }
  function scrollHeader(event) {
    const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0)
    if (!dx || event.ctrlKey) return
    event.preventDefault()
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? header.value.clientWidth : 1
    header.value.scrollLeft = clamp(header.value, header.value.scrollLeft + dx * scale)
    syncScroll(event)
  }
  return { syncScroll, scrollHeader }
}
