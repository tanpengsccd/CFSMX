<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import NodeMetrics from './NodeMetrics.vue'
import NodeExpansion from './NodeExpansion.vue'
import { alertTone } from '../utils/metricCatalog.js'
import { getFlagRegionCode } from '../utils/api.js'
import { getBackendStaticAssetUrl } from '../utils/config.js'
import { LATENCY_TIMEFRAMES } from '../utils/constants.js'
import {
  formatAgentVersion,
  formatBytes,
  formatBytesCompact,
  formatMb,
  formatMbCompact,
  formatSpeed,
  formatSpeedCompact,
  getUsageTone,
  hasValidDiskIo,
  parseGpuInfo
} from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'
import { pingLabel, lossLabel } from '../utils/latencyTriState.js'
import { getOSDisplayName, getOSIconPath } from '../utils/osIcon.js'
import { getRegionDisplayName } from '../utils/regionNames.js'
import { copyTextToClipboard, getServerIpInfo } from '../utils/server.js'
import { clampColumnWidth, getColumnLabel, getColumnPurpose, resolveTableLayout } from '../utils/tableColumns.js'
import { formatDateTime, formatShortDate, formatUptime } from '../utils/time.js'
import { formatDaysLeft } from '../utils/trafficForecast.js'
import CarrierSparklineCell from './CarrierSparklineCell.vue'
import TrafficTooltipContent from './TrafficTooltipContent.vue'
import HoverTooltip from './ui/HoverTooltip.vue'
import ProgressBar from './ui/ProgressBar.vue'

import { hostActivation } from '../utils/viewport.js'

const AdminRowActions = defineAsyncComponent(() => import('./admin/AdminRowActions.vue'))
const activation = hostActivation()
const expandedKey = defineModel('expandedKey', { type: String, default: '' })
const toggleRow = key => { expandedKey.value = expandedKey.value === key ? '' : key }

const props = defineProps({
  ddnsLock: String,
  globalDdnsEnabled: Boolean,
  servers: { type: Array, required: true },
  allServers: { type: Array, default: () => [] },
  sysConfig: { type: Object, default: () => ({}) },
  isLoggedIn: { type: Boolean, default: false },
  adminMode: { type: Boolean, default: false },
  band: { type: String, default: 'l' },
  canReorder: Boolean,
  batchMode: { type: Boolean, default: false },
  selectedIds: { type: Array, default: () => [] },
  ddnsBusyMap: { type: Object, default: () => ({}) },
  autoDetail: Boolean,
  detailMode: { type: Boolean, default: false },
  rowDensity: { type: String, default: 'single' },
  pinnedColumns: { type: Array, default: () => [] },
  hiddenColumns: { type: Array, default: () => [] },
  columnWidths: { type: Object, default: () => ({}) },
  latencyWindow: { type: String, default: 'now' },
  sortKey: { type: String, default: 'default' },
  sortDir: { type: Number, default: 1 }
})

const emit = defineEmits([
  'select-node',
  'open-ping',
  'sort',
  'toggle-pin',
  'resize-column',
  'reset-column-width',
  'change-latency-window',
  'layout-meta',
  'toggle-ddns',
  'edit-ddns',
  'sync-ddns',
  'copy-cmd',
  'edit-server',
  'delete-server',
  'toggle-select',
  'toggle-select-all',
  'reorder'
])

const scrollContainerRef = ref(null)
const containerWidth = ref(0)
const resizingKey = ref('')
const copiedKey = ref('')
const draggingId = ref('')
const dragOverId = ref('')
let copyResetTimer = null
let resizeObserver = null
let measureFrame
let activeDragCleanup = null

const selectedSet = computed(() => new Set(props.selectedIds || []))
const allVisibleSelected = computed(() =>
  props.servers.length > 0 && props.servers.every(s => selectedSet.value.has(s._key))
)

const handleRowDragStart = (id, event) => {
  if (!props.canReorder) return
  draggingId.value = id
  try {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(id))
  } catch {}
}

const handleRowDragOver = (id, event) => {
  if (!props.canReorder || !draggingId.value || draggingId.value === id) return
  event.preventDefault()
  dragOverId.value = id
}

const handleRowDrop = (targetId, event) => {
  if (!props.canReorder || !draggingId.value) return
  event.preventDefault()
  const fromId = draggingId.value
  draggingId.value = ''
  dragOverId.value = ''
  if (!fromId || fromId === targetId) return
  const ids = props.servers.map(s => s._key)
  const fromIdx = ids.indexOf(fromId)
  const toIdx = ids.indexOf(targetId)
  if (fromIdx < 0 || toIdx < 0) return
  ids.splice(fromIdx, 1)
  ids.splice(toIdx, 0, fromId)
  emit('reorder', ids)
}

const handleRowDragEnd = () => {
  draggingId.value = ''
  dragOverId.value = ''
}

const moveRow = (index, step) => {
  if (!props.canReorder) return
  const keys = props.servers.map(s => s._key)
  keys.splice(index + step, 0, ...keys.splice(index, 1))
  emit('reorder', keys)
}

const latencyWindowOptions = computed(() => [
  { key: 'now', label: t('latencyWindowNow') },
  { key: '30m', label: t('latencyWindow30m') },
  { key: '1h', label: t('latencyWindow1h') },
  { key: '2h', label: t('latencyWindow2h') }
])

const handleCopyIp = async (rowKey, ip) => {
  if (!ip) return
  const ok = await copyTextToClipboard(ip)
  if (!ok) return
  copiedKey.value = rowKey
  if (copyResetTimer) clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => { copiedKey.value = '' }, 1600)
}

const stopColumnResize = () => {
  if (activeDragCleanup) {
    activeDragCleanup()
    activeDragCleanup = null
  }
  resizingKey.value = ''
}

const startColumnResize = (col, event) => {
  if (!col.resizable) return
  event.stopPropagation()
  event.preventDefault()
  stopColumnResize()

  const headerCell = event.currentTarget?.parentElement
  const startX = event.clientX
  const startWidth = headerCell ? Math.round(headerCell.getBoundingClientRect().width) : col.effectiveWidthPx
  resizingKey.value = col.key

  let rafId = null
  let pendingWidth = startWidth

  const applyPending = () => {
    rafId = null
    const clamped = clampColumnWidth(col, pendingWidth)
    if (clamped !== null) {
      emit('resize-column', { key: col.key, width: clamped })
    }
  }

  const onMove = (e) => {
    pendingWidth = startWidth + (e.clientX - startX)
    if (!rafId) {
      rafId = requestAnimationFrame(applyPending)
    }
  }

  const onUp = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      applyPending()
    }
    stopColumnResize()
  }

  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)

  activeDragCleanup = () => {
    if (rafId) cancelAnimationFrame(rafId)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
}

const measureContainer = () => {
  if (scrollContainerRef.value) {
    const w = scrollContainerRef.value.clientWidth
    if (w > 0) containerWidth.value = w
  }
}

onMounted(() => {
  measureContainer()
  if (typeof ResizeObserver !== 'undefined' && scrollContainerRef.value) {
    // Responsive column changes can resize this same element. Apply them
    // outside the observer delivery cycle when crossing layout bands.
    resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(measureFrame)
      measureFrame = requestAnimationFrame(measureContainer)
    })
    resizeObserver.observe(scrollContainerRef.value)
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', measureContainer)
  }
})

