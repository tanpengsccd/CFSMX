<script setup>
import { computed } from 'vue'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { t } from '../utils/i18n.js'
import { computeCarrierWindowSummary, getLatencyBarClass, lossLabel, pingLabel } from '../utils/latencyTriState.js'

const { perf } = usePerformanceSettings()
const props = defineProps({
  server: { type: Object, required: true },
  carrierKey: { type: String, required: true },
  carrierLabel: { type: String, required: true },
  latencyWindow: { type: String, default: 'now' },
  expanded: Boolean,
  nowTick: { type: Number, default: () => Date.now() }
})
const emit = defineEmits(['open-ping'])
const summary = computed(() =>
  computeCarrierWindowSummary(props.server, props.carrierKey, props.latencyWindow, props.nowTick))
const live = computed(() => pingLabel(summary.value.livePing, t('timeout')) + ' · ' + lossLabel(summary.value.liveLoss))
</script>

<template>
  <button type="button" class="cf-cell cf-probe" :data-tone="summary.tone" :data-carrier-cell="carrierKey"
    :title="carrierLabel + ' · ' + live" @click="emit('open-ping', server)">
    <span class="block max-w-full truncate font-medium">{{ carrierLabel }}</span>
    <span class="font-semibold">{{ summary.tone === 'neutral' ? t('noSample') : live }}</span>
    <span v-if="perf.showHomeSparklines && summary.bars.length" class="flex h-1.5 w-full items-end gap-px" aria-hidden="true">
      <span v-for="bar in summary.bars" :key="bar.key" class="flex-1 rounded-sm"
        :class="getLatencyBarClass(bar.norm)" :style="{ height: bar.heightPct + '%' }" />
    </span>
    <span v-if="latencyWindow !== 'now'" class="block">
      {{ latencyWindow }} {{ t('windowMean') }} {{ pingLabel(summary.headline, t('timeout')) }} · {{ lossLabel(summary.loss) }}
      {{ t('timeout') }} {{ summary.timeoutCount }}/{{ summary.sampleCount }}
    </span>
    <span v-if="expanded && latencyWindow !== 'now'">
      {{ t('sampleSpan', { n: summary.coverageMinutes }) }}
      <template v-if="summary.minPing != null">{{ summary.minPing }}–{{ summary.maxPing }}ms</template>
    </span>
  </button>
</template>
