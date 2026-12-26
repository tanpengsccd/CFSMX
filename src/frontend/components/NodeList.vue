<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getColumnGuestMetricKeys, getGuestMetricLabel, toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import NodeExpansion from './NodeExpansion.vue'
import { getFlagRegionCode } from '../utils/api.js'
import { getBackendStaticAssetUrl } from '../utils/config.js'
import {
  formatAgentVersion,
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
import { getOSDisplayName, getOSIconPath } from '../utils/osIcon.js'
import { getRegionDisplayName } from '../utils/regionNames.js'
import { copyTextToClipboard, getServerIpInfo } from '../utils/server.js'
import { createTableScrollSync, clampColumnWidth, getColumnLabel, getColumnPurpose, resolveTableLayout } from '../utils/tableColumns.js'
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
  stickyTop: { type: Number, default: 0 },
  canReorder: Boolean,
  batchMode: { type: Boolean, default: false },
  selectedIds: { type: Array, default: () => [] },
  ddnsBusyMap: { type: Object, default: () => ({}) },
  hiddenColumns: { type: Array, default: () => [] },
  columnWidths: { type: Object, default: () => ({}) },
  latencyWindow: { type: String, default: 'now' },
  sortKey: { type: String, default: 'default' },
  sortDir: { type: Number, default: 1 },
  guestEditMode: { type: Boolean, default: false },
  guestHiddenMetrics: { type: Array, default: () => [] },
  guestView: { type: Boolean, default: false }
})

const emit = defineEmits([
  'select-node',
  'open-ping',
  'sort',
  'resize-column',
  'reset-column-width',
  'layout-meta',
  'toggle-ddns',
  'edit-ddns',
  'sync-ddns',
  'copy-cmd',
  'edit-server',
  'delete-server',
  'toggle-select',
  'toggle-select-all',
  'reorder',
  'toggle-guest-hide'
])

const guestHiddenSet = computed(() => toHiddenSet(props.guestHiddenMetrics?.length ? props.guestHiddenMetrics : props.sysConfig?.guest_hidden_metrics))
const edit = computed(() => props.adminMode && props.guestEditMode && !props.guestView)
const isKeyHidden = (key) => guestHiddenSet.value.has(key)
const colSingleGuestKey = (colKey) => {
  if (colKey === 'rate') return null
  const keys = getColumnGuestMetricKeys(colKey)
  return keys.length === 1 ? keys[0] : null
}
const isColGuestHiddenInEdit = (colKey) => {
  if (!edit.value) return false
  if (colKey === 'rate') return isKeyHidden('rate') && isKeyHidden('traffic')
  const k = colSingleGuestKey(colKey)
  return Boolean(k && isKeyHidden(k))
}
const eyeTitle = (key) => {
  const label = getGuestMetricLabel(key, currentLang.value)
  return isKeyHidden(key)
    ? t('guestHideEyeShowTip', { label })
    : t('guestHideEyeHideTip', { label })
}
const headerLabel = (col) => getColumnLabel(col, props.sysConfig, t, {
  guestView: props.guestView,
  guestHiddenMetrics: props.guestHiddenMetrics
})

const scrollContainerRef = ref(null)
const headerTrack = ref(null)
const containerWidth = ref(0)
const { syncScroll, scrollHeader } = createTableScrollSync(headerTrack, scrollContainerRef)
const pointer = window.matchMedia('(pointer: coarse)')
const coarsePointer = ref(pointer.matches)
const updatePointer = () => { coarsePointer.value = pointer.matches }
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
  pointer.addEventListener('change', updatePointer)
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
  pointer.removeEventListener('change', updatePointer)
  if (copyResetTimer) clearTimeout(copyResetTimer)
  cancelAnimationFrame(measureFrame)
  if (resizeObserver) resizeObserver.disconnect()
  else if (typeof window !== 'undefined') window.removeEventListener('resize', measureContainer)
})

const layout = computed(() => resolveTableLayout({
  allServers: props.allServers.length > 0 ? props.allServers : props.servers,
  sysConfig: props.sysConfig,
  isLoggedIn: props.isLoggedIn,
  adminMode: props.adminMode,
  batchMode: props.batchMode,
  coarsePointer: coarsePointer.value,
  hiddenKeys: props.hiddenColumns,
  columnWidths: props.columnWidths,
  containerWidth: containerWidth.value,
  guestHiddenMetrics: props.guestHiddenMetrics,
  guestView: props.guestView
}))

