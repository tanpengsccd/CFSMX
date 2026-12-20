<script setup>
import CarrierSparklineCell from './CarrierSparklineCell.vue'

defineProps({
  server: { type: Object, required: true },
  probes: { type: Array, required: true },
  latencyWindow: { type: String, default: 'now' },
  expanded: Boolean
})
const emit = defineEmits(['open-ping'])
</script>

<template>
  <div v-if="probes.length" class="cf-probes" :class="{ 'cf-probes-expanded': expanded }">
    <CarrierSparklineCell v-for="p in probes" :key="p.key" :server="server"
      :carrier-key="p.key" :carrier-label="p.label" :now-tick="server._metrics.now"
      :latency-window="latencyWindow" :expanded="expanded" @open-ping="emit('open-ping', $event)" />
  </div>
</template>
