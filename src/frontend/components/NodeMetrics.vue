<script setup>
import { computed } from 'vue'
import { t } from '../utils/i18n.js'
import { alertTone } from '../utils/metricCatalog.js'
import ThreeNetSparkline from './ThreeNetSparkline.vue'
import ProgressBar from './ui/ProgressBar.vue'

const props = defineProps({ latencyWindow: String, server: { type: Object, required: true } })
const emit = defineEmits(['open-ping'])
const m = computed(() => props.server._metrics)
</script>

<template>
  <div class="cf-metrics">
    <div class="cf-resources">
      <div v-for="r in m.resources" :key="r.key" :data-tone="alertTone(r.tone) ? r.tone : undefined"
        class="cf-cell grid min-w-0 gap-1 rounded-md px-1.5 py-1">
        <div class="flex min-w-0 items-baseline justify-between gap-x-1 whitespace-nowrap tabular-nums">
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
    <div v-if="m.forecast" class="cf-cell cf-cycle" :data-tone="m.tones.traffic">
      <strong>{{ m.trafficInline.pctText }}</strong>
      <div v-if="m.forecast.hasLimit" class="min-w-6 flex-1">
        <ProgressBar :percentage="m.forecast.usagePercent" :tone="m.tones.traffic" />
      </div>
      <span>{{ m.forecast.status === 'exhausted' ? m.trafficInline.forecastBadge : m.trafficInline.remainText }}</span>
      <span>{{ t('resetShort', { day: m.forecast.resetDay }) }}</span>
    </div>
    <ThreeNetSparkline v-if="m.online" :server="server" :probes="m.summary" :latency-window="latencyWindow" @open-ping="emit('open-ping', $event)" />
    <div v-if="m.faults.length > m.summary.length || m.priceText || m.expireInfo.configured || m.tags.length"
      class="flex min-w-0 flex-wrap items-center gap-1">
      <span v-if="m.faults.length > m.summary.length" class="cf-status" :data-tone="m.faults[0].tone">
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
