<script setup>
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, ref } from 'vue'
import { getGuestMetricLabel, toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { formatBytesSplit } from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'

const props = defineProps({
  small: Boolean,
  stats: { type: Object, required: true },
  servers: { type: Array, default: () => [] },
  regionStats: { type: Object, default: () => ({}) },
  selectedRegion: { type: String, default: '' },
  guestView: { type: Boolean, default: false },
  guestEditMode: { type: Boolean, default: false },
  guestHiddenMetrics: { type: Array, default: () => [] }
})

const emit = defineEmits(['select-region', 'toggle-guest-hide'])
const expanded = ref(false)

const WorldMapPanel = defineAsyncComponent(() => import('./WorldMapPanel.vue'))
const { perf } = usePerformanceSettings()

const hiddenSet = computed(() => toHiddenSet(props.guestHiddenMetrics))
const edit = computed(() => !props.guestView && props.guestEditMode)
const hideLocation = computed(() => hiddenSet.value.has('location'))
const hideTraffic = computed(() => hiddenSet.value.has('traffic'))
const hideRate = computed(() => hiddenSet.value.has('rate'))

const showRegionCard = computed(() => !props.guestView || !hideLocation.value)
const showTrafficCard = computed(() => !props.guestView || !hideTraffic.value)
const showRateCards = computed(() => !props.guestView || !hideRate.value)
const visibleCardCount = computed(() => 1 + (showRegionCard.value ? 1 : 0) + (showTrafficCard.value ? 1 : 0) + (showRateCards.value ? 2 : 0))
const kpiGridClass = computed(() => {
  const n = visibleCardCount.value
  if (n <= 1) return 'grid-cols-1'
  if (n === 2) return 'grid-cols-2'
  if (n === 3) return 'grid-cols-2 sm:grid-cols-3'
  if (n === 4) return 'grid-cols-2 lg:grid-cols-4'
  return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'
})

const eyeTitle = (key) => {
  const label = getGuestMetricLabel(key, currentLang.value)
  return hiddenSet.value.has(key)
    ? t('guestHideEyeShowTip', { label })
    : t('guestHideEyeHideTip', { label })
}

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
      <button type="button" class="inline-flex cursor-pointer items-center gap-1" :aria-expanded="expanded" aria-controls="overview-kpi-grid" @click="expanded = !expanded">
        {{ t('online') }} <strong>{{ stats.online }}/{{ stats.total }}</strong>
        <Icon aria-hidden="true" icon="tabler:chevron-down" width="14" class="cf-chevron" />
      </button>
    </div>
    <div id="overview-kpi-grid" class="cf-collapse-grid" :data-open="!small || expanded" :data-overflow="!small || expanded ? 'visible' : 'hidden'" :inert="small && !expanded">
      <div class="cf-collapse-inner">
        <div class="grid gap-2.5 tabular-nums" :class="kpiGridClass">
      <!-- Online / Total (Hero full-width on narrow mobile when odd card count) -->
      <div
        data-kpi="online"
        class="emerald-surface flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3"
        :class="visibleCardCount % 2 === 1 ? 'col-span-2 sm:col-span-1' : ''"
      >
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ t('onlineNodes') }}</span>
          <Icon icon="tabler:server-2" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="flex flex-wrap items-baseline gap-1.5">
          <span class="text-xl font-bold text-emerald-600 dark:text-emerald-400">{{ stats.online }}</span>
          <span class="text-xs text-muted-foreground">/ {{ stats.total }}</span>
        </div>
      </div>

      <!-- Regions -->
      <div
        v-if="showRegionCard"
        data-kpi="regions"
        :data-guest-hidden="edit && hideLocation ? 'true' : undefined"
        class="emerald-surface cf-kpi-card flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3"
      >
        <div class="flex items-center justify-between gap-1 text-xs text-muted-foreground">
          <span>{{ t('worldMapTitle') }}</span>
          <button
            v-if="edit"
            type="button"
            class="cf-eye-btn"
            :data-hidden="hideLocation"
            :aria-pressed="hideLocation"
            :title="eyeTitle('location')"
            :aria-label="eyeTitle('location')"
            @click.stop="emit('toggle-guest-hide', 'location')"
          >
            <Icon :icon="hideLocation ? 'tabler:eye-off' : 'tabler:eye'" width="13" height="13" />
          </button>
          <Icon v-else icon="tabler:world" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="cf-kpi-val flex items-baseline gap-1">
          <span class="text-xl font-bold">{{ regionCount }}</span>
          <span class="text-xs text-muted-foreground">{{ t('worldMapRegions') }}</span>
        </div>
      </div>

      <!-- Cumulative Traffic -->
      <div
        v-if="showTrafficCard"
        data-kpi="traffic"
        :data-guest-hidden="edit && hideTraffic ? 'true' : undefined"
        class="emerald-surface cf-kpi-card flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3"
      >
        <div class="flex items-center justify-between gap-1 text-xs text-muted-foreground">
          <span>{{ t('totalTraffic') }}</span>
          <button
            v-if="edit"
            type="button"
            class="cf-eye-btn"
            :data-hidden="hideTraffic"
            :aria-pressed="hideTraffic"
            :title="eyeTitle('traffic')"
            :aria-label="eyeTitle('traffic')"
            @click.stop="emit('toggle-guest-hide', 'traffic')"
          >
            <Icon :icon="hideTraffic ? 'tabler:eye-off' : 'tabler:eye'" width="13" height="13" />
          </button>
          <Icon v-else icon="tabler:arrows-up-down" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="cf-kpi-val flex items-baseline justify-between gap-1">
          <div class="flex items-baseline gap-1">
            <span class="text-xl font-bold">{{ totalTrafficSplit.value }}</span>
            <span class="text-xs text-muted-foreground">{{ totalTrafficSplit.unit }}</span>
          </div>
          <span class="hidden text-xs text-muted-foreground xl:inline">
            ↑{{ txSplit.value }}{{ txSplit.unit }} ↓{{ rxSplit.value }}{{ rxSplit.unit }}
          </span>
        </div>
      </div>

      <!-- Live Upload -->
      <div
        v-if="showRateCards"
        data-kpi="up"
        :data-guest-hidden="edit && hideRate ? 'true' : undefined"
        class="emerald-surface cf-kpi-card flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3"
      >
        <div class="flex items-center justify-between gap-1 text-xs text-muted-foreground">
          <span>{{ t('realtimeUp') }}</span>
          <button
            v-if="edit"
            type="button"
            class="cf-eye-btn"
            :data-hidden="hideRate"
            :aria-pressed="hideRate"
            :title="eyeTitle('rate')"
            :aria-label="eyeTitle('rate')"
            @click.stop="emit('toggle-guest-hide', 'rate')"
          >
            <Icon :icon="hideRate ? 'tabler:eye-off' : 'tabler:eye'" width="13" height="13" />
          </button>
          <Icon v-else icon="tabler:chevrons-up" width="16" height="16" class="text-emerald-500/70" />
        </div>
        <div class="cf-kpi-val flex items-baseline gap-1">
          <span class="text-xl font-bold text-emerald-600 dark:text-emerald-400">{{ speedOutSplit.value }}</span>
          <span class="text-xs text-muted-foreground">{{ speedOutSplit.unit }}/s</span>
        </div>
      </div>

      <!-- Live Download -->
      <div
        v-if="showRateCards"
        data-kpi="down"
        :data-guest-hidden="edit && hideRate ? 'true' : undefined"
        class="emerald-surface cf-kpi-card flex flex-col justify-between gap-1 rounded-xl border border-border/70 p-3"
      >
        <div class="flex items-center justify-between gap-1 text-xs text-muted-foreground">
          <span>{{ t('realtimeDown') }}</span>
          <button
            v-if="edit"
            type="button"
            class="cf-eye-btn"
            :data-hidden="hideRate"
            :aria-pressed="hideRate"
            :title="eyeTitle('rate')"
            :aria-label="eyeTitle('rate')"
            @click.stop="emit('toggle-guest-hide', 'rate')"
          >
            <Icon :icon="hideRate ? 'tabler:eye-off' : 'tabler:eye'" width="13" height="13" />
          </button>
          <Icon v-else icon="tabler:chevrons-down" width="16" height="16" class="text-sky-500/70" />
        </div>
        <div class="cf-kpi-val flex items-baseline gap-1">
          <span class="text-xl font-bold text-sky-600 dark:text-sky-400">{{ speedInSplit.value }}</span>
          <span class="text-xs text-muted-foreground">{{ speedInSplit.unit }}/s</span>
        </div>
      </div>
        </div>
      </div>
    </div>

    <!-- Optional lightweight ECharts 2D World Map with real country outlines (hidden when guest hides location) -->
    <WorldMapPanel
      v-if="perf.showWorldMap && showRegionCard"
      :servers="servers"
      :selected-region="selectedRegion"
      @select-region="emit('select-region', $event)"
    />
  </section>
</template>