onBeforeUnmount(() => {
  stopColumnResize()
  if (copyResetTimer) clearTimeout(copyResetTimer)
  cancelAnimationFrame(measureFrame)
  if (resizeObserver) resizeObserver.disconnect()
  else if (typeof window !== 'undefined') window.removeEventListener('resize', measureContainer)
})

const isMultiLine = computed(() => props.detailMode && props.rowDensity === 'multi')

const layoutFor = detailMode => resolveTableLayout({
  detailMode,
  rowDensity: props.rowDensity,
  allServers: props.allServers.length > 0 ? props.allServers : props.servers,
  sysConfig: props.sysConfig,
  isLoggedIn: props.isLoggedIn,
  adminMode: props.adminMode,
  batchMode: props.batchMode,
  pinnedKeys: props.pinnedColumns,
  hiddenKeys: props.hiddenColumns,
  columnWidths: props.columnWidths,
  containerWidth: containerWidth.value
})
const layout = computed(() => layoutFor(props.detailMode))

watch(
  () => ({
    fitsDetail: props.autoDetail && layoutFor(true).totalWidthPx <= containerWidth.value,
    availableColumns: layout.value.availableColumns,
    narrowGuardActive: layout.value.narrowGuardActive
  }),
  meta => emit('layout-meta', meta),
  { immediate: true }
)

const summary = computed(() => !props.detailMode && (
  props.band !== 'l' || props.batchMode || layout.value.totalWidthPx > containerWidth.value
))
const hasAnyCustomWidth = computed(() => layout.value.columns.some(c => c.hasCustomWidth))

// Compute CSS grid template: in Compact mode without custom widths, stretch nicely to 100%;
// once resized or in Detail mode, honor exact px widths for pixel-perfect sticky offsets & drag resizing!
const gridStyle = computed(() => {
  const cols = layout.value.columns
  if (!props.detailMode && !hasAnyCustomWidth.value) {
    const tracks = cols.map((col) => {
      if (col.key === 'name') return `minmax(${col.effectiveWidthPx}px, 1.6fr)`
      if (col.key === 'traffic') return `minmax(${col.effectiveWidthPx}px, 1fr)`
      return `${col.effectiveWidthPx}px`
    })
    return {
      gridTemplateColumns: tracks.join(' '),
      minWidth: `${Math.max(820, layout.value.totalWidthPx)}px`
    }
  }
  return {
    gridTemplateColumns: cols.map(c => `${c.effectiveWidthPx}px`).join(' '),
    width: `${layout.value.totalWidthPx}px`,
    minWidth: '100%'
  }
})

const isHorizontalScroll = computed(() => layout.value.totalWidthPx > containerWidth.value + 1)

const cellStickyStyle = (col) => {
  if (col.isSticky) {
    return {
      position: 'sticky',
      left: `${col.stickyLeft}px`
    }
  }
  if (col.isStickyRight) {
    return {
      position: 'sticky',
      right: `${col.stickyRight ?? 0}px`
    }
  }
  return {}
}

const stickyHeaderClass = (col) => {
  if (col.isSticky) {
    return [
      'z-20 bg-muted',
      col.isLastSticky && 'border-r border-emerald-500/35 shadow-[6px_0_14px_-4px_rgba(0,0,0,0.38)]'
    ]
  }
  if (col.isStickyRight) {
    return [
      'z-20 bg-muted',
      isHorizontalScroll.value && 'border-l border-emerald-500/35 shadow-[-6px_0_14px_-4px_rgba(0,0,0,0.34)]'
    ]
  }
  return ''
}

const stickyCellClass = col => {
  const surface = 'cf-frozen'
  if (col.isSticky) {
    return [
      'z-10 transition-colors',
      surface,
      col.isLastSticky && 'border-r border-emerald-500/30 shadow-[6px_0_14px_-4px_rgba(0,0,0,0.34)]'
    ]
  }
  if (col.isStickyRight) {
    return [
      'z-10 transition-colors',
      surface,
      isHorizontalScroll.value && 'border-l border-emerald-500/30 shadow-[-6px_0_14px_-4px_rgba(0,0,0,0.30)]'
    ]
  }
  return ''
}

const columnDividerClass = (col, idx, total) => {
  if (col.isLastSticky || col.isStickyRight || idx === total - 1) return ''
  return 'border-r border-border/55 dark:border-white/[0.07]'
}

const rowViewModels = computed(() => props.servers.map(server => {
  const m = server._metrics
  const flag = getFlagRegionCode(server.region)
  const ipInfo = getServerIpInfo(server)
  const joinTs = server.created_timestamp || server.timestamp
  return {
    ...m, server, key: server._key,
    cores: Number(server.cpu_cores) || 0,
    cpuPct: m.resources[0].value,
    ramPct: m.resources[1].value, ramUsed: server.ram_used, ramTotal: server.ram_total,
    diskPct: m.resources[2].value, diskUsed: server.disk_used, diskTotal: server.disk_total,
    swapPct: m.swap, swapUsed: server.swap_used, swapTotal: server.swap_total,
    diskIoValid: hasValidDiskIo(server.disk), gpus: parseGpuInfo(server.gpu_info),
    flagUrl: flag ? getBackendStaticAssetUrl(`flags/${flag}.svg`, server.apiIndex) : '',
    osUrl: getBackendStaticAssetUrl(getOSIconPath(server.os), server.apiIndex),
    osName: getOSDisplayName(server.os), regionName: getRegionDisplayName(server.region, currentLang.value),
    ipInfo: props.adminMode ? ipInfo : { ...ipInfo, hasRealIp: false },
    uptimeText: server.boot_time ? formatUptime(server.boot_time, currentLang.value, m.now) : '',
    joinTs, joinDateText: joinTs ? formatShortDate(joinTs) : ''
  }
}))

function cellTone(vm, col) {
  if (!vm.online && !['traffic', 'billing'].includes(col.key)) return
  const tone = vm.tones[col.key]
  return alertTone(tone) ? tone : undefined
}

const handleHeaderSort = (col) => {
  if (!col.sortable || !col.sortKey) return
  emit('sort', col.sortKey)
}
</script>

