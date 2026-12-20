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
  table: Boolean,
  nowTick: { type: Number, default: () => Date.now() }
})
const emit = defineEmits(['open-ping'])
const summary = computed(() =>
  computeCarrierWindowSummary(props.server, props.carrierKey, props.latencyWindow, props.nowTick))
const live = computed(() => pingLabel(summary.value.livePing, t('timeout')) + ' · ' + lossLabel(summary.value.liveLoss))
const tablePing = computed(() => pingLabel(summary.value.livePing.state === 'timeout'
  ? summary.value.livePing : summary.value.headline, t('timeout')))
const reading = computed(() => props.table ? tablePing.value + ' · ' + lossLabel(summary.value.loss) : live.value)
const lossTone = computed(() => {
  const loss = summary.value.loss
  if (loss.state !== 'ok') return 'neutral'
  return loss.value >= 5 ? 'danger' : loss.value >= 2 ? 'warn' : 'ok'
})
</script>

<template>
  <button type="button" class="cf-probe" :class="table ? 'cf-table-probe' : 'cf-cell'" :data-tone="table ? undefined : summary.tone" :data-carrier-cell="carrierKey"
    :aria-label="carrierLabel + ' · ' + reading" :title="carrierLabel + ' · ' + reading" @click="emit('open-ping', server)">
    <span v-if="table" class="flex items-center justify-between gap-1">
      <strong>{{ tablePing }}</strong>
      <span class="cf-status" :data-tone="lossTone">{{ lossLabel(summary.loss) }}</span>
    </span>
    <template v-else>
      <span class="block max-w-full truncate font-medium">{{ carrierLabel }}</span>
      <span class="font-semibold">{{ summary.tone === 'neutral' ? t('noSample') : live }}</span>
    </template>
    <span v-if="perf.showHomeSparklines && summary.bars.length" class="flex w-full items-end gap-px"
      :class="table ? 'mt-1.5 h-6' : 'h-1.5'" aria-hidden="true">
      <span v-for="bar in summary.bars" :key="bar.key" class="flex-1 rounded-sm"
        :class="getLatencyBarClass(bar.norm)" :style="{ height: bar.heightPct + '%' }" />
    </span>
    <span v-if="!table && latencyWindow !== 'now'" class="block">
      {{ latencyWindow }} {{ t('windowMean') }} {{ pingLabel(summary.headline, t('timeout')) }} · {{ lossLabel(summary.loss) }}
      {{ t('timeout') }} {{ summary.timeoutCount }}/{{ summary.sampleCount }}
    </span>
    <span v-if="expanded && latencyWindow !== 'now'">
      {{ t('sampleSpan', { n: summary.coverageMinutes }) }}
      <template v-if="summary.minPing != null">{{ summary.minPing }}–{{ summary.maxPing }}ms</template>
    </span>
  </button>
</template>
