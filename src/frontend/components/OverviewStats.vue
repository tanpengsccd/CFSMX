<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, ref } from 'vue'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { formatBytesSplit } from '../utils/format.js'
import { t } from '../utils/i18n.js'

const props = defineProps({
  small: Boolean,
  counts: { type: Object, required: true },
  stats: { type: Object, required: true },
  servers: { type: Array, default: () => [] },
  regionStats: { type: Object, default: () => ({}) },
  selectedRegion: { type: String, default: '' }
})

const emit = defineEmits(['select-region', 'filter'])
const expanded = ref(false)

const WorldMapPanel = defineAsyncComponent(() => import('./WorldMapPanel.vue'))
const { perf } = usePerformanceSettings()

const totalTrafficSplit = computed(() =>
  formatBytesSplit((Number(props.stats.globalNetRx) || 0) + (Number(props.stats.globalNetTx) || 0))
)
const txSplit = computed(() => formatBytesSplit(Number(props.stats.globalNetTx) || 0))
const rxSplit = computed(() => formatBytesSplit(Number(props.stats.globalNetRx) || 0))
const speedOutSplit = computed(() => formatBytesSplit(Number(props.stats.globalSpeedOut) || 0))
const speedInSplit = computed(() => formatBytesSplit(Number(props.stats.globalSpeedIn) || 0))
const regionCount = computed(() => Object.keys(props.regionStats || {}).length)
</script>

<template>
  <section class="space-y-3">
    <div v-if="small" class="flex flex-wrap items-center justify-between gap-1 text-xs tabular-nums">
      <button type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        {{ t('online') }} <strong>{{ stats.online }}/{{ stats.total }}</strong> {{ expanded ? '▴' : '▾' }}
      </button>
      <button type="button" class="cf-status" data-tone="danger" @click="emit('filter', 'offline')">
        {{ t('offline') }} {{ counts.offline }}
      </button>
      <button type="button" class="cf-status" data-tone="warn" @click="emit('filter', 'faults')">
        {{ t('faultCount') }} {{ counts.faults }}
      </button>
    </div>
    <div v-if="!small || expanded" class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5 tabular-nums">
      <!-- Online / Total (Hero full-width on narrow mobile so remaining 4 KPI cards form a clean 2x2 grid) -->
      <div class="emerald-surface col-span-2 flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3 sm:col-span-1">
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('onlineNodes') }}</span>
          <Icon icon="tabler:server-2" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="flex flex-wrap items-baseline gap-1.5">
          <span class="text-xl font-bold text-emerald-600 dark:text-emerald-400">{{ stats.online }}</span>
          <span class="text-xs text-muted-foreground">/ {{ stats.total }}</span>
          <button type="button" class="cf-status ml-auto text-xs" data-tone="danger" @click="emit('filter', 'offline')">
            {{ counts.offline }} {{ t('offline') }}
          </button>
          <button type="button" class="cf-status text-xs" data-tone="warn" @click="emit('filter', 'faults')">
            {{ counts.faults }} {{ t('faultCount') }}
          </button>
        </div>
      </div>

      <!-- Regions -->
      <div class="emerald-surface flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3">
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('worldMapTitle') }}</span>
          <Icon icon="tabler:world" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="flex items-baseline gap-1">
          <span class="text-xl font-bold">{{ regionCount }}</span>
          <span class="text-xs text-muted-foreground">{{ t('worldMapRegions') }}</span>
        </div>
      </div>

      <!-- Cumulative Traffic -->
      <div class="emerald-surface flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3">
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('totalTraffic') }}</span>
          <Icon icon="tabler:arrows-up-down" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="flex items-baseline justify-between gap-1">
          <div class="flex items-baseline gap-1">
            <span class="text-xl font-bold">{{ totalTrafficSplit.value }}</span>
            <span class="text-xs text-muted-foreground">{{ totalTrafficSplit.unit }}</span>
          </div>
          <span class="hidden text-[10px] text-muted-foreground xl:inline">
            ↑{{ txSplit.value }}{{ txSplit.unit }} ↓{{ rxSplit.value }}{{ rxSplit.unit }}
          </span>
        </div>
      </div>

      <!-- Live Upload -->
      <div class="emerald-surface flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3">
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('realtimeUp') }}</span>
          <Icon icon="tabler:chevrons-up" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="flex items-baseline gap-1">
          <span class="text-xl font-bold text-emerald-600 dark:text-emerald-400">{{ speedOutSplit.value }}</span>
          <span class="text-xs text-muted-foreground">{{ speedOutSplit.unit }}/s</span>
        </div>
      </div>

      <!-- Live Download -->
      <div class="emerald-surface flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3">
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('realtimeDown') }}</span>
          <Icon icon="tabler:chevrons-down" width="16" height="16" class="text-sky-500/70" />
        </div>
        <div class="flex items-baseline gap-1">
          <span class="text-xl font-bold text-sky-600 dark:text-sky-400">{{ speedInSplit.value }}</span>
          <span class="text-xs text-muted-foreground">{{ speedInSplit.unit }}/s</span>
        </div>
      </div>
    </div>

    <!-- Optional lightweight ECharts 2D World Map with real country outlines (mounted ONLY when enabled in Performance Settings) -->
    <WorldMapPanel
      v-if="perf.showWorldMap && (!small || expanded)"
      :servers="servers"
      :selected-region="selectedRegion"
      @select-region="emit('select-region', $event)"
    />
  </section>
</template>
