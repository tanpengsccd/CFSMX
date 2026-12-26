<script setup>
import { computed } from 'vue'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { t } from '../utils/i18n.js'
import { alertTone } from '../utils/metricCatalog.js'
import ThreeNetSparkline from './ThreeNetSparkline.vue'
import ProgressBar from './ui/ProgressBar.vue'

const props = defineProps({
  latencyWindow: String,
  server: { type: Object, required: true },
  guestView: { type: Boolean, default: false },
  guestHiddenMetrics: { type: Array, default: () => [] }
})
const emit = defineEmits(['open-ping'])
const m = computed(() => props.server._metrics)
const hiddenSet = computed(() => props.guestView
  ? toHiddenSet(props.guestHiddenMetrics?.length ? props.guestHiddenMetrics : props.server?.sysConfig?.guest_hidden_metrics)
  : new Set())
const visibleResources = computed(() => (m.value?.resources || []).filter(r => !r.hidden))
const showRate = computed(() => !hiddenSet.value.has('rate'))
const showProbes = computed(() => m.value.online && m.value.lines && !hiddenSet.value.has('probes'))
</script>

<template>
  <div class="cf-metrics">
    <div
      v-if="visibleResources.length > 0"
      class="cf-resources"
      :style="visibleResources.length < 3 ? { gridTemplateColumns: `repeat(${visibleResources.length}, minmax(0, 1fr))` } : undefined"
    >
      <div v-for="r in visibleResources" :key="r.key" :data-tone="alertTone(r.tone) ? r.tone : undefined"
        class="cf-cell grid min-w-0 gap-1 rounded-md px-1.5 py-1">
        <div class="flex min-w-0 items-baseline justify-between gap-x-1 whitespace-nowrap tabular-nums">
          <span>{{ r.label }}</span><strong>{{ r.text }}</strong>
        </div>
        <ProgressBar :percentage="m.online ? r.value : 0" :tone="r.tone" />
      </div>
    </div>
    <div v-if="showRate" class="cf-speeds"><span>↑ {{ m.up }}</span><span>↓ {{ m.down }}</span></div>
    <div v-if="m.online && ((!hiddenSet.has('cpuLoad') && alertTone(m.tones.load)) || (!hiddenSet.has('memory') && alertTone(m.tones.swap)))" class="flex flex-wrap gap-1">
      <span v-if="!hiddenSet.has('cpuLoad') && alertTone(m.tones.load)" class="cf-status" :data-tone="m.tones.load">{{ t('colLoad') }} {{ m.load.load1 }} / {{ m.load.load5 }}</span>
      <span v-if="!hiddenSet.has('memory') && alertTone(m.tones.swap)" class="cf-status" :data-tone="m.tones.swap">Swap {{ Math.round(m.swap) }}%</span>
    </div>
    <div v-if="m.forecast && !hiddenSet.has('traffic')" class="cf-cell cf-cycle" :data-tone="m.tones.traffic">
      <strong>{{ m.trafficInline.pctText }}</strong>
      <div v-if="m.forecast.hasLimit" class="min-w-6 flex-1">
        <ProgressBar :percentage="m.forecast.usagePercent" :tone="m.tones.traffic" />
      </div>
      <span>{{ m.forecast.status === 'exhausted' ? m.trafficInline.forecastBadge : m.trafficInline.remainText }}</span>
      <span>{{ t('resetShort', { day: m.forecast.resetDay }) }}</span>
    </div>
    <ThreeNetSparkline v-if="showProbes" :server="server" :probes="m.summary" :latency-window="latencyWindow" @open-ping="emit('open-ping', $event)" />
    <div v-if="(!hiddenSet.has('probes') && m.faults.length > m.summary.length) || m.priceText || m.expireInfo.configured || m.tags.length"
      class="flex min-w-0 flex-wrap items-center gap-1">
      <span v-if="!hiddenSet.has('probes') && m.faults.length > m.summary.length" class="cf-status" :data-tone="m.faults[0].tone">
        {{ t('extraLines', { n: m.faults.length - m.summary.length }) }}
      </span>
      <span v-if="m.tags.length" class="flex min-w-0 max-w-full grow basis-24 gap-1">
        <span class="truncate">{{ m.tags[0] }}</span><span v-if="m.tags.length > 1" class="shrink-0">+{{ m.tags.length - 1 }}</span>
      </span>
      <span v-if="m.priceText" class="wrap-anywhere">{{ m.priceText }}</span>
      <span v-if="m.expireInfo.configured" :data-tone="m.tones.billing || 'neutral'" class="cf-status">
        {{ m.expireInfo.date }} · {{ m.expireInfo.label }}
      </span>
    </div>
  </div>
</template>