watch(
  () => ({
    availableColumns: layout.value.availableColumns,
    narrowGuardActive: layout.value.narrowGuardActive
  }),
  meta => emit('layout-meta', meta),
  { immediate: true }
)

const gridStyle = computed(() => ({
  gridTemplateColumns: layout.value.columns.map(c => `${c.effectiveWidthPx}px`).join(' '),
  width: `${layout.value.totalWidthPx}px`,
  minWidth: '100%'
}))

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
      col.isLastSticky && 'border-r border-border shadow-[4px_0_8px_-4px_rgb(0_0_0/0.12)]'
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
      'z-10',
      surface,
      col.isLastSticky && 'border-r border-border shadow-[4px_0_8px_-4px_rgb(0_0_0/0.12)]'
    ]
  }
  if (col.isStickyRight) {
    return [
      'z-10',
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
    cpuInfo: [Number(server.cpu_cores) ? server.cpu_cores + 'C' : '', String(server.arch || '').replace(/^x86_64$/, 'x64').replace(/^aarch64$/, 'arm64')].filter(Boolean).join(' · '),
    cpuPct: m.resources[0].value,
    ramPct: m.resources[1].value, ramUsed: server.ram_used, ramTotal: server.ram_total,
    diskPct: m.resources[2].value, diskUsed: server.disk_used, diskTotal: server.disk_total,
    swapPct: m.swap, swapUsed: server.swap_used, swapTotal: server.swap_total,
    diskIoValid: hasValidDiskIo(server.disk), gpus: parseGpuInfo(server.gpu_info),
    flagUrl: flag ? getBackendStaticAssetUrl(`flags/${flag}.svg`, server.apiIndex) : '',
    osUrl: getBackendStaticAssetUrl(getOSIconPath(server.os), server.apiIndex),
    osName: getOSDisplayName(server.os), regionName: getRegionDisplayName(server.region, currentLang.value),
    ipInfo: props.adminMode ? ipInfo : { ...ipInfo, hasRealIp: false },
    uptimeText: server.boot_time ? formatUptime(server.boot_time, 'en', m.now).split(' ')[0] : '',
    joinTs, joinDateText: joinTs ? formatShortDate(joinTs) : ''
  }
}))

function trafficBadge({ forecast, trafficInline }) {
  if (!forecast.hasLimit || forecast.status === 'exhausted') return trafficInline.forecastBadge
  const days = forecast.willExceedBeforeReset ? forecast.estimatedUsableDays : forecast.daysUntilReset
  return t(forecast.willExceedBeforeReset ? 'trafficEstimate' : 'trafficResetIn', { days: formatDaysLeft(days, currentLang.value) })
}

const handleHeaderSort = (col) => {
  if (!col.sortable || !col.sortKey) return
  emit('sort', col.sortKey)
}
</script>

