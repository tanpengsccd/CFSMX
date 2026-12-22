<script setup>
import { shields } from '../utils/shieldMonitor.js'
import { staticMode } from '../utils/staticMode.js'
import { computed } from 'vue'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { t } from '../utils/i18n.js'
import { carrierBarCount, computeCarrierWindowSummary, getLatencyBarClass, lossLabel, pingLabel } from '../utils/latencyTriState.js'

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
  computeCarrierWindowSummary(props.server, props.carrierKey, props.latencyWindow, props.nowTick,
    carrierBarCount(staticMode, shields.get(props.server.apiIndex)?.reason)))
const livePing = computed(() => pingLabel(summary.value.livePing, t('timeout')))
const liveLoss = computed(() => lossLabel(summary.value.liveLoss))
const tablePing = computed(() => pingLabel(summary.value.livePing.state === 'timeout'
  ? summary.value.livePing : summary.value.headline, t('timeout')))
const reading = computed(() => props.table ? tablePing.value + ' · ' + lossLabel(summary.value.loss) : livePing.value + ' · ' + liveLoss.value)
const lossTone = computed(() => {
  const loss = summary.value.loss
  if (loss.state !== 'ok') return 'neutral'
  return loss.value >= 5 ? 'danger' : loss.value >= 2 ? 'warn' : 'ok'
})
</script>

<template>
  <button type="button" class="cf-probe block w-full min-w-0" :class="table ? 'cf-table-probe' : 'cf-cell'" :data-tone="table ? undefined : summary.tone" :data-carrier-cell="carrierKey"
    :aria-label="carrierLabel + ' · ' + reading" :title="carrierLabel + ' · ' + reading" @click="emit('open-ping', server)">
    <span v-if="table" class="flex flex-wrap items-center justify-between gap-x-1 whitespace-nowrap">
      <strong>{{ tablePing }}</strong>
      <span class="cf-status" :data-tone="lossTone">{{ lossLabel(summary.loss) }}</span>
    </span>
    <template v-else>
      <span class="block max-w-full truncate font-medium">{{ carrierLabel }}</span>
      <span v-if="summary.tone === 'neutral'" class="font-semibold">{{ t('noSample') }}</span>
      <span v-else class="flex flex-wrap justify-center gap-x-1 font-semibold whitespace-nowrap">
        <span>{{ livePing }}</span><span>{{ liveLoss }}</span>
      </span>
    </template>
    <span v-if="perf.showHomeSparklines && summary.bars.length" class="grid w-full auto-cols-fr grid-flow-col items-end gap-px"
      :class="table ? 'mt-1.5 h-6' : 'mt-1 h-2'" aria-hidden="true">
      <span v-for="bar in summary.bars" :key="bar.key" class="min-h-[2px] rounded-sm"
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