<template>
  <div class="space-y-1.5">
    <!-- Narrow-screen guard alert (only shown when triggered) -->
    <div v-if="detailMode && layout.narrowGuardActive" class="flex items-center gap-1.5 px-1 text-[11px] text-amber-500">
      <Icon icon="tabler:device-tablet" width="13" height="13" />
      <span>{{ t('colNarrowGuardTip') }}</span>
    </div>

    <!-- Scrollable Freeze-Pane Table Container -->
    <div
      ref="scrollContainerRef"
      data-table-scroller="true"
      class="cf-table w-full overflow-x-auto rounded-xl border border-border/70 bg-card"
    >
      <div
        class="divide-y divide-border/50"
        :style="summary ? {} : {
          width: (detailMode || hasAnyCustomWidth) ? `${layout.totalWidthPx}px` : undefined,
          minWidth: (detailMode || hasAnyCustomWidth) ? '100%' : `${Math.max(820, layout.totalWidthPx)}px`
        }"
      >
        <!-- ==================== TABLE HEADER ==================== -->
        <div
          v-if="!summary"
          class="cf-head grid items-center bg-muted text-[11px] font-medium text-muted-foreground select-none"
          :style="gridStyle"
        >
          <div
            v-for="(col, colIdx) in layout.columns"
            :key="col.key"
            class="group/th relative flex h-9 items-center gap-1 whitespace-nowrap"
            :class="[
              ['batchSelect', 'os'].includes(col.key)
                ? 'justify-center px-1'
                : col.key === 'actions'
                  ? (adminMode ? 'justify-center px-1.5' : 'justify-between px-1.5')
                  : col.carrierKey
                    ? 'justify-between px-1.5'
                    : 'justify-between px-2',
              columnDividerClass(col, colIdx, layout.columns.length),
              stickyHeaderClass(col)
            ]"
            :style="cellStickyStyle(col)"
          >
            <label v-if="col.key === 'batchSelect'" class="grid size-11 shrink-0 place-items-center">
              <input
              type="checkbox"
              :checked="allVisibleSelected"
              :aria-label="t('selectAllBtn')"
              class="size-3.5 cursor-pointer accent-emerald-600"
              @click.stop
              @change="emit('toggle-select-all')"
            >
            </label>

            <HoverTooltip v-else placement="top" max-width="260px" class="min-w-0">
              <button
                type="button"
                class="flex min-w-0 items-center gap-1 text-left"
                :class="col.sortable ? 'cursor-pointer hover:text-foreground' : 'cursor-default'"
                @click="handleHeaderSort(col)"
              >
                <span class="truncate">{{ getColumnLabel(col, sysConfig, t) }}</span>
                <span
                  v-if="col.sortable && sortKey === col.sortKey"
                  class="shrink-0 text-emerald-600 dark:text-emerald-400"
                >
                  {{ sortDir === 1 ? '↑' : '↓' }}
                </span>
              </button>
              <template #content>
                <div class="w-56 space-y-1 text-[11px] leading-relaxed">
                  <div class="font-semibold text-foreground">{{ getColumnLabel(col, sysConfig, t) }}</div>
                  <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                </div>
              </template>
            </HoverTooltip>

            <!-- Unified Timeframe Selector on 3-Net Carrier Headers (Now / 30m / 1h / 2h, zero extra API calls) -->
            <div v-if="col.carrierKey" class="flex shrink-0 items-center gap-0.5">
              <select
                :value="latencyWindow"
                :data-latency-window-select="col.carrierKey"
                :title="t('latencyWindowTip')"
                :aria-label="`${getColumnLabel(col, sysConfig, t)} ${t('latencyWindowTip')}`"
                class="cf-select h-5 w-14 cursor-pointer rounded border border-border/60 bg-background/70 pl-0.5 text-[10px] md:w-12 font-medium text-muted-foreground transition-colors hover:border-emerald-500/50 hover:text-foreground focus:border-emerald-500 focus:outline-none"
                @click.stop
                @change="e => { if (LATENCY_TIMEFRAMES.includes(e.target.value)) emit('change-latency-window', e.target.value) }"
              >
                <option
                  v-for="opt in latencyWindowOptions"
                  :key="opt.key"
                  :value="opt.key"
                  class="bg-popover text-popover-foreground"
                >
                  {{ opt.label }}
                </option>
              </select>
              <button
                v-if="detailMode && col.pinnable"
                type="button"
                class="inline-flex size-4 shrink-0 items-center justify-center rounded transition-colors"
                :class="col.isSticky
                  ? 'text-emerald-600 hover:bg-emerald-500/15 dark:text-emerald-400'
                  : col.isPinnedPref
                    ? 'text-amber-500/80 hover:bg-amber-500/15 dark:text-amber-400/80'
                    : 'text-muted-foreground/45 hover:bg-muted hover:text-foreground'"
                :title="col.isPinnedPref && !col.isSticky ? t('colPinPausedTip') : t('colPinTip')"
                :aria-label="`${col.isPinnedPref && !col.isSticky ? t('colPinPausedTip') : t('colPinTip')} ${getColumnLabel(col, sysConfig, t)}`"
                @click.stop="emit('toggle-pin', col.key)"
              >
                <Icon :icon="col.isPinnedPref ? 'tabler:pin-filled' : 'tabler:pin'" width="11" height="11" />
              </button>
            </div>

            <!-- Inline Pin/Unpin button in Detail Mode for other pinnable columns -->
            <button
              v-else-if="detailMode && col.pinnable"
              type="button"
              class="inline-flex size-5 shrink-0 items-center justify-center rounded transition-colors"
              :class="col.isSticky
                ? 'text-emerald-600 hover:bg-emerald-500/15 dark:text-emerald-400'
                : col.isPinnedPref
                  ? 'text-amber-500/80 hover:bg-amber-500/15 dark:text-amber-400/80'
                  : 'text-muted-foreground/45 hover:bg-muted hover:text-foreground'"
              :title="col.isPinnedPref && !col.isSticky ? t('colPinPausedTip') : t('colPinTip')"
              :aria-label="`${col.isPinnedPref && !col.isSticky ? t('colPinPausedTip') : t('colPinTip')} ${getColumnLabel(col, sysConfig, t)}`"
              @click.stop="emit('toggle-pin', col.key)"
            >
              <Icon :icon="col.isPinnedPref ? 'tabler:pin-filled' : 'tabler:pin'" width="12" height="12" />
            </button>

            <!-- Column Resize Handle (drag to resize, double-click to reset width) -->
            <div
              v-if="col.resizable"
              role="separator"
              aria-orientation="vertical"
              :data-resize-handle="col.key"
              :title="t('colResizeTip')"
              class="absolute right-0 top-0 bottom-0 z-30 flex w-2.5 cursor-col-resize items-center justify-end pr-[1px] touch-none"
              @pointerdown="startColumnResize(col, $event)"
              @click.stop
              @dblclick.stop="emit('reset-column-width', col.key)"
            >
              <span
                class="w-[2px] rounded-full transition-colors"
                :class="resizingKey === col.key
                  ? 'h-full bg-emerald-500'
                  : 'h-4 bg-transparent group-hover/th:bg-emerald-500/75'"
              />
            </div>
          </div>
        </div>

        <!-- ==================== DATA ROWS ==================== -->
        <template v-for="(vm, index) in rowViewModels" :key="vm.key">
        <article
          v-on="activation"
          :data-node="vm.key" :data-batch="batchMode" :data-small="band === 's' || containerWidth < 704"
          :draggable="canReorder"
          :data-selected="batchMode && selectedSet.has(vm.key)"
          :data-drop="dragOverId === vm.key"
          :data-row-status="vm.state" :data-tone="vm.tone"
          class="cf-unit group grid items-stretch text-xs transition-colors tabular-nums"
          :class="[
            summary ? 'cf-summary' : 'cf-grid-row',
            isMultiLine ? 'min-h-[56px]' : 'min-h-11'
          ]"
          :style="summary ? {} : gridStyle"
          @dragstart="handleRowDragStart(vm.key, $event)"
          @dragover="handleRowDragOver(vm.key, $event)"
          @drop="handleRowDrop(vm.key, $event)"
          @dragend="handleRowDragEnd"
        >
          <template v-if="summary">
            <label v-if="batchMode" class="grid size-11 place-items-center">
              <input type="checkbox" :checked="selectedSet.has(vm.key)" :aria-label="vm.server.name"
                @change="emit('toggle-select', vm.key)">
            </label>
            <div class="cf-identity min-w-0 flex items-center gap-1.5">
              <span class="cf-status">{{ t(vm.state) }}</span>
              <button type="button" data-host :disabled="batchMode" class="min-w-0 flex-1 text-left font-semibold"
                @click="emit('select-node', vm.server)">
                <span class="line-clamp-2 text-sm wrap-anywhere">{{ vm.server.name }}</span>
                <span v-if="!vm.online && vm.report" class="block font-normal">{{ t('lastSeenMinutes', { n: vm.age }) }}</span>
                <span class="block truncate font-normal">{{ [vm.server.region, vm.server.server_group].filter(Boolean).join(' · ') }}</span>
              </button>
              <Icon v-if="adminMode && Number(vm.server.is_hidden)" icon="tabler:lock" :title="t('hiddenBadge')" />
            </div>
            <NodeMetrics row :server="vm.server" @open-ping="emit('open-ping', $event)" />
            <button type="button" class="cf-more rounded-lg hover:bg-muted" :aria-expanded="expandedKey === vm.key"
              :aria-controls="'more-' + vm.key" @click="toggleRow(vm.key)">
              {{ expandedKey === vm.key ? t('close') : t('rowMore') }}
            </button>
          </template>
          <template v-else>
          <div
            v-for="(col, colIdx) in layout.columns"
            :key="col.key"
            class="flex min-w-0 items-center"
            :data-col="col.key"
            :data-tone="cellTone(vm, col)"
            :class="[
              (colIdx === 0 || (col.key === 'name' && col.isSticky && col.stickyLeft === 0)) && 'cf-leading',
              cellTone(vm, col) && 'cf-cell',
              ['batchSelect', 'os', 'actions'].includes(col.key)
                ? 'justify-center px-1'
                : col.carrierKey
                  ? 'justify-start px-1.5'
                  : 'justify-start px-2',
              columnDividerClass(col, colIdx, layout.columns.length),
              stickyCellClass(col)
            ]"
            :style="cellStickyStyle(col)"
          >
            <!-- 0. BATCH SELECT & DRAG HANDLE (Admin Batch/Sort Mode only) -->
            <template v-if="col.key === 'batchSelect'">
              <label class="grid size-11 shrink-0 place-items-center">
                <input type="checkbox" :aria-label="vm.server.name" :checked="selectedSet.has(vm.key)"
                  @change="emit('toggle-select', vm.key)">
              </label>
            </template>

            <!-- 1. OS -->
            <template v-else-if="col.key === 'os'">
              <img :src="vm.osUrl" :alt="vm.osName" class="size-4 shrink-0 dark:rounded-full dark:bg-white/12 dark:p-[1px]" loading="lazy">
            </template>

            <!-- 2. NODE NAME (+ Hover Full Name/Region/Real IP, Line 2 Group/Region in Multi-line Detail) -->
            <template v-else-if="col.key === 'name'">
              <HoverTooltip placement="top" max-width="320px" class="min-w-0 flex-1">
                <div class="flex min-w-0 w-full flex-col justify-center">
                  <div class="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                    <img
                      v-if="vm.flagUrl"
                      :src="vm.flagUrl"
                      :alt="vm.regionName"
                      class="size-4 shrink-0 rounded-[2px] object-cover"
                      loading="lazy"
                    >
                    <button type="button" data-host :disabled="batchMode" class="min-w-0 flex-1 truncate text-left font-semibold"
                      @click="emit('select-node', vm.server)">{{ vm.server.name }}</button>
                    <Icon
                      v-if="adminMode && (vm.server.is_hidden === 1 || vm.server.is_hidden === true)"
                      icon="tabler:lock"
                      width="12"
                      height="12"
                      class="shrink-0 text-amber-500"
                      :title="t('hiddenBadge')"
                    />
                  </div>
                  <div class="flex max-w-full flex-wrap items-center gap-1 text-[11px]">
                    <span class="cf-status">{{ t(vm.state) }}</span>
                    <span v-if="!vm.online && vm.report">{{ t('lastSeenMinutes', { n: vm.age }) }}</span>
                    <span class="truncate">{{ [vm.server.region, vm.server.server_group].filter(Boolean).join(' · ') }}</span>
                    <span v-if="vm.expiry" class="cf-status" :data-tone="vm.tones.billing">{{ vm.expireInfo.label }}</span>
                    <span v-if="vm.online && alertTone(vm.tones.load)" class="cf-status" :data-tone="vm.tones.load">{{ t('colLoad') }}</span>
                    <span v-if="vm.online && alertTone(vm.tones.swap)" class="cf-status" :data-tone="vm.tones.swap">Swap</span>
                    <span v-if="vm.faults.length" class="cf-status wrap-anywhere" :data-tone="vm.faults[0].tone">
                      {{ vm.faults[0].label }} {{ pingLabel(vm.faults[0].ping, t('timeout')) }} · {{ lossLabel(vm.faults[0].loss) }}
                    </span>
                  </div>
                </div>
                <template #content>
                  <div class="w-64 space-y-1 text-[11px] tabular-nums">
                    <div class="break-all font-semibold text-foreground">{{ vm.server.name }}</div>
                    <div v-if="vm.server.server_group || vm.regionName" class="text-muted-foreground">
                      {{ [vm.server.server_group, vm.regionName, vm.osName].filter(Boolean).join(' · ') }}
                    </div>
                    <div v-if="vm.ipInfo.hasRealIp" class="space-y-0.5 border-t border-border/60 pt-1 font-mono text-[10.5px]">
                      <div v-if="vm.ipInfo.ipv4">IPv4: {{ vm.ipInfo.ipv4 }}</div>
                      <div v-if="vm.ipInfo.ipv6" class="break-all">IPv6: {{ vm.ipInfo.ipv6 }}</div>
                    </div>
                    <div v-else-if="vm.ipInfo.stackLabel" class="border-t border-border/60 pt-1 text-muted-foreground">
                      IP: {{ vm.ipInfo.stackLabel }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
              <button type="button" class="cf-expand shrink-0" :aria-expanded="expandedKey === vm.key" :aria-label="t('moreMetrics')"
                :aria-controls="'more-' + vm.key" @click="toggleRow(vm.key)">{{ expandedKey === vm.key ? '▴' : '▾' }}</button>
            </template>

            <!-- 4. CPU (+ Line 2 Load 1/5/15 in Multi-line Detail) -->
            <template v-else-if="col.key === 'cpu'">
              <span v-if="!vm.online || vm.cpuPct == null" class="text-[11px] text-muted-foreground/45">—</span>
              <HoverTooltip v-else placement="top" class="w-full">
                <div class="flex w-full flex-col justify-center">
                  <div class="flex w-full items-center gap-1.5 whitespace-nowrap">
                    <span class="w-8 shrink-0 text-right text-[11px] font-medium tabular-nums">{{ vm.cpuPct.toFixed(0) }}%</span>
                    <ProgressBar :percentage="vm.cpuPct" :tone="getUsageTone(vm.cpuPct)" :height="4" />
                  </div>
                  <div v-if="isMultiLine" class="mt-0.5 truncate text-right text-[10px] text-muted-foreground tabular-nums">
                    {{ vm.load.load1.toFixed(2) }}/{{ vm.load.load5.toFixed(2) }}/{{ vm.load.load15.toFixed(2) }}
                  </div>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px] tabular-nums">
                    <div class="font-semibold text-foreground">CPU: {{ vm.cpuPct.toFixed(1) }}% {{ vm.cores ? `(${vm.cores}C)` : '' }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1 text-foreground/90">
                      Load: {{ vm.load.load1.toFixed(2) }} / {{ vm.load.load5.toFixed(2) }} / {{ vm.load.load15.toFixed(2) }}
                      <div v-if="vm.server.cpu_info" class="truncate text-muted-foreground">{{ vm.server.cpu_info }}</div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- 5. MEMORY + SWAP (2px Swap mini bar under RAM bar; Multi-line shows RAM & Swap used/total) -->
            <template v-else-if="col.key === 'memory'">
              <span v-if="!vm.online || vm.ramPct == null" class="text-[11px] text-muted-foreground/45">—</span>
              <HoverTooltip v-else placement="top" class="w-full">
                <div class="flex w-full flex-col justify-center">
                  <div class="flex w-full items-center gap-1.5 whitespace-nowrap">
                    <span class="w-8 shrink-0 text-right text-[11px] font-medium tabular-nums">{{ vm.ramPct.toFixed(0) }}%</span>
                    <div class="flex min-w-0 flex-1 flex-col gap-[2px]">
                      <ProgressBar :percentage="vm.ramPct" :tone="getUsageTone(vm.ramPct)" :height="4" />
                      <ProgressBar
                        v-if="vm.swapTotal > 0 && vm.swapPct != null"
                        data-swap-minibar="true"
                        :percentage="vm.swapPct"
                        :tone="vm.swapPct >= 80 ? getUsageTone(vm.swapPct) : 'info'"
                        :height="2"
                      />
                    </div>
                  </div>
                  <div v-if="isMultiLine" class="mt-0.5 truncate text-right text-[10px] text-muted-foreground tabular-nums">
                    {{ formatMbCompact(vm.ramUsed) }}/{{ formatMbCompact(vm.ramTotal) }}<template v-if="vm.swapTotal > 0 && vm.swapPct != null"> · S {{ formatMbCompact(vm.swapUsed) }}/{{ formatMbCompact(vm.swapTotal) }}</template>
                  </div>
                </div>
                <template #content>
                  <div class="w-60 space-y-1 text-[11px] tabular-nums">
                    <div class="font-semibold text-foreground">{{ t('colMemory') }}: {{ vm.ramPct?.toFixed(1) ?? '—' }}%</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="space-y-0.5 border-t border-border/60 pt-1">
                      <div>RAM: {{ formatMb(vm.ramUsed) }} / {{ formatMb(vm.ramTotal) }} ({{ vm.ramPct?.toFixed(1) ?? '—' }}%)</div>
                      <div v-if="vm.swapTotal > 0 && vm.swapPct != null" class="text-sky-600 dark:text-sky-400">
                        Swap: {{ formatMb(vm.swapUsed) }} / {{ formatMb(vm.swapTotal) }} ({{ vm.swapPct?.toFixed(1) ?? '—' }}%)
                      </div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- 6. DISK (+ Line 2 Used/Total in Multi-line Detail) -->
            <template v-else-if="col.key === 'disk'">
              <span v-if="!vm.online || vm.diskPct == null" class="text-[11px] text-muted-foreground/45">—</span>
              <HoverTooltip v-else placement="top" class="w-full">
                <div class="flex w-full flex-col justify-center">
                  <div class="flex w-full items-center gap-1.5 whitespace-nowrap">
                    <span class="w-8 shrink-0 text-right text-[11px] font-medium tabular-nums">{{ vm.diskPct.toFixed(0) }}%</span>
                    <ProgressBar :percentage="vm.diskPct" :tone="getUsageTone(vm.diskPct)" :height="4" />
                  </div>
                  <div v-if="isMultiLine" class="mt-0.5 truncate text-right text-[10px] text-muted-foreground tabular-nums">
                    {{ formatMbCompact(vm.diskUsed) }} / {{ formatMbCompact(vm.diskTotal) }}
                  </div>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px] tabular-nums">
                    <div class="font-semibold text-foreground">{{ t('colDisk') }}: {{ vm.diskPct?.toFixed(1) ?? '—' }}%</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      {{ formatMb(vm.diskUsed) }} / {{ formatMb(vm.diskTotal) }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- 7. TRAFFIC (5-slot aligned sub-grid + Line 2 aligned breakdown in Multi-line Detail) -->
            <template v-else-if="col.key === 'traffic' && vm.forecast">
              <HoverTooltip placement="top" max-width="340px" class="w-full">
                <div class="flex w-full min-w-0 flex-col justify-center">
                  <div
                    data-traffic-grid="true"
                    class="grid w-full min-w-0 grid-cols-[max-content_30px_54px_28px_minmax(0,1fr)] items-center gap-1.5 whitespace-nowrap tabular-nums"
                  >
                    <span class="text-right text-[11px] font-semibold">
                      {{ vm.trafficInline.pctText }}
                    </span>
                    <ProgressBar
                      :percentage="vm.forecast.hasLimit ? vm.forecast.usagePercent : 0"
                      :tone="vm.forecast.status"
                      :height="4"
                    />
                    <span class="truncate text-right text-[11px] text-muted-foreground">
                      {{ vm.trafficInline.remainText }}
                    </span>
                    <span class="truncate text-right text-[11px] text-muted-foreground/80">
                      {{ vm.trafficInline.resetText }}
                    </span>
                    <span class="text-left text-[11px] font-medium whitespace-normal wrap-anywhere">
                      {{ vm.trafficInline.forecastBadge }}
                    </span>
                  </div>
                  <div
                    v-if="isMultiLine"
                    class="mt-0.5 grid w-full min-w-0 grid-cols-[62px_62px_minmax(0,1fr)] items-center gap-1.5 text-[10px] text-muted-foreground tabular-nums"
                  >
                    <span class="truncate">↑{{ formatBytesCompact(vm.forecast.txMonthly) }}</span>
                    <span class="truncate">↓{{ formatBytesCompact(vm.forecast.rxMonthly) }}</span>
                    <span class="truncate text-right">
                      {{ formatBytesCompact(vm.forecast.dailyAvgBytes) }}/{{ t('trafficDayUnit') }} · {{ formatDaysLeft(vm.forecast.daysUntilReset, currentLang) }}
                    </span>
                  </div>
                </div>
                <template #content>
                  <TrafficTooltipContent :forecast="vm.forecast" />
                </template>
              </HoverTooltip>
            </template>

            <!-- 8. RATE (2-column aligned up/down sub-grid + Line 2 Cumulative Traffic in Multi-line Detail) -->
            <template v-else-if="col.key === 'rate'">
              <span v-if="!vm.online" class="text-[11px] text-muted-foreground/45">—</span>
              <div v-else class="flex w-full min-w-0 flex-col justify-center whitespace-nowrap">
                <div data-rate-grid="true" class="grid w-full grid-cols-2 gap-1.5 text-[11px] tabular-nums">
                  <span>
                    ↑{{ vm.up }}
                  </span>
                  <span>
                    ↓{{ vm.down }}
                  </span>
                </div>
                <div v-if="isMultiLine" class="mt-0.5 grid w-full grid-cols-2 gap-1.5 text-[10px] text-muted-foreground tabular-nums">
                  <span class="truncate">Σ↑{{ formatBytesCompact(vm.server.net_tx) }}</span>
                  <span class="truncate">↓{{ formatBytesCompact(vm.server.net_rx) }}</span>
                </div>
              </div>
            </template>

            <!-- 9. INDEPENDENT 3-NET CARRIER COLUMNS (CT / CU / CM) -->
            <template v-else-if="(col.carrierKey || col.probeKey) && vm.lines && vm.online">
              <CarrierSparklineCell
                :server="vm.server"
                :carrier-key="col.carrierKey || col.probeKey"
                :carrier-label="getColumnLabel(col, vm.server.sysConfig, t)"
                :latency-window="latencyWindow"
                :now-tick="vm.now"
                @open-ping="emit('open-ping', $event)"
              />
            </template>

            <!-- ==================== EXTENDED DETAIL COLUMNS (MISSING = PURE BLANK!) ==================== -->

            <!-- Load 1/5/15 (Single-line Detail only) -->
            <template v-else-if="col.key === 'load'">
              <HoverTooltip placement="top" class="w-full">
                <div
                  class="grid w-full grid-cols-3 gap-1 text-right text-[11px] font-medium tabular-nums"
                >
                  <span class="truncate">{{ vm.load.load1.toFixed(2) }}</span>
                  <span class="truncate opacity-80">{{ vm.load.load5.toFixed(2) }}</span>
                  <span class="truncate opacity-70">{{ vm.load.load15.toFixed(2) }}</span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colLoad') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      1m: {{ vm.load.load1.toFixed(2) }} · 5m: {{ vm.load.load5.toFixed(2) }} · 15m: {{ vm.load.load15.toFixed(2) }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Cores / Arch -->
            <template v-else-if="col.key === 'coresArch'">
              <HoverTooltip v-if="vm.cores || vm.server.arch" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">
                  {{ [vm.cores ? `${vm.cores}C` : '', vm.server.arch].filter(Boolean).join(' · ') }}
                </span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colCoresArch') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      {{ vm.server.cpu_info || `${vm.cores}C` }} {{ vm.server.arch ? `(${vm.server.arch})` : '' }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- RAM & Swap Used / Total (Single-line Detail) -->
            <template v-else-if="col.key === 'ramDetail'">
              <HoverTooltip v-if="vm.ramTotal > 0" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">
                  {{ formatMbCompact(vm.ramUsed) }}/{{ formatMbCompact(vm.ramTotal) }}<template v-if="vm.swapTotal > 0 && vm.swapPct != null"> · S {{ formatMbCompact(vm.swapUsed) }}</template>
                </span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colRamDetail') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="space-y-0.5 border-t border-border/60 pt-1">
                      <div>RAM: {{ formatMb(vm.ramUsed) }} / {{ formatMb(vm.ramTotal) }} ({{ vm.ramPct?.toFixed(1) ?? '—' }}%)</div>
                      <div v-if="vm.swapTotal > 0 && vm.swapPct != null" class="text-sky-600 dark:text-sky-400">
                        Swap: {{ formatMb(vm.swapUsed) }} / {{ formatMb(vm.swapTotal) }} ({{ vm.swapPct?.toFixed(1) ?? '—' }}%)
                      </div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Disk Used / Total (Single-line Detail) -->
            <template v-else-if="col.key === 'diskDetail'">
              <HoverTooltip v-if="vm.diskTotal > 0" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">
                  {{ formatMbCompact(vm.diskUsed) }} / {{ formatMbCompact(vm.diskTotal) }}
                </span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colDiskDetail') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">{{ formatMb(vm.diskUsed) }} / {{ formatMb(vm.diskTotal) }} ({{ vm.diskPct?.toFixed(1) ?? '—' }}%)</div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Disk IO (Pure blank when node has no Disk IO) -->
            <template v-else-if="col.key === 'diskIo'">
              <HoverTooltip v-if="vm.diskIoValid" placement="top" class="w-full">
                <div class="grid w-full grid-cols-2 gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                  <span class="truncate">R {{ formatSpeedCompact(vm.server.disk.read_bps) }}</span>
                  <span class="truncate">W {{ formatSpeedCompact(vm.server.disk.write_bps) }}</span>
                </div>
                <template #content>
                  <div class="w-60 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colDiskIo') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1 font-mono text-[10.5px]">
                      <div>Read: {{ formatSpeed(vm.server.disk.read_bps) }} ({{ Math.round(vm.server.disk.read_iops || 0) }} IOPS)</div>
                      <div>Write: {{ formatSpeed(vm.server.disk.write_bps) }} ({{ Math.round(vm.server.disk.write_iops || 0) }} IOPS)</div>
                      <div>Await: {{ Number(vm.server.disk.await_ms || 0).toFixed(1) }}ms · Util: {{ Number(vm.server.disk.util || 0).toFixed(1) }}%</div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- GPU (Pure blank when node has no GPU) -->
            <template v-else-if="col.key === 'gpu'">
              <HoverTooltip v-if="vm.gpus.length > 0" placement="top">
                <span class="truncate rounded bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-300">
                  {{ vm.gpus.length === 1 && vm.gpus[0].info != null ? `${vm.gpus[0].name || 'GPU'} ${Number(vm.gpus[0].info).toFixed(0)}%` : `GPU ×${vm.gpus.length}` }}
                </span>
                <template #content>
                  <div class="w-60 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colGpu') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      <div v-for="g in vm.gpus" :key="`${g.id}-${g.name}`">
                        {{ g.name || `GPU ${g.id}` }}<template v-if="g.info != null"> · {{ Number(g.info).toFixed(1) }}%</template>
                      </div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Monthly Up/Down Breakdown (Single-line Detail) -->
            <template v-else-if="col.key === 'trafficDetail' && vm.forecast">
              <HoverTooltip placement="top" max-width="340px" class="w-full">
                <div class="grid w-full grid-cols-2 gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                  <span class="truncate">↑{{ formatBytesCompact(vm.forecast.txMonthly) }}</span>
                  <span class="truncate">↓{{ formatBytesCompact(vm.forecast.rxMonthly) }}</span>
                </div>
                <template #content>
                  <TrafficTooltipContent :forecast="vm.forecast" />
                </template>
              </HoverTooltip>
            </template>

            <!-- Daily Burn & Days Until Reset (Single-line Detail) -->
            <template v-else-if="col.key === 'trafficDaily' && vm.forecast">
              <HoverTooltip placement="top" max-width="340px" class="w-full">
                <div class="flex w-full items-center justify-between gap-1 text-[11px] text-muted-foreground tabular-nums">
                  <span class="truncate">{{ formatBytesCompact(vm.forecast.dailyAvgBytes) }}/{{ t('trafficDayUnit') }}</span>
                  <span class="shrink-0 text-right opacity-85">{{ formatDaysLeft(vm.forecast.daysUntilReset, currentLang) }}</span>
                </div>
                <template #content>
                  <TrafficTooltipContent :forecast="vm.forecast" />
                </template>
              </HoverTooltip>
            </template>

            <!-- Cumulative Net TX/RX (Single-line Detail) -->
            <template v-else-if="col.key === 'netTotal'">
              <HoverTooltip placement="top" class="w-full">
                <div class="grid w-full grid-cols-2 gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                  <span class="truncate">↑{{ formatBytesCompact(vm.server.net_tx) }}</span>
                  <span class="truncate">↓{{ formatBytesCompact(vm.server.net_rx) }}</span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colNetTotal') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      ↑ {{ formatBytes(vm.server.net_tx) }} · ↓ {{ formatBytes(vm.server.net_rx) }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- TCP / UDP Connections -->
            <template v-else-if="col.key === 'connections'">
              <HoverTooltip v-if="(vm.server.tcp_conn != null || vm.server.udp_conn != null)" placement="top" class="w-full">
                <div class="grid w-full grid-cols-2 gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                  <span class="truncate">T {{ vm.server.tcp_conn ?? '—' }}</span>
                  <span class="truncate">U {{ vm.server.udp_conn ?? '—' }}</span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colConnections') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      TCP: {{ (vm.server.tcp_conn ?? '—').toLocaleString() }} · UDP: {{ (vm.server.udp_conn ?? '—').toLocaleString() }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Processes -->
            <template v-else-if="col.key === 'processes'">
              <HoverTooltip v-if="vm.server.processes != null" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">{{ vm.server.processes }}</span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colProcesses') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">{{ vm.server.processes }}</div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- IP Address (Real IP with click-to-copy when returned by backend, falls back to v4/v6 reachability) -->
            <template v-else-if="col.key === 'ipStack'">
              <HoverTooltip v-if="vm.ipInfo.hasRealIp || vm.ipInfo.stackLabel" placement="top" max-width="320px" class="w-full min-w-0">
                <button
                  v-if="vm.ipInfo.hasRealIp"
                  type="button"
                  data-ip-copy-cell="true"
                  class="flex w-full min-w-0 items-center justify-between gap-1 rounded px-1 py-0.5 text-left font-mono text-[10.5px] text-foreground/90 transition-colors hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400"
                  :title="t('copyIp')"
                  @click.stop="handleCopyIp(vm.key, vm.ipInfo.primaryIp)"
                >
                  <span class="truncate">{{ vm.ipInfo.primaryIp }}</span>
                  <span class="flex shrink-0 items-center gap-0.5">
                    <span
                      v-if="vm.ipInfo.ipv4 && vm.ipInfo.ipv6"
                      class="rounded bg-muted px-1 text-[9px] font-sans text-muted-foreground"
                    >+v6</span>
                    <Icon
                      :icon="copiedKey === vm.key ? 'tabler:check' : 'tabler:copy'"
                      width="11"
                      height="11"
                      :class="copiedKey === vm.key ? 'text-emerald-500' : 'opacity-50'"
                    />
                  </span>
                </button>
                <span
                  v-else
                  class="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                >
                  {{ vm.ipInfo.stackLabel }}
                </span>
                <template #content>
                  <div class="w-64 space-y-1 text-[11px]">
                    <div class="flex items-center justify-between font-semibold">
                      <span>{{ t('colIpAddress') }}</span>
                      <span v-if="copiedKey === vm.key" class="text-[10px] text-emerald-500">{{ t('copied') }}</span>
                    </div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div v-if="vm.ipInfo.hasRealIp" class="space-y-0.5 border-t border-border/60 pt-1 font-mono text-[10.5px]">
                      <div v-if="vm.ipInfo.ipv4">IPv4: {{ vm.ipInfo.ipv4 }}</div>
                      <div v-if="vm.ipInfo.ipv6" class="break-all">IPv6: {{ vm.ipInfo.ipv6 }}</div>
                      <div class="pt-0.5 font-sans text-[10px] text-muted-foreground">{{ t('copyIp') }}</div>
                    </div>
                    <div v-else class="border-t border-border/60 pt-1">
                      IPv4: {{ vm.ipInfo.hasV4 ? '✓' : '✗' }} · IPv6: {{ vm.ipInfo.hasV6 ? '✓' : '✗' }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Uptime (Pure blank if missing) -->
            <template v-else-if="col.key === 'uptime'">
              <HoverTooltip v-if="vm.uptimeText" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">{{ vm.uptimeText }}</span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colUptime') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">{{ vm.uptimeText }} ({{ formatDateTime(vm.server.boot_time) }})</div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Join Time (Pure blank if missing) -->
            <template v-else-if="col.key === 'joinTime'">
              <HoverTooltip v-if="vm.joinDateText" placement="top">
                <span class="truncate text-[11px] text-muted-foreground">{{ vm.joinDateText }}</span>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colJoinTime') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">{{ formatDateTime(vm.joinTs) }}</div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- OS & Kernel -->
            <template v-else-if="col.key === 'osKernel'">
              <HoverTooltip v-if="vm.server.os || vm.server.kernel_version" placement="top" class="w-full">
                <div class="flex w-full min-w-0 flex-col justify-center">
                  <span class="truncate text-[11px] text-foreground/85">{{ vm.server.os || vm.osName }}</span>
                  <span v-if="isMultiLine && vm.server.kernel_version" class="mt-0.5 truncate text-[10px] text-muted-foreground">
                    {{ vm.server.kernel_version }}
                  </span>
                </div>
                <template #content>
                  <div class="w-60 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colOsKernel') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      <div v-if="vm.server.os">OS: {{ vm.server.os }}</div>
                      <div v-if="vm.server.kernel_version">Kernel: {{ vm.server.kernel_version }}</div>
                      <div v-if="vm.server.agent_version">Agent: {{ formatAgentVersion(vm.server.agent_version) }}</div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Billing / Expire (Pure blank if neither configured) -->
            <template v-else-if="col.key === 'billing'">
              <HoverTooltip v-if="vm.priceText || vm.expireInfo.configured" placement="top" class="w-full">
                <div class="flex w-full min-w-0 flex-col justify-center">
                  <span class="truncate text-[11px]">
                    <span v-if="vm.priceText" class="text-foreground/85">{{ vm.priceText }}</span>
                    <span v-if="!isMultiLine && vm.priceText && vm.expireInfo.configured" class="mx-1 opacity-50">·</span>
                    <span
                      v-if="!isMultiLine && vm.expireInfo.configured"
                    >
                      {{ vm.expireInfo.label }}
                    </span>
                  </span>
                  <span
                    v-if="isMultiLine && vm.expireInfo.configured"
                    class="mt-0.5 truncate text-[10px]"
                  >
                    {{ vm.expireInfo.date }} ({{ vm.expireInfo.label }})
                  </span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ getColumnLabel(col, vm.server.sysConfig, t) }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">
                      <div v-if="vm.priceText">{{ t('price') }}: {{ vm.priceText }}</div>
                      <div v-if="vm.expireInfo.configured">{{ t('expire') }}: {{ vm.expireInfo.date }} ({{ vm.expireInfo.label }})</div>
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Tags -->
            <template v-else-if="col.key === 'tags'">
              <HoverTooltip v-if="vm.tags.length > 0" placement="top" class="w-full">
                <div class="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
                  <span
                    v-for="tag in vm.tags.slice(0, 2)"
                    :key="tag"
                    class="truncate rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >
                    {{ tag }}
                  </span>
                  <span v-if="vm.tags.length > 2" class="shrink-0 text-[10px] text-muted-foreground">
                    +{{ vm.tags.length - 2 }}
                  </span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-[11px]">
                    <div class="font-semibold">{{ t('colTags') }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div class="border-t border-border/60 pt-1">{{ vm.tags.join(' · ') }}</div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Per-Node Cloudflare DDNS Control (Admin Mode) -->
            <template v-else-if="col.key === 'ddns'">
              <div class="flex w-full min-w-0 items-center gap-1.5" @click.stop>
                <Icon v-if="ddnsLock" icon="tabler:lock" width="13" class="shrink-0 text-amber-800 dark:text-amber-200" />
                <!-- Capsule Toggle Switch -->
                <button
                  type="button"
                  role="switch"
                  :aria-checked="Boolean(vm.server.ddns?.enabled)"
                  :disabled="Boolean(ddnsBusyMap[vm.server.id])"
                  :title="vm.server.ddns?.enabled ? t('ddnsSynced') : t('ddnsEnabledLabel')"
                  class="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:opacity-50"
                  :class="vm.server.ddns?.enabled ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-muted-foreground/30'"
                  @click="emit(ddnsLock && !vm.server.ddns?.enabled ? 'edit-ddns' : 'toggle-ddns', vm.server)"
                >
                  <span
                    class="inline-block size-3 rounded-full bg-white shadow-xs transition-transform"
                    :class="vm.server.ddns?.enabled ? 'translate-x-3.5' : 'translate-x-0.5'"
                  />
                </button>

                <!-- Clickable Domain Pill with Synced / Drifted / Error Status -->
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-muted/80"
                  :title="vm.server.ddns?.last_error || vm.server.ddns?.domain || t('ddnsQuickTitle')"
                  @click="emit('edit-ddns', vm.server)"
                >
                  <template v-if="vm.server.ddns?.domain">
                    <span
                      class="size-1.5 shrink-0 rounded-full"
                      :class="vm.server.ddns?.last_error
                        ? 'bg-rose-500'
                        : vm.server.ddns?.ip_drifted
                          ? 'bg-amber-500'
                          : vm.server.ddns?.enabled
                            ? 'bg-emerald-500'
                            : 'bg-slate-400'"
                    />
                    <span class="truncate font-mono text-[10.5px] text-foreground/90">
                      {{ String(vm.server.ddns.domain).split(',')[0].trim() }}
                    </span>
                    <span
                      v-if="String(vm.server.ddns.domain).split(',').filter(Boolean).length > 1"
                      class="shrink-0 rounded bg-muted px-1 font-mono text-[9.5px] font-semibold text-muted-foreground"
                    >
                      +{{ String(vm.server.ddns.domain).split(',').filter(Boolean).length - 1 }}
                    </span>
                    <span
                      v-if="vm.server.ddns?.ip_drifted"
                      class="shrink-0 rounded bg-amber-500/15 px-1 text-[9.5px] font-semibold text-amber-600 dark:text-amber-400"
                    >
                      {{ t('ddnsDrifted') }}
                    </span>
                    <Icon
                      v-else-if="vm.server.ddns?.last_error"
                      icon="tabler:alert-circle"
                      width="12"
                      height="12"
                      class="shrink-0 text-rose-500"
                    />
                  </template>
                  <span v-else class="truncate text-[10.5px] text-muted-foreground/75">
                    {{ t('ddnsUnbound') }}
                  </span>
                </button>

                <!-- 1-Click Sync Button (when domain is bound) -->
                <button
                  v-if="vm.server.ddns?.domain && !ddnsLock"
                  type="button"
                  :disabled="Boolean(ddnsBusyMap[vm.server.id])"
                  :title="t('ddnsSyncNow')"
                  class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-emerald-500/15 hover:text-emerald-600 disabled:opacity-50 dark:hover:text-emerald-400"
                  @click="emit('sync-ddns', vm.server)"
                >
                  <Icon
                    icon="tabler:refresh"
                    width="13"
                    height="13"
                    :class="ddnsBusyMap[vm.server.id] ? 'animate-spin text-emerald-500' : ''"
                  />
                </button>
              </div>
            </template>

            <!-- Logged-in Actions (Admin inline Copy/Edit/Delete vs Visitor-Preview quick edit link) -->
            <template v-else-if="col.key === 'actions'">
              <button v-if="adminMode" type="button" :class="col.effectiveWidthPx > 44 && !batchMode && 'cf-touch-more'"
                :aria-expanded="expandedKey === vm.key" :aria-controls="'more-' + vm.key" @click="toggleRow(vm.key)">
                {{ t('rowMore') }}
              </button>
              <div v-if="adminMode && col.effectiveWidthPx > 44 && !batchMode" class="cf-inline-actions flex items-center gap-1" @click.stop>
                <button
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  :title="t('copyCmdTitle')"
                  :aria-label="`${t('copyCmdTitle')} ${vm.server.name}`"
                  @click="emit('copy-cmd', vm.server)"
                >
                  <Icon icon="tabler:terminal-2" width="14" height="14" />
                </button>
                <button
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-400"
                  :title="t('editNode')"
                  :aria-label="`${t('editNode')} ${vm.server.name}`"
                  @click="emit('edit-server', vm.server)"
                >
                  <Icon icon="tabler:edit" width="14" height="14" />
                </button>
                <button
                  type="button"
                  class="ml-1 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-400"
                  :title="t('deleteBtn')"
                  :aria-label="`${t('deleteBtn')} ${vm.server.name}`"
                  @click="emit('delete-server', vm.server)"
                >
                  <Icon icon="tabler:trash" width="14" height="14" />
                </button>
              </div>
              <HoverTooltip v-if="!adminMode" placement="top">
                <button
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-400"
                  :aria-label="`${t('editNode')} ${vm.server.name}`"
                  @click.stop="emit('edit-server', vm.server)"
                >
                  <Icon icon="tabler:edit" width="15" height="15" />
                </button>
                <template #content>
                  <span class="whitespace-nowrap text-[11px]">{{ t('editNodeTip') }}</span>
                </template>
              </HoverTooltip>
            </template>
          </div>
          </template>
        </article>
        <section v-if="expandedKey === vm.key" :id="'more-' + vm.key" class="cf-extra sticky left-0 space-y-2 bg-card p-3 text-xs"
          :style="{ maxWidth: containerWidth + 'px' }">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="break-all">{{ vm.server.name }}</strong>
            <button v-if="!batchMode" type="button" @click="emit('select-node', vm.server)">{{ t('rowDetail') }}</button>
            <button v-if="isLoggedIn && !adminMode" type="button" @click="emit('edit-server', vm.server)">{{ t('editNode') }}</button>
            <template v-if="canReorder">
              <button type="button" :disabled="!index" @click="moveRow(index, -1)">↑ {{ t('moveEarlier') }}</button>
              <button type="button" :disabled="index === servers.length - 1" @click="moveRow(index, 1)">↓ {{ t('moveLater') }}</button>
            </template>
          </div>
          <NodeExpansion :server="vm.server" :latency-window="latencyWindow"
            @open-ping="emit('open-ping', vm.server)" @change-latency-window="emit('change-latency-window', $event)" />
          <AdminRowActions :global-ddns-enabled="globalDdnsEnabled" :ddns-lock="ddnsLock" v-if="adminMode && vm.server._adminHydrated" :server="vm.server" :busy="ddnsBusyMap[vm.server.id]"
            @action="name => emit(name, vm.server)" />
        </section>
        </template>
      </div>
    </div>
  </div>
</template>
