<script setup>
import { computed } from 'vue'
import { t } from '../utils/i18n.js'
import { alertTone } from '../utils/metricCatalog.js'
import ThreeNetSparkline from './ThreeNetSparkline.vue'
import ProgressBar from './ui/ProgressBar.vue'

const props = defineProps({ server: { type: Object, required: true }, row: Boolean })
const emit = defineEmits(['open-ping'])
const m = computed(() => props.server._metrics)
const visibleLines = computed(() => {
  if (!props.row) return m.value.summary
  if (m.value.faults.length) return [m.value.faults[0]]
  return [...m.value.probes].sort((a, b) => b.ping.value - a.ping.value).slice(0, 1)
})
</script>

<template>
  <div class="cf-metrics" :class="{ 'cf-metrics-row': row }">
    <div class="cf-resources">
      <div v-for="r in m.resources" :key="r.key" :data-tone="alertTone(r.tone) ? r.tone : undefined"
        class="cf-cell grid min-w-0 gap-1 rounded-md px-1.5 py-1">
        <div class="flex flex-wrap items-baseline justify-between gap-x-1">
          <span>{{ r.label }}</span><strong>{{ r.text }}</strong>
        </div>
        <ProgressBar :percentage="m.online ? r.value : 0" :tone="r.tone" />
      </div>
    </div>
    <div class="cf-speeds"><span>↑ {{ m.up }}</span><span>↓ {{ m.down }}</span></div>
    <div v-if="m.online && (alertTone(m.tones.load) || alertTone(m.tones.swap))" class="flex flex-wrap gap-1">
      <span v-if="alertTone(m.tones.load)" class="cf-status" :data-tone="m.tones.load">{{ t('colLoad') }} {{ m.load.load1 }} / {{ m.load.load5 }}</span>
      <span v-if="alertTone(m.tones.swap)" class="cf-status" :data-tone="m.tones.swap">Swap {{ Math.round(m.swap) }}%</span>
    </div>
    <div v-if="m.forecast && (!row || alertTone(m.tones.traffic))" class="cf-cell cf-cycle" :data-tone="m.tones.traffic">
      <strong>{{ m.trafficInline.pctText }}</strong>
      <ProgressBar v-if="m.forecast.hasLimit" class="min-w-6 flex-1" :percentage="m.forecast.usagePercent" :tone="m.tones.traffic" />
      <span>{{ m.forecast.status === 'exhausted' ? m.trafficInline.forecastBadge : m.trafficInline.remainText }}</span>
      <span>{{ t('resetShort', { day: m.forecast.resetDay }) }}</span>
    </div>
    <ThreeNetSparkline v-if="m.online" :server="server" :probes="visibleLines" @open-ping="emit('open-ping', $event)" />
    <div v-if="m.faults.length > visibleLines.length || m.expiry || (!row && (m.priceText || m.expireInfo.configured || m.tags.length))"
      class="flex min-w-0 flex-wrap items-center gap-1">
      <span v-if="m.faults.length > visibleLines.length" class="cf-status" :data-tone="m.faults[0].tone">
        {{ t('extraLines', { n: m.faults.length - visibleLines.length }) }}
      </span>
      <span v-if="!row && m.tags.length" class="flex min-w-0 max-w-full flex-1 gap-1">
        <span class="truncate">{{ m.tags[0] }}</span><span v-if="m.tags.length > 1" class="shrink-0">+{{ m.tags.length - 1 }}</span>
      </span>
      <span v-if="!row && m.priceText" class="wrap-anywhere">{{ m.priceText }}</span>
      <span v-if="m.expiry || (!row && m.expireInfo.configured)" :data-tone="m.tones.billing || 'neutral'" class="cf-status">
        {{ m.expireInfo.date }} · {{ m.expireInfo.label }}
      </span>
    </div>
  </div>
</template>