<template>
  <div class="cf-table min-w-0">
    <!-- Narrow-screen guard alert (only shown when triggered) -->
    <div v-if="layout.narrowGuardActive" class="flex items-center gap-1.5 px-1 text-xs text-amber-500">
      <Icon icon="tabler:device-tablet" width="13" height="13" />
      <span>{{ t('colNarrowGuardTip') }}</span>
    </div>

    <div class="cf-table-header" :style="{ top: stickyTop + 'px' }">
      <div ref="headerTrack" class="overflow-x-auto" data-table-header @scroll.passive="syncScroll" @wheel="scrollHeader">
        <div class="cf-head grid items-stretch text-xs font-medium text-muted-foreground select-none"
          :style="gridStyle"
        >
          <div
            v-for="(col, colIdx) in layout.columns"
            :key="col.key"
            :data-col="col.key"
            :data-guest-hidden="isColGuestHiddenInEdit(col.key) ? 'true' : undefined"
            class="group/th cf-th relative flex gap-1 whitespace-nowrap"
            :class="[
              edit && col.key === 'rate' ? 'min-h-9 flex-col items-start justify-center py-1 px-1.5' : 'min-h-9 items-center',
              col.key === 'batchSelect'
                ? 'justify-center px-1'
                : col.key === 'actions'
                  ? (adminMode ? 'justify-center px-1.5' : 'justify-between px-1.5')
                  : col.carrierKey
                    ? 'justify-between px-1.5'
                    : col.key === 'rate' && edit
                      ? ''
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

            <template v-else-if="col.key === 'rate' && edit">
              <div class="flex w-full items-center justify-between gap-1">
                <span class="truncate">{{ headerLabel(col) }}</span>
              </div>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  class="cf-eye-chip"
                  data-editable="true"
                  :data-hidden="isKeyHidden('rate')"
                  :aria-pressed="isKeyHidden('rate')"
                  :title="eyeTitle('rate')"
                  @click.stop="emit('toggle-guest-hide', 'rate')"
                >
                  <Icon :icon="isKeyHidden('rate') ? 'tabler:eye-off' : 'tabler:eye'" width="11" height="11" />
                  <span>{{ t('guestHideRateLiveChip') }}</span>
                </button>
                <button
                  type="button"
                  class="cf-eye-chip"
                  data-editable="true"
                  :data-hidden="isKeyHidden('traffic')"
                  :aria-pressed="isKeyHidden('traffic')"
                  :title="eyeTitle('traffic')"
                  @click.stop="emit('toggle-guest-hide', 'traffic')"
                >
                  <Icon :icon="isKeyHidden('traffic') ? 'tabler:eye-off' : 'tabler:eye'" width="11" height="11" />
                  <span>{{ t('guestHideRateCumChip') }}</span>
                </button>
              </div>
            </template>

            <template v-else>
              <HoverTooltip placement="top" max-width="260px" class="min-w-0">
                <button
                  type="button"
                  class="flex min-w-0 max-w-full items-center gap-1 text-left"
                  :aria-pressed="col.sortable ? sortKey === col.sortKey : undefined"
                  :class="col.sortable ? 'cursor-pointer hover:text-foreground aria-pressed:text-emerald-700 dark:aria-pressed:text-emerald-400' : 'cursor-default'"
                  @click="handleHeaderSort(col)"
                >
                  <span class="truncate">{{ headerLabel(col) }}</span>
                  <span
                    v-if="col.sortable && sortKey === col.sortKey"
                    class="shrink-0 text-emerald-600 dark:text-emerald-400"
                  >
                    {{ sortDir === 1 ? '↑' : '↓' }}
                  </span>
                </button>
                <template #content>
                  <div class="w-56 space-y-1 text-xs leading-relaxed">
                    <div class="font-semibold text-foreground">{{ headerLabel(col) }}</div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                  </div>
                </template>
              </HoverTooltip>

              <span v-if="edit && col.key === 'name'" class="shrink-0 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                {{ t('guestHideNameHint') }}
              </span>
              <button
                v-else-if="edit && colSingleGuestKey(col.key)"
                type="button"
                class="cf-eye-btn"
                :data-toggle-hide="colSingleGuestKey(col.key)"
                :data-hidden="isKeyHidden(colSingleGuestKey(col.key))"
                :aria-pressed="isKeyHidden(colSingleGuestKey(col.key))"
                :title="eyeTitle(colSingleGuestKey(col.key))"
                :aria-label="eyeTitle(colSingleGuestKey(col.key))"
                @click.stop="emit('toggle-guest-hide', colSingleGuestKey(col.key))"
              >
                <Icon :icon="isKeyHidden(colSingleGuestKey(col.key)) ? 'tabler:eye-off' : 'tabler:eye'" width="13" height="13" />
              </button>
            </template>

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

      </div>
    </div>
    <div ref="scrollContainerRef" data-table-scroller="true" class="w-full overflow-x-auto rounded-b-xl border border-t-0 border-border bg-card"
      @scroll.passive="syncScroll">
      <div class="divide-y divide-border" :style="{ width: layout.totalWidthPx + 'px', minWidth: '100%' }">
        <template v-for="(vm, index) in rowViewModels" :key="vm.key">
        <article
          v-on="activation"
          :data-node="vm.key" :data-batch="batchMode"
          :draggable="canReorder"
          :data-selected="batchMode && selectedSet.has(vm.key)"
          :data-drop="dragOverId === vm.key"
          :data-row-status="vm.state"
          class="cf-unit cf-grid-row group grid items-stretch text-xs tabular-nums"
          :style="gridStyle"
          @dragstart="handleRowDragStart(vm.key, $event)"
          @dragover="handleRowDragOver(vm.key, $event)"
          @drop="handleRowDrop(vm.key, $event)"
          @dragend="handleRowDragEnd"
        >
          <div
            v-for="(col, colIdx) in layout.columns"
            :key="col.key"
            class="cf-td relative flex min-w-0 items-center"
            :data-col="col.key"
            :data-guest-hidden="isColGuestHiddenInEdit(col.key) ? 'true' : undefined"
            :class="[
              (colIdx === 0 || (col.key === 'name' && col.isSticky && col.stickyLeft === 0)) && 'cf-leading',
              ['batchSelect', 'actions'].includes(col.key)
                ? 'justify-center px-1'
                : col.carrierKey
                  ? 'justify-start px-1.5'
                  : col.key === 'gpu'
                    ? 'justify-start pl-2 pr-3'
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

            <template v-else-if="col.key === 'name'">
              <HoverTooltip placement="top" max-width="320px" class="min-w-0 flex-1">
                <div class="flex min-w-0 w-full flex-col justify-center">
                  <div class="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                    <span class="cf-node-dot" :title="t(vm.state)" role="img" :aria-label="t(vm.state)" />
                    <img v-if="!(guestView && isKeyHidden('system'))" :src="vm.osUrl" :alt="vm.osName" class="size-[18px] shrink-0 dark:rounded-full dark:bg-white/12" loading="lazy">
                    <template v-if="!(guestView && isKeyHidden('location'))">
                      <button
                        v-if="edit && (vm.flagUrl || vm.server.region)"
                        type="button"
                        class="cf-eye-chip shrink-0"
                        data-editable="true"
                        data-toggle-hide="location"
                        :data-hidden="isKeyHidden('location')"
                        :aria-pressed="isKeyHidden('location')"
                        :title="eyeTitle('location')"
                        @click.stop="emit('toggle-guest-hide', 'location')"
                      >
                        <img v-if="vm.flagUrl" :src="vm.flagUrl" :alt="vm.regionName" class="size-3.5 shrink-0 rounded-[2px] object-cover" loading="lazy">
                        <span v-if="vm.server.region">{{ vm.server.region }}</span>
                        <Icon :icon="isKeyHidden('location') ? 'tabler:eye-off' : 'tabler:eye'" width="10" height="10" />
                      </button>
                      <img
                        v-else-if="vm.flagUrl"
                        :src="vm.flagUrl"
                        :alt="vm.regionName"
                        class="size-4 shrink-0 rounded-[2px] object-cover"
                        loading="lazy"
                      >
                    </template>
                    <button type="button" data-host :disabled="batchMode" class="min-w-0 flex-1 truncate text-left text-[13.5px] font-semibold text-foreground"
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
                  <div class="cf-node-meta">
                    <span class="truncate">{{ [!(guestView && isKeyHidden('location')) && !edit ? vm.server.region : '', vm.server.server_group].filter(Boolean).join(' · ') }}</span>
                    <span
                      v-if="vm.online && vm.uptimeText && !(guestView && isKeyHidden('system'))"
                      class="inline-flex items-center gap-1"
                      :class="edit && isKeyHidden('system') ? 'opacity-50 line-through' : ''"
                    >
                      <Icon icon="tabler:clock" width="12" />{{ vm.uptimeText }}
                    </span>
                    <span v-if="!vm.online">{{ vm.report ? t('lastSeenMinutes', { n: vm.age }) : t(vm.state) }}</span>
                    <template v-if="edit">
                      <button
                        v-if="vm.priceText"
                        type="button"
                        class="cf-eye-chip"
                        data-editable="true"
                        data-toggle-hide="price"
                        :data-hidden="isKeyHidden('price')"
                        :aria-pressed="isKeyHidden('price')"
                        :title="eyeTitle('price')"
                        @click.stop="emit('toggle-guest-hide', 'price')"
                      >
                        <Icon :icon="isKeyHidden('price') ? 'tabler:eye-off' : 'tabler:eye'" width="10" height="10" />
                        <span>{{ vm.priceText }}</span>
                      </button>
                      <button
                        v-if="vm.expireInfo.configured"
                        type="button"
                        class="cf-eye-chip"
                        data-editable="true"
                        data-toggle-hide="expiry"
                        :data-hidden="isKeyHidden('expiry')"
                        :aria-pressed="isKeyHidden('expiry')"
                        :title="eyeTitle('expiry')"
                        @click.stop="emit('toggle-guest-hide', 'expiry')"
                      >
                        <Icon :icon="isKeyHidden('expiry') ? 'tabler:eye-off' : 'tabler:eye'" width="10" height="10" />
                        <span>{{ vm.expireInfo.label }}</span>
                      </button>
                    </template>
                    <span v-else-if="vm.priceText || vm.expireInfo.configured" class="cf-billing truncate" :data-tone="vm.tones.billing">
                      {{ [vm.priceText, vm.expireInfo.label].filter(Boolean).join(' · ') }}
                    </span>
                  </div>
                </div>
                <template #content>
                  <div class="w-64 space-y-1 text-xs tabular-nums">
                    <div class="break-all font-semibold text-foreground">{{ vm.server.name }}</div>
                    <div v-if="vm.server.server_group || (!(guestView && isKeyHidden('location')) && vm.regionName) || (!(guestView && isKeyHidden('system')) && vm.osName)" class="text-muted-foreground">
                      {{ [vm.server.server_group, !(guestView && isKeyHidden('location')) ? vm.regionName : '', !(guestView && isKeyHidden('system')) ? vm.osName : ''].filter(Boolean).join(' · ') }}
                    </div>
                    <div v-if="vm.expireInfo.configured && !(guestView && isKeyHidden('expiry'))">{{ t('expire') }} · {{ vm.expireInfo.date }}</div>
                    <div v-if="vm.ipInfo.hasRealIp" class="space-y-0.5 border-t border-border/60 pt-1 font-mono text-xs">
                      <div v-if="vm.ipInfo.ipv4">IPv4: {{ vm.ipInfo.ipv4 }}</div>
                      <div v-if="vm.ipInfo.ipv6" class="break-all">IPv6: {{ vm.ipInfo.ipv6 }}</div>
                    </div>
                    <div v-else-if="vm.ipInfo.stackLabel && !(guestView && isKeyHidden('location'))" class="border-t border-border/60 pt-1 text-muted-foreground">
                      IP: {{ vm.ipInfo.stackLabel }}
                    </div>
                  </div>
                </template>
              </HoverTooltip>
              <button type="button" class="cf-expand shrink-0 text-muted-foreground" :aria-expanded="expandedKey === vm.key" :aria-label="t('moreMetrics')"
                :aria-controls="'more-' + vm.key" @click="toggleRow(vm.key)">
                <Icon icon="tabler:chevron-down" width="14" class="cf-chevron" />
              </button>
            </template>

            <template v-else-if="col.key === 'cpu'">
              <HoverTooltip v-if="vm.online && vm.cpuPct != null" placement="top" class="w-full">
                <div class="cf-metric">
                  <div class="cf-metric-head">
                    <strong>{{ vm.cpuPct.toFixed(1) }}%</strong>
                    <button
                      v-if="edit && vm.cpuInfo"
                      type="button"
                      class="cf-eye-chip"
                      data-editable="true"
                      data-toggle-hide="cpuSpec"
                      data-inline-spec
                      :data-hidden="isKeyHidden('cpuSpec')"
                      :aria-pressed="isKeyHidden('cpuSpec')"
                      :title="eyeTitle('cpuSpec')"
                      @click.stop="emit('toggle-guest-hide', 'cpuSpec')"
                    >
                      <Icon :icon="isKeyHidden('cpuSpec') ? 'tabler:eye-off' : 'tabler:eye'" width="10" height="10" class="shrink-0" />
                      <span class="truncate">{{ vm.cpuInfo }}</span>
                    </button>
                    <span v-else-if="vm.cpuInfo && !(guestView && isKeyHidden('cpuSpec'))" class="truncate rounded bg-muted px-1">{{ vm.cpuInfo }}</span>
                  </div>
                  <ProgressBar :percentage="vm.cpuPct" :tone="getUsageTone(vm.cpuPct)" :height="6" />
                  <div class="cf-metric-foot" :data-tone="vm.tones.load">
                    <Icon icon="tabler:gauge" width="13" />Load {{ vm.load.load1.toFixed(2) }} / {{ vm.load.load5.toFixed(2) }}
                  </div>
                </div>
                <template #content>
                  <template v-if="!(guestView && isKeyHidden('cpuSpec')) && (vm.server.cpu_info || vm.server.arch)">
                    {{ vm.server.cpu_info }} {{ vm.server.arch }}
                  </template>
                  <div>Load {{ vm.load.load1.toFixed(2) }} / {{ vm.load.load5.toFixed(2) }} / {{ vm.load.load15.toFixed(2) }}</div>
                </template>
              </HoverTooltip>
              <span v-else>—</span>
            </template>

            <template v-else-if="col.key === 'memory'">
              <HoverTooltip v-if="vm.online && vm.ramPct != null" placement="top" class="w-full">
                <div class="cf-metric">
                  <div class="cf-metric-head">
                    <strong>{{ vm.ramPct.toFixed(1) }}%</strong>
                    <span class="truncate">{{ formatMbCompact(vm.ramUsed) }}/{{ formatMbCompact(vm.ramTotal) }}</span>
                  </div>
                  <div class="space-y-0.5">
                    <ProgressBar :percentage="vm.ramPct" :tone="getUsageTone(vm.ramPct)" :height="6" />
                    <ProgressBar v-if="vm.swapPct != null" data-swap-minibar :percentage="vm.swapPct" tone="swap" :height="2.5" />
                  </div>
                  <div class="cf-metric-foot" :data-tone="vm.tones.swap">Swap {{ vm.swapPct == null ? '—' : vm.swapPct.toFixed(0) + '%' }}</div>
                </div>
                <template #content>
                  RAM {{ formatMb(vm.ramUsed) }} / {{ formatMb(vm.ramTotal) }}
                  <div v-if="vm.swapPct != null">Swap {{ formatMb(vm.swapUsed) }} / {{ formatMb(vm.swapTotal) }}</div>
                </template>
              </HoverTooltip>
              <span v-else>—</span>
            </template>

            <template v-else-if="col.key === 'disk'">
              <HoverTooltip v-if="vm.online && vm.diskPct != null" placement="top" class="w-full">
                <div class="cf-metric">
                  <div class="cf-metric-head">
                    <strong>{{ vm.diskPct.toFixed(1) }}%</strong>
                    <span class="truncate">{{ formatMbCompact(vm.diskUsed) }}/{{ formatMbCompact(vm.diskTotal) }}</span>
                  </div>
                  <ProgressBar :percentage="vm.diskPct" :tone="getUsageTone(vm.diskPct)" :height="6" />
                  <div class="cf-metric-foot">
                    <template v-if="vm.diskIoValid">
                      <Icon icon="tabler:arrow-down" width="12" :aria-label="t('diskReadLabel')" />
                      <span class="truncate">{{ formatSpeedCompact(vm.server.disk.read_bps) }}</span>
                      <Icon icon="tabler:arrow-up" width="12" :aria-label="t('diskWriteLabel')" />
                      <span class="truncate">{{ formatSpeedCompact(vm.server.disk.write_bps) }}</span>
                    </template>
                  </div>
                </div>
                <template #content>
                  {{ formatMb(vm.diskUsed) }} / {{ formatMb(vm.diskTotal) }}
                  <div v-if="vm.diskIoValid">
                    R {{ formatSpeed(vm.server.disk.read_bps) }} ({{ vm.server.disk.read_iops }} IOPS) ·
                    W {{ formatSpeed(vm.server.disk.write_bps) }} ({{ vm.server.disk.write_iops }} IOPS)
                    <div>Await {{ vm.server.disk.await_ms }}ms · Util {{ vm.server.disk.util }}%</div>
                  </div>
                </template>
              </HoverTooltip>
              <span v-else>—</span>
            </template>

            <template v-else-if="col.key === 'traffic' && vm.forecast">
              <HoverTooltip placement="top" max-width="340px" class="w-full">
                <div class="cf-metric" data-traffic-grid>
                  <div class="cf-metric-head">
                    <strong>{{ vm.trafficInline.pctText }}</strong>
                    <span class="truncate">{{ vm.forecast.hasLimit ? vm.trafficInline.usedOverLimit : vm.trafficInline.resetText }}</span>
                  </div>
                  <ProgressBar :percentage="vm.forecast.usagePercent" :tone="vm.forecast.status" :height="6" />
                  <div class="cf-metric-foot justify-between">
                    <span class="truncate">↑{{ formatBytesCompact(vm.forecast.txMonthly) }} · ↓{{ formatBytesCompact(vm.forecast.rxMonthly) }}</span>
                    <span class="cf-status shrink-0" :data-tone="vm.tones.traffic">{{ trafficBadge(vm) }}</span>
                  </div>
                </div>
                <template #content><TrafficTooltipContent :forecast="vm.forecast" /></template>
              </HoverTooltip>
            </template>

            <template v-else-if="col.key === 'rate'">
              <div v-if="vm.online" data-rate-grid class="cf-rate">
                <div
                  v-if="!guestView || !isKeyHidden('rate')"
                  data-rate-part="live"
                  :data-guest-hidden="edit && isKeyHidden('rate') ? 'true' : undefined"
                  class="cf-rate-half flex flex-col"
                >
                  <strong><span class="text-emerald-700 dark:text-emerald-400">↑</span> {{ vm.up }}</strong>
                  <strong><span class="text-blue-700 dark:text-blue-400">↓</span> {{ vm.down }}</strong>
                </div>
                <div
                  v-if="(!guestView || !isKeyHidden('traffic')) && (vm.server.net_tx != null || vm.server.net_rx != null)"
                  data-rate-part="cum"
                  :data-guest-hidden="edit && isKeyHidden('traffic') ? 'true' : undefined"
                  class="cf-rate-half truncate"
                >
                  <span class="truncate">Σ ↑{{ formatBytesCompact(vm.server.net_tx) }} ↓{{ formatBytesCompact(vm.server.net_rx) }}</span>
                </div>
              </div>
              <span v-else>—</span>
            </template>

            <!-- 9. INDEPENDENT 3-NET CARRIER COLUMNS (CT / CU / CM) -->
            <template v-else-if="(col.carrierKey || col.probeKey) && vm.lines && vm.online">
              <CarrierSparklineCell table
                :server="vm.server"
                :carrier-key="col.carrierKey || col.probeKey"
                :carrier-label="getColumnLabel(col, vm.server.sysConfig, t)"
                :latency-window="latencyWindow"
                :now-tick="vm.now"
                @open-ping="emit('open-ping', $event)"
              />
            </template>

            <!-- ==================== EXTENDED DETAIL COLUMNS (MISSING = PURE BLANK!) ==================== -->

            <!-- GPU (Pure blank when node has no GPU) -->
            <template v-else-if="col.key === 'gpu'">
              <HoverTooltip v-if="vm.gpus.length > 0" placement="top">
                <span class="truncate rounded bg-sky-500/10 px-1.5 py-0.5 text-xs font-medium text-sky-600 dark:text-sky-300">
                  {{ vm.gpus.length === 1 && vm.gpus[0].info != null ? `${vm.gpus[0].name || 'GPU'} ${Number(vm.gpus[0].info).toFixed(0)}%` : `GPU ×${vm.gpus.length}` }}
                </span>
                <template #content>
                  <div class="w-60 space-y-1 text-xs">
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

            <!-- TCP / UDP Connections -->
            <template v-else-if="col.key === 'connections'">
              <HoverTooltip v-if="(vm.server.tcp_conn != null || vm.server.udp_conn != null)" placement="top" class="w-full">
                <div class="grid w-full grid-cols-2 gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span class="truncate">T {{ vm.server.tcp_conn ?? '—' }}</span>
                  <span class="truncate">U {{ vm.server.udp_conn ?? '—' }}</span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-xs">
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
                <span class="truncate text-xs text-muted-foreground">{{ vm.server.processes }}</span>
                <template #content>
                  <div class="w-56 space-y-1 text-xs">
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
                  class="flex w-full min-w-0 items-center justify-between gap-1 rounded px-1 py-0.5 text-left font-mono text-xs text-foreground/90 transition-colors hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400"
                  :title="t('copyIp')"
                  @click.stop="handleCopyIp(vm.key, vm.ipInfo.primaryIp)"
                >
                  <span class="truncate">{{ vm.ipInfo.primaryIp }}</span>
                  <span class="flex shrink-0 items-center gap-0.5">
                    <span
                      v-if="vm.ipInfo.ipv4 && vm.ipInfo.ipv6"
                      class="rounded bg-muted px-1 text-xs font-sans text-muted-foreground"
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
                  class="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
                >
                  {{ vm.ipInfo.stackLabel }}
                </span>
                <template #content>
                  <div class="w-64 space-y-1 text-xs">
                    <div class="flex items-center justify-between font-semibold">
                      <span>{{ t('colIpAddress') }}</span>
                      <span v-if="copiedKey === vm.key" class="text-xs text-emerald-500">{{ t('copied') }}</span>
                    </div>
                    <p class="text-muted-foreground">{{ getColumnPurpose(col, currentLang) }}</p>
                    <div v-if="vm.expireInfo.configured">{{ t('expire') }} · {{ vm.expireInfo.date }}</div>
                    <div v-if="vm.ipInfo.hasRealIp" class="space-y-0.5 border-t border-border/60 pt-1 font-mono text-xs">
                      <div v-if="vm.ipInfo.ipv4">IPv4: {{ vm.ipInfo.ipv4 }}</div>
                      <div v-if="vm.ipInfo.ipv6" class="break-all">IPv6: {{ vm.ipInfo.ipv6 }}</div>
                      <div class="pt-0.5 font-sans text-xs text-muted-foreground">{{ t('copyIp') }}</div>
                    </div>
                    <div v-else class="flex items-center gap-1 border-t border-border/60 pt-1">
                      <span>IPv4:</span>
                      <Icon :icon="vm.ipInfo.hasV4 ? 'tabler:check' : 'tabler:x'" width="12" height="12" class="inline shrink-0" />
                      <span>· IPv6:</span>
                      <Icon :icon="vm.ipInfo.hasV6 ? 'tabler:check' : 'tabler:x'" width="12" height="12" class="inline shrink-0" />
                    </div>
                  </div>
                </template>
              </HoverTooltip>
            </template>

            <!-- Join Time (Pure blank if missing) -->
            <template v-else-if="col.key === 'joinTime'">
              <HoverTooltip v-if="vm.joinDateText" placement="top">
                <span class="truncate text-xs text-muted-foreground">{{ vm.joinDateText }}</span>
                <template #content>
                  <div class="w-56 space-y-1 text-xs">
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
                  <span class="truncate text-xs text-foreground/85">{{ vm.server.os || vm.osName }}</span>
                  <span v-if="vm.server.kernel_version" class="mt-0.5 truncate text-xs text-muted-foreground">
                    {{ vm.server.kernel_version }}
                  </span>
                </div>
                <template #content>
                  <div class="w-60 space-y-1 text-xs">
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

            <!-- Tags -->
            <template v-else-if="col.key === 'tags'">
              <HoverTooltip v-if="vm.tags.length > 0" placement="top" class="w-full">
                <div class="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
                  <span
                    v-for="tag in vm.tags.slice(0, 2)"
                    :key="tag"
                    class="truncate rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground"
                  >
                    {{ tag }}
                  </span>
                  <span v-if="vm.tags.length > 2" class="shrink-0 text-xs text-muted-foreground">
                    +{{ vm.tags.length - 2 }}
                  </span>
                </div>
                <template #content>
                  <div class="w-56 space-y-1 text-xs">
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
                    <span class="truncate font-mono text-xs text-foreground/90">
                      {{ String(vm.server.ddns.domain).split(',')[0].trim() }}
                    </span>
                    <span
                      v-if="String(vm.server.ddns.domain).split(',').filter(Boolean).length > 1"
                      class="shrink-0 rounded bg-muted px-1 font-mono text-xs font-semibold text-muted-foreground"
                    >
                      +{{ String(vm.server.ddns.domain).split(',').filter(Boolean).length - 1 }}
                    </span>
                    <span
                      v-if="vm.server.ddns?.ip_drifted"
                      class="shrink-0 rounded bg-amber-500/15 px-1 text-xs font-semibold text-amber-600 dark:text-amber-400"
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
                  <span v-else class="truncate text-xs text-muted-foreground/75">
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
              <button v-if="adminMode && layout.compactActions" type="button" class="cf-touch-more"
                :aria-expanded="expandedKey === vm.key" :aria-controls="'more-' + vm.key" @click="toggleRow(vm.key)">
                {{ t('rowMore') }}
              </button>
              <div v-else-if="adminMode" class="cf-inline-actions flex items-center gap-1" @click.stop>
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
                  <span class="whitespace-nowrap text-xs">{{ t('editNodeTip') }}</span>
                </template>
              </HoverTooltip>
            </template>
          </div>
        </article>
        <section v-if="expandedKey === vm.key" :id="'more-' + vm.key" class="cf-extra sticky left-0 space-y-2 bg-card p-3 text-xs"
          :style="{ maxWidth: containerWidth ? containerWidth + 'px' : '100%' }">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="break-all">{{ vm.server.name }}</strong>
            <button v-if="!batchMode" type="button" @click="emit('select-node', vm.server)">{{ t('rowDetail') }}</button>
            <button v-if="isLoggedIn && !adminMode" type="button" @click="emit('edit-server', vm.server)">{{ t('editNode') }}</button>
            <template v-if="canReorder">
              <button type="button" :disabled="!index" @click="moveRow(index, -1)">↑ {{ t('moveEarlier') }}</button>
              <button type="button" :disabled="index === servers.length - 1" @click="moveRow(index, 1)">↓ {{ t('moveLater') }}</button>
            </template>
          </div>
          <NodeExpansion :server="vm.server" :latency-window="latencyWindow" :guest-view="guestView" :guest-edit-mode="edit" :guest-hidden-metrics="guestHiddenMetrics"
            @open-ping="emit('open-ping', vm.server)" />
          <AdminRowActions :compact="layout.compactActions" :global-ddns-enabled="globalDdnsEnabled" :ddns-lock="ddnsLock" v-if="adminMode && vm.server._adminHydrated" :server="vm.server" :busy="ddnsBusyMap[vm.server.id]"
            @action="name => emit(name, vm.server)" />
        </section>
        </template>
      </div>
    </div>
  </div>
</template>
